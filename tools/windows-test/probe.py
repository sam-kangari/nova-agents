#!/usr/bin/env python3
"""
WSL2 / POSIX capability probe for Nova Agents desktop architecture.

Stdlib only (Python 3.9+). Uses temporary directories only, installs nothing,
requires no elevated privileges, and records no user names, emails, or home
paths.
"""
import argparse
import errno
import fcntl
import json
import os
import platform
import selectors
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

TEMP_PREFIX = "nova_wsl_probe_"


def detect_fs_type(path: Path) -> str:
    """Return a non-identifying filesystem type label for path."""
    sysname = platform.system()
    if sysname != "Linux":
        return sysname.lower()
    mounts_file = Path("/proc/mounts")
    if not mounts_file.exists():
        return "linux-unknown"
    resolved = str(path.resolve())
    best_len = -1
    best_fs = "linux-unknown"
    try:
        for line in mounts_file.read_text(encoding="utf-8", errors="replace").splitlines():
            parts = line.split()
            if len(parts) < 3:
                continue
            mount_point = parts[1].replace("\\040", " ")
            fs_type = parts[2]
            if resolved == mount_point or resolved.startswith(mount_point.rstrip("/") + "/"):
                if len(mount_point) > best_len:
                    best_len = len(mount_point)
                    best_fs = fs_type
    except OSError:
        return "linux-unknown"
    return best_fs


def is_wsl() -> bool:
    if platform.system() != "Linux":
        return False
    try:
        release = Path("/proc/sys/kernel/osrelease").read_text(encoding="utf-8", errors="replace").lower()
        return "microsoft" in release or "wsl" in release
    except OSError:
        return False


def get_distro_pretty_name() -> str:
    sysname = platform.system()
    if sysname == "Darwin":
        return f"macOS {platform.mac_ver()[0]}"
    os_release = Path("/etc/os-release")
    if os_release.exists():
        try:
            for line in os_release.read_text(encoding="utf-8", errors="replace").splitlines():
                if line.startswith("PRETTY_NAME="):
                    return line.split("=", 1)[1].strip().strip('"')
        except OSError:
            pass
    return sysname


def safe_cleanup_dir(target: Path) -> None:
    """Only delete temp probe directories owned by this script."""
    if not target.exists():
        return
    if not target.name.startswith(TEMP_PREFIX):
        raise ValueError("Refusing to delete directory without probe prefix")
    shutil.rmtree(target, ignore_errors=True)


def run_flock_probe(target_dir: Path, workers: int = 2, iters: int = 40) -> dict:
    """Test fcntl.flock non-blocking exclusion and multi-process RMW exclusion."""
    probe_dir = target_dir / "flock_test"
    probe_dir.mkdir(parents=True, exist_ok=True)
    lock_file = probe_dir / ".lock"
    counter_file = probe_dir / "counter.txt"
    ready_file = probe_dir / "holder.ready"
    lock_file.write_text("", encoding="utf-8")
    counter_file.write_text("0", encoding="utf-8")

    # Part A: non-blocking check while another process holds LOCK_EX.
    holder = subprocess.Popen(
        [
            sys.executable,
            __file__,
            "--mode",
            "flock-holder",
            "--lock",
            str(lock_file),
            "--ready",
            str(ready_file),
            "--hold",
            "0.5",
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )
    nonblocking_blocked = False
    holder_error = None
    try:
        deadline = time.monotonic() + 5.0
        while not ready_file.exists() and time.monotonic() < deadline:
            if holder.poll() is not None:
                break
            time.sleep(0.01)
        if ready_file.exists():
            with open(lock_file, "r+", encoding="utf-8") as fh:
                try:
                    fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                    fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
                except OSError as exc:
                    if exc.errno in (errno.EAGAIN, errno.EACCES, errno.EWOULDBLOCK):
                        nonblocking_blocked = True
                    else:
                        holder_error = f"unexpected errno {exc.errno}"
        else:
            holder_error = "holder did not become ready in time"
    finally:
        _, stderr_bytes = holder.communicate(timeout=5)
        if holder.returncode not in (0, None) and not holder_error:
            holder_error = stderr_bytes.decode("utf-8", errors="replace").strip()

    # Part B: concurrent read-modify-write across two separate processes.
    t0 = time.perf_counter()
    procs = [
        subprocess.Popen(
            [
                sys.executable,
                __file__,
                "--mode",
                "flock-worker",
                "--lock",
                str(lock_file),
                "--counter",
                str(counter_file),
                "--iters",
                str(iters),
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        for _ in range(workers)
    ]
    worker_errors = []
    for proc in procs:
        _, err = proc.communicate(timeout=30)
        if proc.returncode != 0:
            worker_errors.append(err.decode("utf-8", errors="replace").strip())
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    expected = workers * iters
    try:
        observed = int(counter_file.read_text(encoding="utf-8").strip())
    except (OSError, ValueError):
        observed = -1

    shutil.rmtree(probe_dir, ignore_errors=True)
    return {
        "fs_type": detect_fs_type(target_dir),
        "nonblocking_excluded": nonblocking_blocked,
        "holder_error": holder_error,
        "expected_count": expected,
        "observed_count": observed,
        "concurrent_excluded": observed == expected and not worker_errors,
        "rmw_elapsed_ms": elapsed_ms,
        "worker_errors": worker_errors,
    }


def run_replace_bench(target_dir: Path, count: int = 200) -> dict:
    """Benchmark `count` small JSON writes using temp file + os.replace."""
    bench_dir = target_dir / "replace_bench"
    bench_dir.mkdir(parents=True, exist_ok=True)
    target = bench_dir / "task.json"
    tmp = bench_dir / "task.json.tmp"
    sample_text = "Task cafe \u2713 \u65e5\u672c\u8a9e"
    latencies_ms = []

    t_start = time.perf_counter()
    for idx in range(count):
        payload = {
            "id": "T-0001",
            "seq": idx,
            "status": "running",
            "to": "codex",
            "title": sample_text,
            "updated": time.time(),
            "notes": ["step 1", "step 2"],
        }
        w0 = time.perf_counter()
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=2, ensure_ascii=False)
        os.replace(tmp, target)
        latencies_ms.append((time.perf_counter() - w0) * 1000.0)
    total_ms = (time.perf_counter() - t_start) * 1000.0

    verified_seq = -1
    utf8_ok = False
    try:
        loaded = json.loads(target.read_text(encoding="utf-8"))
        verified_seq = loaded.get("seq", -1)
        utf8_ok = loaded.get("title") == sample_text
    except (OSError, json.JSONDecodeError):
        pass

    sorted_lat = sorted(latencies_ms)
    p95_idx = min(len(sorted_lat) - 1, int(0.95 * len(sorted_lat)))
    shutil.rmtree(bench_dir, ignore_errors=True)
    return {
        "fs_type": detect_fs_type(target_dir),
        "writes": count,
        "total_ms": round(total_ms, 2),
        "mean_ms": round(total_ms / count, 3),
        "p50_ms": round(sorted_lat[len(sorted_lat) // 2], 3),
        "p95_ms": round(sorted_lat[p95_idx], 3),
        "max_ms": round(sorted_lat[-1], 3),
        "ops_per_sec": round((count / (total_ms / 1000.0)) if total_ms > 0 else 0.0, 1),
        "verified_last_seq": verified_seq,
        "utf8_ok": utf8_ok,
    }


def setup_snapshot_dir(snap_dir: Path, task_count: int = 20, event_count: int = 100) -> None:
    """Create a synthetic board state matching `orch snapshot --json`."""
    state = snap_dir / "state"
    tasks = state / "tasks"
    agents = state / "agents"
    tasks.mkdir(parents=True, exist_ok=True)
    agents.mkdir(parents=True, exist_ok=True)
    (state / ".lock").write_text("", encoding="utf-8")
    (state / "team.json").write_text(
        json.dumps({"owner": "app", "run": "probe-run", "pid": os.getpid(), "started": time.time()}),
        encoding="utf-8",
    )
    (snap_dir / "settings.json").write_text(
        json.dumps({"architect": {"provider": "claude"}, "dashboard": {"motion": True}}),
        encoding="utf-8",
    )
    for name in ("codex", "gemini", "sonnet"):
        (agents / f"{name}.json").write_text(
            json.dumps({"agent": name, "status": "idle", "ts": time.time(), "pid": 12345}),
            encoding="utf-8",
        )
    statuses = ("queued", "running", "review", "done")
    for i in range(1, task_count + 1):
        tid = f"T-{i:04d}"
        (tasks / f"{tid}.json").write_text(
            json.dumps(
                {
                    "id": tid,
                    "title": f"Synthetic task {i} cafe",
                    "status": statuses[i % len(statuses)],
                    "to": ("codex", "gemini", "sonnet")[i % 3],
                    "effort": "medium",
                    "updated": time.time(),
                }
            ),
            encoding="utf-8",
        )
    with open(state / "events.jsonl", "w", encoding="utf-8") as fh:
        for i in range(event_count):
            fh.write(
                json.dumps({"ts": time.time(), "type": "hb", "from": "codex", "text": f"event {i}"}) + "\n"
            )


def read_snapshot_once(snap_dir: Path) -> str:
    """Read synthetic board state under flock and return serialized JSON."""
    state = snap_dir / "state"
    lock_path = state / ".lock"
    with open(lock_path, "r+", encoding="utf-8") as fh:
        fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
        try:
            team = json.loads((state / "team.json").read_text(encoding="utf-8"))
            settings = json.loads((snap_dir / "settings.json").read_text(encoding="utf-8"))
            tasks = []
            counts = {"queued": 0, "running": 0, "review": 0, "done": 0}
            for p in sorted((state / "tasks").glob("T-*.json")):
                t = json.loads(p.read_text(encoding="utf-8"))
                tasks.append(t)
                st = t.get("status", "")
                counts[st] = counts.get(st, 0) + 1
            agents = [
                json.loads(p.read_text(encoding="utf-8"))
                for p in sorted((state / "agents").glob("*.json"))
            ]
            events = [
                json.loads(line)
                for line in (state / "events.jsonl").read_text(encoding="utf-8").splitlines()[-100:]
                if line.strip()
            ]
        finally:
            fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
    payload = {
        "schema": 1,
        "now": time.time(),
        "team": team,
        "agents": agents,
        "tasks": tasks,
        "counts": counts,
        "config": settings,
        "events": events,
    }
    return json.dumps(payload, ensure_ascii=False)


def run_snapshot_bench(target_dir: Path, iterations: int = 20) -> dict:
    snap_dir = target_dir / "snap_bench"
    setup_snapshot_dir(snap_dir)
    latencies = []
    payload_bytes = 0
    for _ in range(iterations):
        t0 = time.perf_counter()
        out = read_snapshot_once(snap_dir)
        latencies.append((time.perf_counter() - t0) * 1000.0)
        payload_bytes = len(out.encode("utf-8"))
    shutil.rmtree(snap_dir, ignore_errors=True)
    latencies.sort()
    p95_idx = min(len(latencies) - 1, int(0.95 * len(latencies)))
    return {
        "fs_type": detect_fs_type(target_dir),
        "iterations": iterations,
        "payload_bytes": payload_bytes,
        "mean_ms": round(sum(latencies) / len(latencies), 3),
        "p95_ms": round(latencies[p95_idx], 3),
        "max_ms": round(latencies[-1], 3),
    }


def pid_alive(pid: int) -> bool:
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def kill_recorded_pids(info: dict) -> None:
    """Terminate only PIDs explicitly recorded in info."""
    pgid = info.get("child_pgid")
    if isinstance(pgid, int) and pgid > 0:
        try:
            os.killpg(pgid, signal.SIGTERM)
        except OSError:
            pass
        time.sleep(0.2)
        try:
            os.killpg(pgid, signal.SIGKILL)
        except OSError:
            pass
    for key in ("grandchild", "child", "parent"):
        pid = info.get(key)
        if isinstance(pid, int) and pid > 0 and pid_alive(pid):
            try:
                os.kill(pid, signal.SIGKILL)
            except OSError:
                pass


def run_local_stdin_guard_probe(target_dir: Path) -> dict:
    """Verify locally that closing stdin under --stdin-guard stops child + grandchild PGID."""
    tree_dir = target_dir / "tree_local"
    tree_dir.mkdir(parents=True, exist_ok=True)
    proc = subprocess.Popen(
        [sys.executable, __file__, "--mode", "tree-probe", "--dir", str(tree_dir), "--stdin-guard"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    info = {}
    startup_err = None
    try:
        line = proc.stdout.readline()
        if line:
            info = json.loads(line)
        else:
            startup_err = "no startup line emitted"
        t0 = time.perf_counter()
        proc.stdin.close()
        proc.wait(timeout=5)
        exit_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=2)
        exit_ms = -1.0
        startup_err = "parent timed out after stdin close"
    finally:
        if info:
            alive_after = {
                role: pid_alive(info.get(role, -1))
                for role in ("parent", "child", "grandchild")
            }
            if any(alive_after.values()):
                kill_recorded_pids(info)
        else:
            alive_after = {"parent": False, "child": False, "grandchild": False}

    shutil.rmtree(tree_dir, ignore_errors=True)
    return {
        "parent_returncode": proc.returncode,
        "exit_ms_after_stdin_close": exit_ms,
        "alive_after_exit": alive_after,
        "all_stopped": not any(alive_after.values()) and proc.returncode == 0,
        "error": startup_err,
    }


def make_stream_samples() -> list:
    texts = [
        "line 1 ascii ok",
        "line 2 latin cafe naive resume \u00e9\u00ef\u00e9",
        "line 3 symbols \u2713 \u26a1 \U0001f680",
        "line 4 cjk \u65e5\u672c\u8a9e\u30c6\u30b9\u30c8",
        "line 5 long " + ("x" * 4000) + " end \u2713 \U0001f680",
    ]
    return [
        {
            "seq": idx + 1,
            "text": text,
            "codepoints": [ord(ch) for ch in text],
        }
        for idx, text in enumerate(texts)
    ]


def run_local_stdio_probe() -> dict:
    """Verify line-by-line unbuffered UTF-8 JSON streaming across a pipe."""
    proc = subprocess.Popen(
        [sys.executable, __file__, "--mode", "stdio-stream"],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    arrivals_ms = []
    parsed_ok = True
    utf8_ok = True
    t0 = time.perf_counter()
    while True:
        raw_line = proc.stdout.readline()
        if not raw_line:
            break
        arrivals_ms.append(round((time.perf_counter() - t0) * 1000.0, 1))
        try:
            obj = json.loads(raw_line.decode("utf-8"))
            if [ord(ch) for ch in obj["text"]] != obj["codepoints"]:
                utf8_ok = False
        except Exception:
            parsed_ok = False
            utf8_ok = False
    proc.wait(timeout=5)
    span_ms = round(arrivals_ms[-1] - arrivals_ms[0], 1) if len(arrivals_ms) >= 2 else 0.0
    return {
        "lines_received": len(arrivals_ms),
        "arrivals_ms": arrivals_ms,
        "span_ms": span_ms,
        "incremental_arrival": span_ms >= 500.0,
        "json_parsed_ok": parsed_ok,
        "utf8_codepoints_ok": utf8_ok,
    }


# --- Helper modes invoked as subprocesses or from probe.ps1 ---


def mode_flock_holder(args: argparse.Namespace) -> int:
    with open(args.lock, "r+", encoding="utf-8") as fh:
        fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
        Path(args.ready).write_text("ready", encoding="utf-8")
        time.sleep(args.hold)
        fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
    return 0


def mode_flock_worker(args: argparse.Namespace) -> int:
    for _ in range(args.iters):
        with open(args.lock, "r+", encoding="utf-8") as fh:
            fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
            try:
                val = int(Path(args.counter).read_text(encoding="utf-8").strip() or "0")
                time.sleep(0.002)
                Path(args.counter).write_text(str(val + 1), encoding="utf-8")
            finally:
                fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
    return 0


def mode_tree_probe(args: argparse.Namespace) -> int:
    tree_dir = Path(args.dir)
    tree_dir.mkdir(parents=True, exist_ok=True)
    pids_file = tree_dir / "pids.json"
    grandchild_pid_file = tree_dir / "grandchild.pid"

    child = subprocess.Popen(
        [sys.executable, __file__, "--mode", "tree-child", "--dir", str(tree_dir)],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    deadline = time.monotonic() + 5.0
    grandchild_pid = -1
    while time.monotonic() < deadline:
        if grandchild_pid_file.exists():
            try:
                grandchild_pid = int(grandchild_pid_file.read_text(encoding="utf-8").strip())
                break
            except ValueError:
                pass
        time.sleep(0.02)

    child_pgid = child.pid
    info = {
        "parent": os.getpid(),
        "child": child.pid,
        "grandchild": grandchild_pid,
        "child_pgid": child_pgid,
        "stdin_guard": bool(args.stdin_guard),
    }
    pids_file.write_text(json.dumps(info), encoding="utf-8")
    sys.stdout.write(json.dumps(info) + "\n")
    sys.stdout.flush()

    stop_requested = False

    def handle_sig(_signum, _frame):
        nonlocal stop_requested
        stop_requested = True

    signal.signal(signal.SIGTERM, handle_sig)
    signal.signal(signal.SIGINT, handle_sig)
    if hasattr(signal, "SIGHUP"):
        signal.signal(signal.SIGHUP, handle_sig)

    if args.stdin_guard:
        sel = selectors.DefaultSelector()
        fd = sys.stdin.fileno()
        sel.register(fd, selectors.EVENT_READ)
        deadline = time.monotonic() + 30.0
        while not stop_requested and time.monotonic() < deadline:
            events = sel.select(timeout=0.1)
            if events:
                try:
                    data = os.read(fd, 64)
                except OSError:
                    data = b""
                if data == b"":
                    stop_requested = True
                    break
        sel.close()
    else:
        deadline = time.monotonic() + 30.0
        while not stop_requested and time.monotonic() < deadline:
            time.sleep(0.1)

    if stop_requested:
        try:
            os.killpg(child_pgid, signal.SIGTERM)
        except OSError:
            pass
        wait_until = time.monotonic() + 2.0
        while time.monotonic() < wait_until:
            child_done = child.poll() is not None
            if child_done and not pid_alive(grandchild_pid):
                break
            time.sleep(0.05)
        if child.poll() is None or pid_alive(grandchild_pid):
            try:
                os.killpg(child_pgid, signal.SIGKILL)
            except OSError:
                pass
    try:
        child.wait(timeout=1)
    except subprocess.TimeoutExpired:
        pass
    return 0


def mode_tree_child(args: argparse.Namespace) -> int:
    tree_dir = Path(args.dir)
    grandchild = subprocess.Popen(
        [sys.executable, __file__, "--mode", "tree-grandchild"],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    (tree_dir / "grandchild.pid").write_text(str(grandchild.pid), encoding="utf-8")

    def forward_term(_signum, _frame):
        try:
            grandchild.terminate()
            grandchild.wait(timeout=1)
        except (OSError, subprocess.TimeoutExpired):
            try:
                grandchild.kill()
            except OSError:
                pass
        sys.exit(0)

    signal.signal(signal.SIGTERM, forward_term)
    try:
        grandchild.wait(timeout=30)
    except subprocess.TimeoutExpired:
        grandchild.kill()
    return 0


def mode_tree_grandchild() -> int:
    time.sleep(30)
    return 0


def mode_check_pids(args: argparse.Namespace) -> int:
    pids_file = Path(args.dir) / "pids.json"
    if not pids_file.exists():
        print(json.dumps({"error": "pids.json not found"}))
        return 1
    info = json.loads(pids_file.read_text(encoding="utf-8"))
    alive_before = {
        role: pid_alive(info.get(role, -1))
        for role in ("parent", "child", "grandchild")
    }
    if args.kill and any(alive_before.values()):
        kill_recorded_pids(info)
        time.sleep(0.1)
    alive_after = {
        role: pid_alive(info.get(role, -1))
        for role in ("parent", "child", "grandchild")
    }
    print(json.dumps({"alive_before_cleanup": alive_before, "alive_after_cleanup": alive_after}))
    return 0


def mode_mutate_files(args: argparse.Namespace) -> int:
    target = Path(args.dir)
    target.mkdir(parents=True, exist_ok=True)
    events_path = target / "events.jsonl"
    team_path = target / "team.json"
    tmp_path = target / "team.json.tmp"
    for i in range(1, 6):
        with open(events_path, "a", encoding="utf-8") as fh:
            fh.write(json.dumps({"seq": i, "ts": time.time(), "msg": "cafe \u2713"}) + "\n")
        with open(tmp_path, "w", encoding="utf-8") as fh:
            json.dump({"seq": i, "ts": time.time(), "owner": "app", "note": "cafe \u2713"}, fh)
        os.replace(tmp_path, team_path)
        time.sleep(0.05)
    print(json.dumps({"ok": True, "writes": 5, "last_seq": 5}))
    return 0


def mode_stdio_stream() -> int:
    for idx, sample in enumerate(make_stream_samples()):
        if idx > 0:
            time.sleep(0.2)
        payload = dict(sample)
        payload["sent_ms"] = round(time.monotonic() * 1000.0, 2)
        sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
        sys.stdout.flush()
    return 0


def run_local_all(mnt_c_dir: str = None) -> dict:
    temp_root = Path(tempfile.mkdtemp(prefix=TEMP_PREFIX))
    try:
        mnt_c_result = None
        if mnt_c_dir:
            mnt_path = Path(mnt_c_dir)
            if mnt_path.exists() and os.access(mnt_path, os.W_OK):
                mnt_c_result = {
                    "flock": run_flock_probe(mnt_path),
                    "replace_200": run_replace_bench(mnt_path, count=200),
                }
            else:
                mnt_c_result = {"skipped": True, "reason": "provided mnt_c_dir not writable"}
        elif Path("/mnt/c").exists():
            mnt_c_result = {
                "skipped": True,
                "reason": "/mnt/c exists; pass --mnt-c-dir pointing to a writable Windows temp subfolder",
            }
        else:
            mnt_c_result = {"skipped": True, "reason": "/mnt/c not present on this host"}

        return {
            "schema": 1,
            "env": {
                "system": platform.system(),
                "distro": get_distro_pretty_name(),
                "is_wsl": is_wsl(),
                "machine": platform.machine(),
                "python": platform.python_version(),
                "temp_fs_type": detect_fs_type(temp_root),
            },
            "q1_flock_local": run_flock_probe(temp_root),
            "q1_q2_mnt_c": mnt_c_result,
            "q2_replace_200_local": run_replace_bench(temp_root, count=200),
            "q3_snapshot_sim_local": run_snapshot_bench(temp_root, iterations=20),
            "q4_stdin_guard_local": run_local_stdin_guard_probe(temp_root),
            "q5_stdio_utf8_local": run_local_stdio_probe(),
        }
    finally:
        safe_cleanup_dir(temp_root)


def main() -> int:
    parser = argparse.ArgumentParser(description="Nova Agents WSL2 / POSIX probe")
    parser.add_argument(
        "--mode",
        default="local-all",
        choices=[
            "local-all",
            "init-dir",
            "cleanup-dir",
            "flock-holder",
            "flock-worker",
            "mutate-files",
            "snapshot-sim",
            "tree-probe",
            "tree-child",
            "tree-grandchild",
            "check-pids",
            "stdio-stream",
        ],
    )
    parser.add_argument("--mnt-c-dir", default=None)
    parser.add_argument("--dir", default=None)
    parser.add_argument("--lock", default=None)
    parser.add_argument("--ready", default=None)
    parser.add_argument("--counter", default=None)
    parser.add_argument("--hold", type=float, default=0.5)
    parser.add_argument("--iters", type=int, default=40)
    parser.add_argument("--setup", action="store_true")
    parser.add_argument("--stdin-guard", action="store_true")
    parser.add_argument("--kill", action="store_true")
    args = parser.parse_args()

    if args.mode == "local-all":
        print(json.dumps(run_local_all(args.mnt_c_dir), indent=2, ensure_ascii=False))
        return 0
    if args.mode == "init-dir":
        d = Path(tempfile.mkdtemp(prefix=TEMP_PREFIX))
        print(json.dumps({"wsl_dir": str(d)}))
        return 0
    if args.mode == "cleanup-dir":
        safe_cleanup_dir(Path(args.dir))
        print(json.dumps({"cleaned": True}))
        return 0
    if args.mode == "flock-holder":
        return mode_flock_holder(args)
    if args.mode == "flock-worker":
        return mode_flock_worker(args)
    if args.mode == "mutate-files":
        return mode_mutate_files(args)
    if args.mode == "snapshot-sim":
        snap_dir = Path(args.dir)
        if args.setup or not (snap_dir / "state" / ".lock").exists():
            setup_snapshot_dir(snap_dir)
        print(read_snapshot_once(snap_dir))
        return 0
    if args.mode == "tree-probe":
        return mode_tree_probe(args)
    if args.mode == "tree-child":
        return mode_tree_child(args)
    if args.mode == "tree-grandchild":
        return mode_tree_grandchild()
    if args.mode == "check-pids":
        return mode_check_pids(args)
    if args.mode == "stdio-stream":
        return mode_stdio_stream()
    return 1


if __name__ == "__main__":
    sys.exit(main())
