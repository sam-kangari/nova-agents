"""Launcher, architect, worker, and installer tests using temporary state and fake CLIs."""
import json
import os
from pathlib import Path
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import textwrap
import time
import unittest


REPO = Path(__file__).resolve().parents[1]

FAKE_TMUX = """#!{python}
import json
import os
import sys
from pathlib import Path

STATE = Path(os.environ["FAKE_TMUX_STATE"])


def load():
    if STATE.exists():
        return json.loads(STATE.read_text())
    return {{"next_sess": 1, "next_win": 1, "next_pane": 1, "sessions": {{}}, "windows": {{}}, "panes": {{}}, "log": []}}


def save(data):
    tmp = Path(str(STATE) + ".tmp")
    tmp.write_text(json.dumps(data, indent=2))
    os.replace(tmp, STATE)


def fmt_expand(fmt, sess=None, win=None, pane=None):
    mapping = {{}}
    if sess:
        mapping.update({{"session_id": sess["id"], "session_name": sess["name"]}})
    if win:
        mapping.update({{"window_id": win["id"], "window_name": win["name"]}})
        for k, v in win.get("options", {{}}).items():
            mapping[k] = v
    if pane:
        mapping.update({{"pane_id": pane["id"], "pane_title": pane.get("title", ""), "pane_current_command": "bash"}})
        for k, v in pane.get("options", {{}}).items():
            mapping[k] = v
    out = fmt
    for k, v in mapping.items():
        out = out.replace("#{{%s}}" % k, str(v))
    # Replace any unset @options with empty string.
    import re
    out = re.sub(r"#\\{{@[^}}]+\\}}", "", out)
    return out


def find_target(data, target):
    if not target:
        return None, None, None
    t = target.rstrip(":")
    if t.startswith("="):
        t = t[1:]
    if ":" in t:
        _, right = t.split(":", 1)
        if right:
            t = right
    if t in data["panes"]:
        p = data["panes"][t]
        w = data["windows"].get(p["window"])
        s = data["sessions"].get(w["session"]) if w else None
        return s, w, p
    if t in data["windows"]:
        w = data["windows"][t]
        s = data["sessions"].get(w["session"])
        p = next((p for p in data["panes"].values() if p["window"] == w["id"]), None)
        return s, w, p
    for s in data["sessions"].values():
        if s["id"] == t or s["name"] == t:
            w = next((w for w in data["windows"].values() if w["session"] == s["id"]), None)
            p = next((p for p in data["panes"].values() if w and p["window"] == w["id"]), None)
            return s, w, p
    return None, None, None


def get_opt(args, flag, default=None):
    if flag in args:
        i = args.index(flag)
        if i + 1 < len(args):
            return args[i + 1]
    return default


def main():
    args = sys.argv[1:]
    if not args:
        return 0
    if args[0] == "--version":
        print("tmux fake-3.4")
        return 0
    data = load()
    data["log"].append(args)
    cmd = args[0]
    rest = args[1:]

    if cmd == "list-windows":
        fmt = get_opt(rest, "-F", "#{{window_id}}")
        target = get_opt(rest, "-t")
        s_filter, _, _ = find_target(data, target) if target else (None, None, None)
        for w in data["windows"].values():
            if s_filter and w["session"] != s_filter["id"]:
                continue
            s = data["sessions"].get(w["session"])
            print(fmt_expand(fmt, sess=s, win=w))
    elif cmd == "list-panes":
        fmt = get_opt(rest, "-F", "#{{pane_id}}")
        target = get_opt(rest, "-t")
        _, w_filter, _ = find_target(data, target) if target else (None, None, None)
        for p in data["panes"].values():
            if w_filter and p["window"] != w_filter["id"]:
                continue
            w = data["windows"].get(p["window"])
            s = data["sessions"].get(w["session"]) if w else None
            print(fmt_expand(fmt, sess=s, win=w, pane=p))
    elif cmd == "has-session":
        s, _, _ = find_target(data, get_opt(rest, "-t"))
        save(data)
        return 0 if s else 1
    elif cmd == "new-session":
        sname = get_opt(rest, "-s", "default")
        wname = get_opt(rest, "-n", "win")
        fmt = get_opt(rest, "-F", "#{{pane_id}}")
        sid = "$%d" % data["next_sess"]; data["next_sess"] += 1
        wid = "@%d" % data["next_win"]; data["next_win"] += 1
        pid = "%%%d" % data["next_pane"]; data["next_pane"] += 1
        data["sessions"][sid] = {{"id": sid, "name": sname, "options": {{}}}}
        data["windows"][wid] = {{"id": wid, "name": wname, "session": sid, "options": {{}}}}
        data["panes"][pid] = {{"id": pid, "window": wid, "title": "", "options": {{}}, "keys": []}}
        if "-P" in rest:
            print(fmt_expand(fmt, data["sessions"][sid], data["windows"][wid], data["panes"][pid]))
    elif cmd == "new-window":
        s, _, _ = find_target(data, get_opt(rest, "-t"))
        if not s:
            sid = "$%d" % data["next_sess"]; data["next_sess"] += 1
            s = {{"id": sid, "name": "s", "options": {{}}}}
            data["sessions"][sid] = s
        wname = get_opt(rest, "-n", "win")
        fmt = get_opt(rest, "-F", "#{{pane_id}}")
        wid = "@%d" % data["next_win"]; data["next_win"] += 1
        pid = "%%%d" % data["next_pane"]; data["next_pane"] += 1
        data["windows"][wid] = {{"id": wid, "name": wname, "session": s["id"], "options": {{}}}}
        data["panes"][pid] = {{"id": pid, "window": wid, "title": "", "options": {{}}, "keys": []}}
        if "-P" in rest:
            print(fmt_expand(fmt, s, data["windows"][wid], data["panes"][pid]))
    elif cmd == "split-window":
        s, w, _ = find_target(data, get_opt(rest, "-t"))
        fmt = get_opt(rest, "-F", "#{{pane_id}}")
        pid = "%%%d" % data["next_pane"]; data["next_pane"] += 1
        data["panes"][pid] = {{"id": pid, "window": w["id"], "title": "", "options": {{}}, "keys": []}}
        if "-P" in rest:
            print(fmt_expand(fmt, s, w, data["panes"][pid]))
    elif cmd == "display-message":
        s, w, p = find_target(data, get_opt(rest, "-t"))
        fmt = rest[-1]
        print(fmt_expand(fmt, s, w, p))
    elif cmd == "set":
        s, w, p = find_target(data, get_opt(rest, "-t"))
        key, val = rest[-2], rest[-1]
        if "-p" in rest and p:
            p["options"][key] = val
        elif "-w" in rest and w:
            w["options"][key] = val
        elif s:
            s["options"][key] = val
    elif cmd == "show-window-options":
        _, w, _ = find_target(data, get_opt(rest, "-t"))
        key = rest[-1]
        if w and key in w["options"]:
            print(w["options"][key])
        else:
            save(data)
            return 1
    elif cmd == "select-pane":
        _, _, p = find_target(data, get_opt(rest, "-t"))
        title = get_opt(rest, "-T")
        if p and title is not None:
            p["title"] = title
    elif cmd == "send-keys":
        _, _, p = find_target(data, get_opt(rest, "-t"))
        # Positional key tokens follow flags (-t target, -l).
        i = 0
        tokens = []
        while i < len(rest):
            if rest[i] == "-t":
                i += 2
            elif rest[i] == "-l":
                i += 1
            else:
                tokens.append(rest[i])
                i += 1
        if p is not None:
            p["keys"].append(tokens)
    elif cmd == "kill-window":
        _, w, _ = find_target(data, get_opt(rest, "-t"))
        if w:
            wid = w["id"]
            del data["windows"][wid]
            for pid in [k for k, v in data["panes"].items() if v["window"] == wid]:
                del data["panes"][pid]
    elif cmd in ("select-window", "attach", "move-window"):
        pass

    save(data)
    return 0


sys.exit(main())
"""


FAKE_CLI_TEMPLATE = """#!{python}
import json
import os
import subprocess
import sys
import time
from pathlib import Path

NAME = {name!r}
if len(sys.argv) == 2 and sys.argv[1] == "--version":
    print("%s fake-1.0" % NAME)
    sys.exit(0)

record_path = os.environ.get("FAKE_CLI_RECORD")
if record_path:
    entry = {{
        "cli": NAME,
        "pid": os.getpid(),
        "argv": sys.argv[1:],
        "cwd": os.getcwd(),
        "env": dict(os.environ),
    }}
    with open(record_path, "a") as fh:
        fh.write(json.dumps(entry) + "\\n")

mode = os.environ.get("FAKE_CLI_MODE", "result")
if mode == "sleep_with_child":
    pid_file = Path(os.environ["FAKE_CLI_PID_FILE"])
    if not pid_file.exists():
        child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
        pid_file.write_text(json.dumps({{"parent": os.getpid(), "child": child.pid}}))
        time.sleep(30)
        print("## RESULT\\nStatus: done\\nSummary: should not be reached")
        sys.exit(0)
    print("## RESULT\\nStatus: done\\nSummary: follow-up ok")
    sys.exit(0)

if mode == "cancel_self_then_result":
    tid = os.environ["FAKE_CANCEL_TID"]
    orch = os.environ["FAKE_ORCH_BIN"]
    subprocess.run([sys.executable, orch, "cancel", tid], check=True)
    print("## RESULT\\nStatus: done\\nSummary: finished after cancel")
    sys.exit(0)

if mode == "result":
    print("## RESULT\\nStatus: done\\nSummary: ok from %s" % NAME)
    sys.exit(0)

sys.exit(int(os.environ.get("FAKE_CLI_EXIT", "0")))
"""


POLLUTED_SESSION_ENV = {
    "CLAUDECODE": "1",
    "CLAUDE_CODE_SESSION_ID": "leaked-claude-session",
    "CLAUDE_CODE_ENTRYPOINT": "cli",
    "CLAUDE_CODE_SSE_PORT": "12345",
    "CODEX_THREAD_ID": "leaked-codex-thread",
    "CODEX_SANDBOX": "workspace-write",
    "ANTIGRAVITY_CONVERSATION_ID": "leaked-agy-conv",
    "ANTIGRAVITY_LS_ADDRESS": "127.0.0.1:9999",
    "ANTIGRAVITY_AGENT": "1",
    "AGY_SESSION_ID": "leaked-agy-session",
}


def make_executable(path, content):
    path.write_text(content)
    path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def pid_alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def wait_until(predicate, timeout=15.0, interval=0.1):
    deadline = time.time() + timeout
    while time.time() < deadline:
        val = predicate()
        if val:
            return val
        time.sleep(interval)
    return predicate()


class LauncherWorkspaceMixin:
    def make_workspace(self, kit_name=".orchestra", fake_bins=("claude", "codex", "agy", "tmux")):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        proj = root / "project"
        proj.mkdir()
        kit = proj / kit_name
        kit.mkdir()
        home = root / "home"
        home.mkdir()
        fake_bin = root / "fakebin"
        fake_bin.mkdir()

        for rel in ("start.sh", "install.sh", "config.sh"):
            shutil.copy2(REPO / rel, kit / rel)
        for rel_dir in ("bin", "prompts", "claude"):
            shutil.copytree(REPO / rel_dir, kit / rel_dir)
        for exe in ("start.sh", "install.sh", "bin/orch", "bin/worker", "bin/architect", "bin/claude-stream"):
            p = kit / exe
            p.chmod(p.stat().st_mode | stat.S_IXUSR)

        for name in fake_bins:
            if name == "tmux":
                make_executable(fake_bin / "tmux", FAKE_TMUX.format(python=sys.executable))
            else:
                make_executable(fake_bin / name, FAKE_CLI_TEMPLATE.format(python=sys.executable, name=name))

        tmux_state = root / "tmux-state.json"
        record_file = root / "cli-records.jsonl"
        env = {
            "PATH": "%s:%s" % (fake_bin, os.environ.get("PATH", "/usr/bin:/bin")),
            "HOME": str(home),
            "ORCH_HOME": str(kit),
            "ORCH_PROJECT_ROOT": str(proj),
            "ORCH_SESSION": "test-orch-%d" % os.getpid(),
            "FAKE_TMUX_STATE": str(tmux_state),
            "FAKE_CLI_RECORD": str(record_file),
            "NO_COLOR": "1",
        }
        return {
            "root": root, "proj": proj, "kit": kit, "home": home,
            "fake_bin": fake_bin, "tmux_state": tmux_state,
            "record_file": record_file, "env": env,
        }

    def configure_process_listing(self, ws):
        # Exercise the real system scanner whenever the test environment permits.
        ps = shutil.which("ps")
        try:
            subprocess.run([ps, "-axo", "pid=,pgid="], check=True,
                           capture_output=True, timeout=5)
        except (OSError, subprocess.SubprocessError, TypeError):
            pass
        else:
            (ws["fake_bin"] / "ps").symlink_to(ps)
            return
        # Restrict the process-list fixture to pids launched by this test. The
        # supervisor still verifies real session ids and signals real groups.
        make_executable(ws["fake_bin"] / "ps", """#!{python}
import json, os
from pathlib import Path
root = Path({root!r})
pids = set()
for name in ("team.out", "app.out"):
    path = root / name
    if path.exists():
        for line in path.read_text().splitlines():
            try:
                event = json.loads(line)
                if event.get("type") == "worker_started":
                    pids.add(event["pid"])
            except ValueError:
                pass
for path in list(root.glob("*pids.json")) + list((root / "project/.orchestra/state/agents").glob("*.json")):
    try:
        record = json.loads(path.read_text())
        if "pid" in record:
            pids.add(record["pid"])
        else:
            pids.update(record.values())
    except ValueError:
        pass
for pid in pids:
    if isinstance(pid, int) and pid > 0:
        try:
            print(pid, os.getpgid(pid))
        except ProcessLookupError:
            pass
""".format(python=sys.executable, root=str(ws["root"])))

    def run_orch(self, ws, *args, check=True):
        return subprocess.run(
            [sys.executable, str(ws["kit"] / "bin" / "orch")] + list(args),
            env=ws["env"], capture_output=True, text=True, timeout=10, check=check,
        )

    def read_records(self, ws):
        if not ws["record_file"].exists():
            return []
        return [json.loads(line) for line in ws["record_file"].read_text().splitlines() if line.strip()]

    def read_tmux(self, ws):
        if not ws["tmux_state"].exists():
            return None
        return json.loads(ws["tmux_state"].read_text())


class ArchitectTests(LauncherWorkspaceMixin, unittest.TestCase):
    def test_app_frontend_preserves_team_and_returns_cli_exit_code(self):
        ws = self.make_workspace(fake_bins=("codex",))
        self.run_orch(ws, "init")
        self.run_orch(ws, "architect", "codex")
        self.run_orch(ws, "team", "acquire", "--owner", "app", "--run", "app-team",
                      "--pid", str(os.getpid()))
        before = self.run_orch(ws, "team", "--json").stdout
        for code in (0, 9):
            env = dict(ws["env"], ORCH_FRONTEND="app", FAKE_CLI_MODE="exit", FAKE_CLI_EXIT=str(code))
            result = subprocess.run(
                ["/bin/bash", str(ws["kit"] / "bin/architect"), "app-team"],
                env=env, capture_output=True, text=True, timeout=15,
            )
            self.assertEqual(result.returncode, code, (result.stdout, result.stderr))
            self.assertNotIn("Enter = close", result.stdout)
            self.assertEqual(self.run_orch(ws, "team", "--json").stdout, before)
            self.assertIsNone(self.read_tmux(ws))

    def test_claude_architect_flags_heartbeat_and_env_isolation(self):
        ws = self.make_workspace()
        self.run_orch(ws, "init")
        self.run_orch(ws, "architect", "claude", "--model", "opus", "--effort", "max")

        env = dict(ws["env"], **POLLUTED_SESSION_ENV)
        env["FAKE_CLI_MODE"] = "exit"
        res = subprocess.run(
            ["/bin/bash", str(ws["kit"] / "bin" / "architect"), "run-1", "ship feature"],
            cwd=str(ws["proj"]), env=env, capture_output=True, text=True, timeout=15,
        )
        self.assertEqual(res.returncode, 0, (res.stdout, res.stderr))

        records = self.read_records(ws)
        self.assertEqual(len(records), 1)
        rec = records[0]
        self.assertEqual(rec["cli"], "claude")
        argv = rec["argv"]
        self.assertEqual(argv[:4], ["--model", "opus", "--effort", "max"])
        self.assertIn("--append-system-prompt", argv)
        prompt_text = argv[argv.index("--append-system-prompt") + 1]
        self.assertIn("Nova Agents", prompt_text)
        self.assertEqual(argv[-1], "Use the orchestrator skill. Goal: ship feature")

        self.assertEqual(rec["env"].get("ORCH_AGENT"), "architect")
        for key in POLLUTED_SESSION_ENV:
            self.assertNotIn(key, rec["env"], "leaked env var %s" % key)

        hb = json.loads((ws["kit"] / "state/agents/architect.json").read_text())
        self.assertEqual((hb["provider"], hb["model"], hb["effort"]), ("claude", "opus", "max"))

    def test_legacy_claude_cmd_still_honoured(self):
        ws = self.make_workspace()
        self.run_orch(ws, "init")
        env = dict(ws["env"], CLAUDE_CMD="claude --verbose", FAKE_CLI_MODE="exit")
        res = subprocess.run(
            ["/bin/bash", str(ws["kit"] / "bin" / "architect"), "run-legacy"],
            cwd=str(ws["proj"]), env=env, capture_output=True, text=True, timeout=15,
        )
        self.assertEqual(res.returncode, 0, (res.stdout, res.stderr))
        self.assertEqual(self.read_records(ws)[0]["argv"][0], "--verbose")

    def test_codex_architect_sandbox_approvals_playbook_and_env(self):
        ws = self.make_workspace()
        self.run_orch(ws, "init")
        self.run_orch(ws, "architect", "codex", "--model", "gpt-6-astra", "--effort", "high")

        env = dict(ws["env"], **POLLUTED_SESSION_ENV)
        env["FAKE_CLI_MODE"] = "exit"
        res = subprocess.run(
            ["/bin/bash", str(ws["kit"] / "bin" / "architect"), "run-2", "add health endpoint"],
            cwd=str(ws["proj"]), env=env, capture_output=True, text=True, timeout=15,
        )
        self.assertEqual(res.returncode, 0, (res.stdout, res.stderr))

        rec = self.read_records(ws)[0]
        self.assertEqual(rec["cli"], "codex")
        argv = rec["argv"]
        self.assertIn("--sandbox", argv)
        self.assertEqual(argv[argv.index("--sandbox") + 1], "workspace-write")
        self.assertIn("--ask-for-approval", argv)
        self.assertEqual(argv[argv.index("--ask-for-approval") + 1], "on-request")
        self.assertNotIn("--dangerously-bypass-approvals-and-sandbox", argv)
        self.assertNotIn("approval_policy=never", argv)
        self.assertIn("--model", argv)
        self.assertEqual(argv[argv.index("--model") + 1], "gpt-6-astra")
        self.assertIn("-c", argv)
        self.assertIn("model_reasoning_effort=high", argv)
        passed = dict(arg[len("shell_environment_policy.set."):].split("=", 1)
                      for arg in argv if arg.startswith("shell_environment_policy.set."))
        for name, value in (("ORCH_HOME", str(ws["kit"])), ("ORCH_AGENT", "architect"),
                            ("ORCH_ARCHITECT_PROVIDER", "codex"), ("ORCH_ARCHITECT_TITLE", "add health endpoint")):
            self.assertEqual(json.loads(passed[name]), value)

        init_prompt = argv[-1]
        self.assertIn("claude/skills/orchestrator/SKILL.md", init_prompt)
        self.assertIn("Goal: add health endpoint", init_prompt)
        self.assertEqual(rec["env"].get("ORCH_AGENT"), "architect")
        for key in POLLUTED_SESSION_ENV:
            self.assertNotIn(key, rec["env"], "leaked env var %s" % key)

        hb = json.loads((ws["kit"] / "state/agents/architect.json").read_text())
        self.assertEqual((hb["provider"], hb["model"], hb["effort"]), ("codex", "gpt-6-astra", "high"))

    def test_gemini_architect_interactive_prompt_approvals_and_env(self):
        ws = self.make_workspace()
        self.run_orch(ws, "init")
        self.run_orch(ws, "architect", "gemini", "--model", "gemini-4-neon", "--effort", "xhigh")

        env = dict(ws["env"], **POLLUTED_SESSION_ENV)
        env["FAKE_CLI_MODE"] = "exit"
        res = subprocess.run(
            ["/bin/bash", str(ws["kit"] / "bin" / "architect"), "run-3", "draft docs"],
            cwd=str(ws["proj"]), env=env, capture_output=True, text=True, timeout=15,
        )
        self.assertEqual(res.returncode, 0, (res.stdout, res.stderr))

        rec = self.read_records(ws)[0]
        self.assertEqual(rec["cli"], "agy")
        argv = rec["argv"]
        self.assertIn("--model", argv)
        self.assertEqual(argv[argv.index("--model") + 1], "gemini-4-neon")
        self.assertIn("--effort", argv)
        self.assertEqual(argv[argv.index("--effort") + 1], "xhigh")
        self.assertIn("--prompt-interactive", argv)
        self.assertNotIn("--dangerously-skip-permissions", argv)
        self.assertNotIn("--mode", argv)

        init_prompt = argv[argv.index("--prompt-interactive") + 1]
        self.assertIn("claude/skills/orchestrator/SKILL.md", init_prompt)
        self.assertIn("Goal: draft docs", init_prompt)
        self.assertEqual(rec["env"].get("ORCH_AGENT"), "architect")
        for key in POLLUTED_SESSION_ENV:
            self.assertNotIn(key, rec["env"], "leaked env var %s" % key)

        hb = json.loads((ws["kit"] / "state/agents/architect.json").read_text())
        self.assertEqual((hb["provider"], hb["model"], hb["effort"]), ("gemini", "gemini-4-neon", "xhigh"))


class StartScriptTests(LauncherWorkspaceMixin, unittest.TestCase):
    def run_start(self, ws, *args, check=True):
        return subprocess.run(
            ["/bin/bash", str(ws["kit"] / "start.sh")] + list(args),
            cwd=str(ws["proj"]), env=ws["env"], capture_output=True, text=True, timeout=15, check=check,
        )

    def test_live_app_team_refuses_open_restart_and_close(self):
        ws = self.make_workspace()
        self.configure_process_listing(ws)
        self.run_orch(ws, "init")
        for agent in ("gemini", "sonnet"):
            self.run_orch(ws, "agent", "disable", agent)
        tid = self.run_orch(ws, "add", "--to", "codex", "--title", "App task").stdout.strip()
        pid_file = ws["root"] / "app-cli-pids.json"
        env = dict(ws["env"], ORCH_POLL="1", FAKE_CLI_MODE="sleep_with_child",
                   FAKE_CLI_PID_FILE=str(pid_file))
        out_path = ws["root"] / "app.out"
        def clean_test_pids():
            pids = []
            if pid_file.exists():
                pids.extend(json.loads(pid_file.read_text()).values())
            if out_path.exists():
                pids.extend(e["pid"] for e in map(json.loads, out_path.read_text().splitlines())
                            if e["type"] == "worker_started")
            for pid in pids:
                try:
                    os.killpg(pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                try:
                    os.kill(pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
        self.addCleanup(clean_test_pids)
        with open(out_path, "w") as out:
            proc = subprocess.Popen([str(ws["kit"] / "bin/team"), "run", "--owner", "app", "--run", "app-live"],
                                    env=env, stdout=out, stderr=subprocess.PIPE, text=True)
            try:
                self.assertTrue(wait_until(pid_file.exists))
                for args in ((), ("restart",), ("kill",), ("--close-run", "app-live")):
                    result = self.run_start(ws, *args, check=False)
                    self.assertEqual(result.returncode, 6, (args, result.stdout, result.stderr))
                    self.assertIn("app", result.stderr)
                    self.assertIn("app-live", result.stderr)
                    self.assertIsNone(self.read_tmux(ws))
                    self.assertIsNone(proc.poll())
            finally:
                proc.terminate()
                proc.wait(timeout=15)
                errors = proc.stderr.read()
                proc.stderr.close()
        self.assertEqual(proc.returncode, 0, errors)
        pids = list(json.loads(pid_file.read_text()).values())
        pids.extend(e["pid"] for e in map(json.loads, out_path.read_text().splitlines())
                    if e["type"] == "worker_started")
        self.assertTrue(wait_until(lambda: all(not pid_alive(p) for p in pids)), pids)
        self.assertIsNone(json.loads(self.run_orch(ws, "team", "--json").stdout)["run"])
        self.assertEqual(json.loads(self.run_orch(ws, "show", tid, "--json").stdout)["status"], "queued")

    def test_architect_subcommand_shows_and_sets_without_opening(self):
        ws = self.make_workspace()
        show = self.run_start(ws, "architect")
        self.assertIn("claude", show.stdout)
        self.assertIsNone(self.read_tmux(ws))

        self.run_start(ws, "architect", "codex")
        self.assertIsNone(self.read_tmux(ws))
        choice = json.loads(self.run_orch(ws, "architect", "--json").stdout)
        self.assertEqual(choice["provider"], "codex")

    def test_open_switch_warning_restart_nudge_and_kill(self):
        ws = self.make_workspace()

        # Open with Claude architect.
        self.run_start(ws, "--architect", "claude", "first goal")
        state = self.read_tmux(ws)
        self.assertEqual(len(state["windows"]), 1)
        win = next(iter(state["windows"].values()))
        self.assertEqual(win["options"]["@orch_architect"], "claude")
        arch_pane = next(p for p in state["panes"].values() if p["options"].get("@orch_role") == "architect")
        self.assertEqual(arch_pane["options"]["@title"], "CLAUDE - architect")
        self.assertIn("ORCH_AGENT=architect", arch_pane["keys"][0][0])
        self.assertIn("first goal", arch_pane["keys"][0][0])

        first_lock = json.loads(self.run_orch(ws, "team", "--json").stdout)
        self.assertEqual(first_lock["owner"], "tmux")
        self.assertEqual(first_lock["run"], win["options"]["@orch_run"])

        # Opening again with a goal nudges the architect pane.
        self.run_start(ws, "second goal")
        state = self.read_tmux(ws)
        arch_pane = next(p for p in state["panes"].values() if p["options"].get("@orch_role") == "architect")
        nudge_texts = [" ".join(k) for k in arch_pane["keys"][1:]]
        self.assertTrue(any("second goal" in line for line in nudge_texts), nudge_texts)

        # Switching architect while running saves choice and suggests restart.
        res = self.run_start(ws, "--architect", "codex")
        self.assertIn("already running", res.stdout)
        self.assertIn("nova-agents restart", res.stdout)
        choice = json.loads(self.run_orch(ws, "architect", "--json").stdout)
        self.assertEqual(choice["provider"], "codex")
        self.assertEqual(len(self.read_tmux(ws)["windows"]), 1)

        # Restart with codex opens a CODEX - architect pane.
        self.run_start(ws, "restart", "--architect", "codex")
        state = self.read_tmux(ws)
        self.assertEqual(len(state["windows"]), 1)
        win = next(iter(state["windows"].values()))
        self.assertEqual(win["options"]["@orch_architect"], "codex")
        arch_pane = next(p for p in state["panes"].values() if p["options"].get("@orch_role") == "architect")
        self.assertEqual(arch_pane["options"]["@title"], "CODEX - architect")

        restarted_lock = json.loads(self.run_orch(ws, "team", "--json").stdout)
        self.assertNotEqual(restarted_lock["run"], first_lock["run"])
        self.assertEqual(restarted_lock["run"], win["options"]["@orch_run"])
        # An old architect closing cannot release the new run.
        self.run_start(ws, "--close-run", first_lock["run"])
        self.assertEqual(json.loads(self.run_orch(ws, "team", "--json").stdout)["run"], restarted_lock["run"])

        # Restart with gemini opens a GEMINI - architect pane.
        self.run_start(ws, "restart", "--architect", "gemini")
        state = self.read_tmux(ws)
        win = next(iter(state["windows"].values()))
        self.assertEqual(win["options"]["@orch_architect"], "gemini")
        arch_pane = next(p for p in state["panes"].values() if p["options"].get("@orch_role") == "architect")
        self.assertEqual(arch_pane["options"]["@title"], "GEMINI - architect")

        # Kill closes team and marks architect offline.
        kill_res = self.run_start(ws, "kill")
        self.assertIn("team closed", kill_res.stdout)
        self.assertEqual(self.read_tmux(ws)["windows"], {})
        hb = json.loads((ws["kit"] / "state/agents/architect.json").read_text())
        self.assertEqual(hb["status"], "offline")
        self.assertIsNone(json.loads(self.run_orch(ws, "team", "--json").stdout)["run"])

    def test_disabled_lane_and_six_agent_two_row_layout(self):
        ws = self.make_workspace()
        self.run_orch(ws, "init")

        # Disable sonnet and add local: only enabled agents get panes.
        self.run_orch(ws, "agent", "disable", "sonnet")
        self.run_orch(ws, "agent", "add", "local", "--type", "ollama", "--model", "qwen2.5-coder:14b", "--role", "local-coder")

        self.run_start(ws)
        state = self.read_tmux(ws)
        worker_panes = [
            p for p in state["panes"].values()
            if p["options"].get("@orch_role") not in ("architect", "dashboard", "shell")
        ]
        roles = [p["options"]["@orch_role"] for p in worker_panes]
        self.assertEqual(roles, ["codex", "gemini", "local"])
        local_pane = next(p for p in worker_panes if p["options"]["@orch_role"] == "local")
        self.assertEqual(local_pane["options"]["@title"], "LOCAL - local-coder")
        self.assertIn("bin/worker' local ", local_pane["keys"][0][0])

        # Enable sonnet and add 2 more agents -> 6 enabled agents -> two rows.
        self.run_orch(ws, "agent", "enable", "sonnet")
        self.run_orch(ws, "agent", "add", "reviewer", "--type", "custom", "--command", "codex --review", "--role", "reviewer")
        self.run_orch(ws, "agent", "add", "qa", "--type", "lmstudio", "--model", "llama3", "--role", "tester")

        # Fresh tmux state for clean split inspection on restart.
        self.run_start(ws, "kill")
        ws["tmux_state"].unlink()
        self.run_start(ws)
        state = self.read_tmux(ws)
        self.assertEqual(len(state["panes"]), 9)  # architect, shell, dashboard + 6 workers

        worker_panes = [
            p for p in state["panes"].values()
            if p["options"].get("@orch_role") not in ("architect", "dashboard", "shell")
        ]
        # Creation order creates row 1 first pane, row 2 first pane, then row 1 cols, then row 2 cols.
        by_id = {p["id"]: p for p in worker_panes}
        splits = [entry for entry in state["log"] if entry and entry[0] == "split-window"]
        dash_pane = next(p["id"] for p in state["panes"].values() if p["options"].get("@orch_role") == "dashboard")
        v_splits = [s for s in splits if "-v" in s]
        h_splits = [s for s in splits if "-h" in s]
        # Vertical splits: shell from arch, row 1 from dash, row 2 from row 1.
        self.assertEqual(len(v_splits), 3, splits)
        self.assertTrue(any("-t" in s and s[s.index("-t") + 1] == dash_pane for s in v_splits), v_splits)
        # Horizontal splits: dash from arch + 2 in row 1 + 2 in row 2 = 5.
        self.assertEqual(len(h_splits), 5, splits)

        # Verify all 6 enabled agents got panes and row 1 / row 2 placement is in order.
        worker_roles = [p["options"]["@orch_role"] for p in worker_panes]
        self.assertEqual(set(worker_roles), {"codex", "gemini", "sonnet", "local", "reviewer", "qa"})
        row1 = [worker_roles[0], worker_roles[2], worker_roles[3]]
        row2 = [worker_roles[1], worker_roles[4], worker_roles[5]]
        self.assertEqual(row1, ["codex", "gemini", "sonnet"])
        self.assertEqual(row2, ["local", "reviewer", "qa"])
        titles = {p["options"]["@orch_role"]: p["options"]["@title"] for p in worker_panes}
        self.assertEqual(titles["reviewer"], "REVIEWER - reviewer")
        self.assertEqual(titles["qa"], "QA - tester")
        self.assertEqual(len(by_id), 6)

    def test_stop_workers_pattern_matches_whole_registered_id_only(self):
        ws = self.make_workspace()
        self.run_orch(ws, "init")
        self.run_orch(ws, "agent", "add", "local", "--type", "ollama", "--model", "qwen2.5-coder:14b")

        # Extract worker_pattern output from start.sh's helper logic by invoking pkill shim.
        pkill_log = ws["root"] / "pkill.log"
        make_executable(ws["fake_bin"] / "pkill", """#!{python}
import json, os, sys
with open({log!r}, "a") as fh:
    fh.write(json.dumps(sys.argv[1:]) + "\\n")
sys.exit(0)
""".format(python=sys.executable, log=str(pkill_log)))
        make_executable(ws["fake_bin"] / "pgrep", "#!/bin/sh\nexit 1\n")

        self.run_start(ws, "kill")
        self.run_start(ws, "--close-run", "run-1")
        calls = [json.loads(line) for line in pkill_log.read_text().splitlines() if line.strip()]
        self.assertEqual(len(calls), 2, calls)
        pat_all = calls[0][-1]
        pat_run = calls[1][-1]

        kit = str(ws["kit"].resolve())
        def ere_match(pat, text):
            return subprocess.run(["grep", "-qE", pat], input=text, text=True).returncode == 0

        self.assertTrue(ere_match(pat_all, "%s/bin/worker local" % kit))
        self.assertTrue(ere_match(pat_all, "%s/bin/worker local 12345-67" % kit))
        self.assertTrue(ere_match(pat_all, "%s/bin/worker codex 12345-67" % kit))
        self.assertFalse(ere_match(pat_all, "%s/bin/worker local2" % kit))
        self.assertFalse(ere_match(pat_all, "%s/bin/worker local2 12345-67" % kit))
        self.assertFalse(ere_match(pat_all, "%s/bin/worker other 12345-67" % kit))

        self.assertTrue(ere_match(pat_run, "%s/bin/worker local run-1" % kit))
        self.assertFalse(ere_match(pat_run, "%s/bin/worker local run-10" % kit))
        self.assertFalse(ere_match(pat_run, "%s/bin/worker local2 run-1" % kit))


class WorkerTests(LauncherWorkspaceMixin, unittest.TestCase):
    def start_worker(self, ws, lane, extra_env=None):
        env = dict(ws["env"], ORCH_POLL="1", ORCH_WATCH_TICK="1")
        if extra_env:
            env.update(extra_env)
        out_path = ws["root"] / ("%s-worker.out" % lane)
        fh = open(out_path, "w")
        self.addCleanup(fh.close)
        proc = subprocess.Popen(
            ["/bin/bash", str(ws["kit"] / "bin" / "worker"), lane, "test-run"],
            cwd=str(ws["proj"]), env=env, stdout=fh, stderr=subprocess.STDOUT,
            stdin=subprocess.DEVNULL,
        )

        def stop():
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=5)

        self.addCleanup(stop)
        return proc, out_path

    def task_json(self, ws, tid):
        return json.loads(self.run_orch(ws, "show", tid, "--json").stdout)

    def test_claimed_model_effort_and_env_isolation_across_lanes(self):
        ws = self.make_workspace()
        self.run_orch(ws, "init")

        # 1. Codex per-task override + banner prints "(override)".
        tid_codex = self.run_orch(
            ws, "add", "--to", "codex", "--title", "Codex task",
            "--effort", "low", "--model", "custom-codex-model",
        ).stdout.strip()
        _, codex_out = self.start_worker(ws, "codex", extra_env=POLLUTED_SESSION_ENV)
        done = wait_until(lambda: self.task_json(ws, tid_codex)["status"] == "review", timeout=15)
        self.assertTrue(done, codex_out.read_text())

        t_codex = self.task_json(ws, tid_codex)
        self.assertEqual(t_codex["model"], "custom-codex-model")
        self.assertIn("(override)", codex_out.read_text())

        rec_codex = next(r for r in self.read_records(ws) if r["cli"] == "codex")
        self.assertIn("-m", rec_codex["argv"])
        self.assertEqual(rec_codex["argv"][rec_codex["argv"].index("-m") + 1], "custom-codex-model")
        self.assertIn("model_reasoning_effort=low", rec_codex["argv"])
        for key in POLLUTED_SESSION_ENV:
            self.assertNotIn(key, rec_codex["env"], "leaked env var %s" % key)

        # 2. Gemini settings cell model + run_effort reach agy.
        self.run_orch(ws, "model", "gemini", "high", "custom-gem", "--effort", "max")
        tid_gem = self.run_orch(ws, "add", "--to", "gemini", "--title", "Gemini task", "--effort", "high").stdout.strip()
        _, gem_out = self.start_worker(ws, "gemini", extra_env=POLLUTED_SESSION_ENV)
        done = wait_until(lambda: self.task_json(ws, tid_gem)["status"] == "review", timeout=15)
        self.assertTrue(done, gem_out.read_text())

        rec_gem = next(r for r in self.read_records(ws) if r["cli"] == "agy")
        self.assertIn("--model", rec_gem["argv"])
        self.assertEqual(rec_gem["argv"][rec_gem["argv"].index("--model") + 1], "custom-gem-max")
        for key in POLLUTED_SESSION_ENV:
            self.assertNotIn(key, rec_gem["env"], "leaked env var %s" % key)

        # 3. Sonnet lane receives --model and --effort.
        self.run_orch(ws, "model", "sonnet", "high", "sonnet-4", "--effort", "xhigh")
        tid_son = self.run_orch(ws, "add", "--to", "sonnet", "--title", "Sonnet task", "--effort", "high").stdout.strip()
        _, son_out = self.start_worker(ws, "sonnet", extra_env=POLLUTED_SESSION_ENV)
        done = wait_until(lambda: self.task_json(ws, tid_son)["status"] == "review", timeout=15)
        self.assertTrue(done, son_out.read_text())

        rec_son = next(r for r in self.read_records(ws) if r["cli"] == "claude")
        self.assertIn("--model", rec_son["argv"])
        self.assertEqual(rec_son["argv"][rec_son["argv"].index("--model") + 1], "sonnet-4")
        self.assertIn("--effort", rec_son["argv"])
        self.assertEqual(rec_son["argv"][rec_son["argv"].index("--effort") + 1], "xhigh")
        for key in POLLUTED_SESSION_ENV:
            self.assertNotIn(key, rec_son["env"], "leaked env var %s" % key)

        # 4. Sonnet lane with run_effort=none omits --effort (unsupported by claude CLI).
        self.run_orch(ws, "model", "sonnet", "low", "sonnet-4", "--effort", "none")
        tid_son_none = self.run_orch(ws, "add", "--to", "sonnet", "--title", "Sonnet none", "--effort", "low").stdout.strip()
        done = wait_until(lambda: self.task_json(ws, tid_son_none)["status"] == "review", timeout=15)
        self.assertTrue(done, son_out.read_text())
        rec_son_none = [r for r in self.read_records(ws) if r["cli"] == "claude"][-1]
        self.assertNotIn("--effort", rec_son_none["argv"])

    def test_cancel_running_task_kills_process_tree_without_submit(self):
        ws = self.make_workspace()
        self.run_orch(ws, "init")
        tid = self.run_orch(ws, "add", "--to", "codex", "--title", "Long task").stdout.strip()
        pid_file = ws["root"] / "child-pids.json"

        proc, out_path = self.start_worker(ws, "codex", extra_env={
            "FAKE_CLI_MODE": "sleep_with_child",
            "FAKE_CLI_PID_FILE": str(pid_file),
        })
        self.assertTrue(wait_until(lambda: pid_file.exists(), timeout=15), out_path.read_text())
        pids = json.loads(pid_file.read_text())
        self.assertEqual(self.task_json(ws, tid)["status"], "running")

        self.run_orch(ws, "cancel", tid)

        # Both parent CLI and spawned child must terminate.
        self.assertTrue(
            wait_until(lambda: not pid_alive(pids["parent"]) and not pid_alive(pids["child"]), timeout=10),
            (pids, out_path.read_text()),
        )
        # Worker must return to idle without submitting and stay alive.
        self.assertTrue(
            wait_until(lambda: json.loads((ws["kit"] / "state/agents/codex.json").read_text())["status"] == "idle", timeout=10),
            out_path.read_text(),
        )
        self.assertIsNone(proc.poll())
        self.assertEqual(self.task_json(ws, tid)["status"], "cancelled")
        self.assertEqual(self.task_json(ws, tid)["result"], "")
        self.assertIn("stopped without submitting", out_path.read_text())

        # Verify the same worker continues polling and completes a follow-up task.
        tid2 = self.run_orch(ws, "add", "--to", "codex", "--title", "Follow-up task").stdout.strip()
        self.assertTrue(
            wait_until(lambda: self.task_json(ws, tid2)["status"] == "review", timeout=15),
            out_path.read_text(),
        )
        self.assertEqual(self.task_json(ws, tid)["status"], "cancelled")

    def test_worker_handles_exit_5_from_submit_gracefully(self):
        ws = self.make_workspace()
        self.run_orch(ws, "init")
        tid = self.run_orch(ws, "add", "--to", "codex", "--title", "Race task").stdout.strip()

        proc, out_path = self.start_worker(ws, "codex", extra_env={
            "FAKE_CLI_MODE": "cancel_self_then_result",
            "FAKE_CANCEL_TID": tid,
            "FAKE_ORCH_BIN": str(ws["kit"] / "bin" / "orch"),
            "ORCH_WATCH_TICK": "10",
        })
        self.assertTrue(
            wait_until(lambda: "skipped submit" in out_path.read_text(), timeout=15),
            out_path.read_text(),
        )
        self.assertIsNone(proc.poll())
        self.assertEqual(self.task_json(ws, tid)["status"], "cancelled")

    def test_unknown_and_invalid_agent_ids_rejected(self):
        ws = self.make_workspace()
        self.run_orch(ws, "init")
        for bad in ("unknown", "../etc", "architect", "local.*"):
            res = subprocess.run(
                ["/bin/bash", str(ws["kit"] / "bin" / "worker"), bad],
                cwd=str(ws["proj"]), env=ws["env"], capture_output=True, text=True, timeout=10,
            )
            self.assertNotEqual(res.returncode, 0, bad)

    def test_ollama_agent_runs_with_fake_codex_and_generic_prompt(self):
        ws = self.make_workspace()
        self.run_orch(ws, "init")
        self.run_orch(ws, "agent", "add", "local", "--type", "ollama", "--model", "qwen2.5-coder:14b", "--role", "local-builder")

        tid = self.run_orch(ws, "add", "--to", "local", "--title", "Build helper").stdout.strip()
        _, out_path = self.start_worker(ws, "local")
        done = wait_until(lambda: self.task_json(ws, tid)["status"] == "review", timeout=15)
        self.assertTrue(done, out_path.read_text())

        records = [r for r in self.read_records(ws) if r["cli"] == "codex"]
        self.assertEqual(len(records), 1)
        argv = records[0]["argv"]
        self.assertIn("--oss", argv)
        self.assertIn("--local-provider", argv)
        self.assertEqual(argv[argv.index("--local-provider") + 1], "ollama")
        self.assertIn("-m", argv)
        self.assertEqual(argv[argv.index("-m") + 1], "qwen2.5-coder:14b")
        prompt = argv[-1]
        self.assertIn("You are local, a local-builder on the Nova Agents team", prompt)
        self.assertIn("Build helper", prompt)

    def test_custom_agent_prompt_file_no_shell_injection_and_reload(self):
        ws = self.make_workspace()
        self.run_orch(ws, "init")
        make_executable(ws["fake_bin"] / "mybot", FAKE_CLI_TEMPLATE.format(python=sys.executable, name="mybot"))
        self.run_orch(
            ws, "agent", "add", "bot", "--type", "custom",
            "--command", "mybot --flag v1 --prompt {prompt_file}",
            "--role", "reviewer",
        )

        marker = ws["root"] / "pwned"
        evil_title = "Check $(touch %s) `touch %s` ; touch %s" % (marker, marker, marker)
        tid1 = self.run_orch(ws, "add", "--to", "bot", "--title", evil_title).stdout.strip()
        _, out_path = self.start_worker(ws, "bot")
        done = wait_until(lambda: self.task_json(ws, tid1)["status"] == "review", timeout=15)
        self.assertTrue(done, out_path.read_text())
        self.assertFalse(marker.exists(), "title was executed by a shell!")

        rec1 = self.read_records(ws)[-1]
        self.assertEqual(rec1["cli"], "mybot")
        # {prompt_file} replaces the token and prompt text is NOT appended as an extra arg.
        self.assertEqual(rec1["argv"][:3], ["--flag", "v1", "--prompt"])
        self.assertEqual(len(rec1["argv"]), 4)
        pfile = Path(rec1["argv"][3])
        self.assertTrue(pfile.exists())
        ptext = pfile.read_text()
        self.assertIn("You are bot, a reviewer on the Nova Agents team", ptext)
        self.assertIn(evil_title, ptext)

        # Updating agent command is picked up on the next task without restarting worker.
        self.run_orch(ws, "agent", "set", "bot", "--command", "mybot --flag v2")
        self.run_orch(ws, "config", "worker.poll", "1")
        tid2 = self.run_orch(ws, "add", "--to", "bot", "--title", "Second custom task").stdout.strip()
        done2 = wait_until(lambda: self.task_json(ws, tid2)["status"] == "review", timeout=15)
        self.assertTrue(done2, out_path.read_text())
        rec2 = self.read_records(ws)[-1]
        self.assertEqual(rec2["argv"][:2], ["--flag", "v2"])
        self.assertIn("Second custom task", rec2["argv"][-1])

    def test_disabled_while_idle_keeps_pane_and_resumes_when_enabled(self):
        ws = self.make_workspace()
        self.run_orch(ws, "init")
        self.run_orch(ws, "agent", "add", "local", "--type", "ollama", "--model", "qwen2.5-coder:14b")

        proc, out_path = self.start_worker(ws, "local")
        self.assertTrue(
            wait_until(lambda: (ws["kit"] / "state/agents/local.json").exists()
                       and json.loads((ws["kit"] / "state/agents/local.json").read_text())["status"] == "idle",
                       timeout=10),
            out_path.read_text(),
        )

        # Disable while idle: worker stays alive, prints it is off, sets status off.
        self.run_orch(ws, "agent", "disable", "local")
        self.assertTrue(
            wait_until(lambda: "is off" in out_path.read_text()
                       and json.loads((ws["kit"] / "state/agents/local.json").read_text())["status"] == "off",
                       timeout=10),
            out_path.read_text(),
        )
        self.assertIsNone(proc.poll())

        # Task queued while disabled must NOT be claimed.
        tid = self.run_orch(ws, "add", "--to", "local", "--title", "Wait for resume").stdout.strip()
        time.sleep(1.5)
        self.assertEqual(self.task_json(ws, tid)["status"], "queued")
        self.assertIsNone(proc.poll())

        # Re-enable: worker prints resume and completes the queued task.
        self.run_orch(ws, "agent", "enable", "local")
        self.assertTrue(
            wait_until(lambda: self.task_json(ws, tid)["status"] == "review", timeout=15),
            out_path.read_text(),
        )
        self.assertIn("resuming", out_path.read_text())
        self.assertIsNone(proc.poll())

    def test_claude_stream_live_log_growth_single_result_and_cancel(self):
        ws = self.make_workspace()
        self.run_orch(ws, "init")

        stage1_ready = ws["root"] / "stage1.ready"
        stage2_go = ws["root"] / "stage2.go"
        slow_claude = """#!{python}
import json, os, subprocess, sys, time
from pathlib import Path

if len(sys.argv) == 2 and sys.argv[1] == "--version":
    print("claude fake-1.0")
    sys.exit(0)

record_path = os.environ.get("FAKE_CLI_RECORD")
if record_path:
    with open(record_path, "a") as fh:
        fh.write(json.dumps({{"cli": "claude", "argv": sys.argv[1:]}}) + "\\n")

mode = os.environ.get("FAKE_CLAUDE_STREAM_MODE", "slow")
if mode == "slow":
    def emit(obj):
        print(json.dumps(obj), flush=True)

    emit({{"type": "system", "subtype": "init"}})
    emit({{"type": "assistant", "message": {{"content": [
        {{"type": "text", "text": "Step 1: inspecting repo"}},
        {{"type": "tool_use", "name": "Bash", "input": {{"command": "npm test"}}}},
    ]}}}})
    Path({ready!r}).write_text("ready")

    deadline = time.time() + 10
    while time.time() < deadline and not Path({go!r}).exists():
        time.sleep(0.05)

    # Tool result and echoed prompt must not appear in log.
    emit({{"type": "user", "message": {{"role": "user", "content": [
        {{"type": "tool_result", "content": "SECRET_TOOL_RESULT_DO_NOT_LOG"}}
    ]}}}})
    emit({{"type": "unknown_future_event", "text": "SHOULD_BE_IGNORED"}})
    print("plain stderr-like line", flush=True)
    # Tool use with control chars and >160 chars must be sanitized and truncated.
    emit({{"type": "assistant", "message": {{"content": [
        {{"type": "tool_use", "name": "Edit", "input": {{"file_path": "src/a.ts"}}}},
        {{"type": "tool_use", "name": "Bash", "input": {{"command": "\\x1b[31mecho\\x07\\n" + "x" * 220}}}},
    ]}}}})
    final_msg = "All checks passed.\\n\\n## RESULT\\nStatus: done\\nSummary: streamed cleanly"
    emit({{"type": "assistant", "message": {{"content": [{{"type": "text", "text": final_msg}}]}}}})
    emit({{"type": "result", "subtype": "success", "is_error": False, "result": final_msg}})
    sys.exit(0)

if mode == "cancel_tree":
    pid_file = Path(os.environ["FAKE_CLI_PID_FILE"])
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
    pid_file.write_text(json.dumps({{"parent": os.getpid(), "child": child.pid}}))
    print(json.dumps({{"type": "assistant", "message": {{"content": [{{"type": "text", "text": "Working slowly..."}}]}}}}), flush=True)
    time.sleep(30)
    sys.exit(0)
""".format(python=sys.executable, ready=str(stage1_ready), go=str(stage2_go))

        make_executable(ws["fake_bin"] / "claude", slow_claude)

        tid = self.run_orch(ws, "add", "--to", "sonnet", "--title", "Stream test").stdout.strip()
        proc, out_path = self.start_worker(ws, "sonnet", extra_env={"FAKE_CLAUDE_STREAM_MODE": "slow"})

        # Wait until stage 1 events were emitted while claude is STILL running.
        self.assertTrue(wait_until(lambda: stage1_ready.exists(), timeout=15), out_path.read_text())
        log_path = ws["kit"] / "state/logs" / ("%s.log" % tid)
        self.assertTrue(
            wait_until(lambda: log_path.exists() and "· Bash: npm test" in log_path.read_text(), timeout=5),
            log_path.read_text() if log_path.exists() else "",
        )
        mid_log = log_path.read_text()
        self.assertIn("Step 1: inspecting repo", mid_log)
        self.assertEqual(self.task_json(ws, tid)["status"], "running")

        # Let claude finish stage 2.
        stage2_go.write_text("go")
        self.assertTrue(wait_until(lambda: self.task_json(ws, tid)["status"] == "review", timeout=15), out_path.read_text())

        # Verify stream-json flags were added automatically.
        rec = self.read_records(ws)[-1]
        self.assertIn("--output-format", rec["argv"])
        self.assertEqual(rec["argv"][rec["argv"].index("--output-format") + 1], "stream-json")
        self.assertIn("--verbose", rec["argv"])

        final_log = log_path.read_text()
        self.assertEqual(final_log.count("## RESULT"), 1, final_log)
        self.assertIn("· Edit: src/a.ts", final_log)
        self.assertIn("plain stderr-like line", final_log)
        self.assertNotIn("SECRET_TOOL_RESULT_DO_NOT_LOG", final_log)
        self.assertNotIn("SHOULD_BE_IGNORED", final_log)
        # Check long/control-char tool line is <= 160 chars and stripped of BEL/ANSI.
        long_lines = [ln for ln in final_log.splitlines() if ln.startswith("· Bash: echo")]
        self.assertEqual(len(long_lines), 1, final_log)
        self.assertLessEqual(len(long_lines[0]), 160)
        self.assertNotIn("\x07", long_lines[0])
        self.assertNotIn("\x1b", long_lines[0])
        self.assertIn("streamed cleanly", self.task_json(ws, tid)["result"])

        # Now test cancel kills the whole process tree through claude-stream.
        proc.terminate()
        proc.wait(timeout=5)
        pid_file = ws["root"] / "claude-cancel-pids.json"
        tid2 = self.run_orch(ws, "add", "--to", "sonnet", "--title", "Cancel stream").stdout.strip()
        proc2, out2 = self.start_worker(ws, "sonnet", extra_env={
            "FAKE_CLAUDE_STREAM_MODE": "cancel_tree",
            "FAKE_CLI_PID_FILE": str(pid_file),
        })
        self.assertTrue(wait_until(lambda: pid_file.exists(), timeout=15), out2.read_text())
        pids = json.loads(pid_file.read_text())
        self.run_orch(ws, "cancel", tid2)
        self.assertTrue(
            wait_until(lambda: not pid_alive(pids["parent"]) and not pid_alive(pids["child"]), timeout=10),
            (pids, out2.read_text()),
        )
        self.assertTrue(
            wait_until(lambda: json.loads((ws["kit"] / "state/agents/sonnet.json").read_text())["status"] == "idle", timeout=10),
            out2.read_text(),
        )
        self.assertEqual(self.task_json(ws, tid2)["status"], "cancelled")
        self.assertIsNone(proc2.poll())

    def test_claude_stream_exit_codes_is_error_and_explicit_output_format(self):
        ws = self.make_workspace()
        stream_bin = str(ws["kit"] / "bin" / "claude-stream")

        # 1. Non-zero exit code from wrapped command is propagated.
        res_exit = subprocess.run(
            [sys.executable, stream_bin, sys.executable, "-c", "import sys; print('err line'); sys.exit(7)"],
            capture_output=True, text=True, timeout=10,
        )
        self.assertEqual(res_exit.returncode, 7)
        self.assertIn("err line", res_exit.stdout)

        # 2. result event with is_error=True causes non-zero exit even if process exited 0.
        res_is_err = subprocess.run(
            [sys.executable, stream_bin, sys.executable, "-c",
             "import json; print(json.dumps({'type':'result','is_error':True,'result':'API failure'}))"],
            capture_output=True, text=True, timeout=10,
        )
        self.assertNotEqual(res_is_err.returncode, 0)
        self.assertIn("API failure", res_is_err.stdout)

        # 3. Standalone SIGTERM kills child and exits non-zero.
        pid_file = ws["root"] / "standalone-stream.pid"
        p = subprocess.Popen(
            [sys.executable, stream_bin, sys.executable, "-c",
             "import os, time; open(%r, 'w').write(str(os.getpid())); print('started', flush=True); time.sleep(30)" % str(pid_file)],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )
        self.assertTrue(wait_until(lambda: pid_file.exists(), timeout=5))
        child_pid = int(pid_file.read_text().strip())
        p.terminate()
        rc = p.wait(timeout=5)
        p.stdout.close()
        p.stderr.close()
        self.assertNotEqual(rc, 0)
        self.assertTrue(wait_until(lambda: not pid_alive(child_pid), timeout=5))

        # 4. Claude agent whose command already has --output-format is NOT wrapped or modified.
        self.run_orch(ws, "init")
        tid = self.run_orch(ws, "add", "--to", "sonnet", "--title", "Explicit format").stdout.strip()
        _, out_path = self.start_worker(ws, "sonnet", extra_env={
            "SONNET_CMD": "claude -p --model {model} --output-format text",
        })
        self.assertTrue(wait_until(lambda: self.task_json(ws, tid)["status"] == "review", timeout=15), out_path.read_text())
        rec = self.read_records(ws)[-1]
        self.assertEqual(rec["argv"][rec["argv"].index("--output-format") + 1], "text")
        self.assertNotIn("stream-json", rec["argv"])


class InstallScriptTests(LauncherWorkspaceMixin, unittest.TestCase):
    def test_install_custom_folder_respects_existing_files_and_required_tools(self):
        # Only codex + tmux installed; claude and agy absent.
        ws = self.make_workspace(kit_name="my-team", fake_bins=("codex", "tmux"))
        # Build a clean PATH containing fake_bin + python3 + standard system tools (no real claude/agy).
        sys_bins = []
        for candidate in (Path(sys.executable).parent, Path("/usr/bin"), Path("/bin")):
            s = str(candidate)
            if s not in sys_bins:
                sys_bins.append(s)
        clean_path = ":".join([str(ws["fake_bin"])] + sys_bins)

        env = dict(ws["env"], PATH=clean_path, ORCH_ARCHITECT="codex", ORCH_WORKERS="codex")
        res = subprocess.run(
            ["/bin/bash", str(ws["kit"] / "install.sh")],
            cwd=str(ws["proj"]), env=env, capture_output=True, text=True, timeout=15,
        )
        self.assertEqual(res.returncode, 0, (res.stdout, res.stderr))
        self.assertTrue((ws["proj"] / ".claude/skills/orchestrator/SKILL.md").exists())

        # Generated .claude/settings.json uses custom folder name.
        claude_settings = (ws["proj"] / ".claude/settings.json").read_text()
        self.assertIn("my-team/bin/orch", claude_settings)
        self.assertNotIn(".orchestra", claude_settings)

        # Existing .claude/settings.json and kit/settings.json are never overwritten.
        (ws["proj"] / ".claude/settings.json").write_text('{"custom": true}\n')
        (ws["kit"] / "settings.json").write_text('{"architect": {"provider": "codex"}}\n')

        # Existing symlinks pointing to another install are preserved without --force.
        bin_dir = ws["home"] / ".local" / "bin"
        other_orch = ws["root"] / "other-install-orch"
        other_orch.write_text("#!/bin/sh\n")
        (bin_dir / "orch").unlink()
        (bin_dir / "orch").symlink_to(other_orch)

        res2 = subprocess.run(
            ["/bin/bash", str(ws["kit"] / "install.sh")],
            cwd=str(ws["proj"]), env=env, capture_output=True, text=True, timeout=15,
        )
        self.assertEqual(res2.returncode, 0, (res2.stdout, res2.stderr))
        self.assertEqual((ws["proj"] / ".claude/settings.json").read_text(), '{"custom": true}\n')
        self.assertEqual(json.loads((ws["kit"] / "settings.json").read_text())["architect"]["provider"], "codex")
        self.assertEqual(os.readlink(bin_dir / "orch"), str(other_orch))
        self.assertIn("another install", res2.stdout)

        # With --force, symlink is replaced and install.sh says so.
        res3 = subprocess.run(
            ["/bin/bash", str(ws["kit"] / "install.sh"), "--force"],
            cwd=str(ws["proj"]), env=env, capture_output=True, text=True, timeout=15,
        )
        self.assertEqual(res3.returncode, 0, (res3.stdout, res3.stderr))
        self.assertEqual(os.readlink(bin_dir / "orch"), str(ws["kit"] / "bin" / "orch"))
        self.assertIn("replaced", res3.stdout)
        # Existing settings.json STILL preserved even with --force.
        self.assertEqual((ws["proj"] / ".claude/settings.json").read_text(), '{"custom": true}\n')

        # Missing required CLI fails install check.
        env_missing = dict(env, ORCH_ARCHITECT="gemini", ORCH_WORKERS="gemini")
        # Clear saved codex choice so ORCH_ARCHITECT=gemini takes effect.
        (ws["kit"] / "settings.json").unlink()
        res4 = subprocess.run(
            ["/bin/bash", str(ws["kit"] / "install.sh")],
            cwd=str(ws["proj"]), env=env_missing, capture_output=True, text=True, timeout=15,
        )
        self.assertEqual(res4.returncode, 1, (res4.stdout, res4.stderr))
        self.assertIn("agy", res4.stdout)
        self.assertIn("required", res4.stdout)

    def test_install_checks_clis_for_enabled_registry_agents(self):
        ws = self.make_workspace(fake_bins=("codex", "tmux"))
        sys_bins = []
        for candidate in (Path(sys.executable).parent, Path("/usr/bin"), Path("/bin")):
            s = str(candidate)
            if s not in sys_bins:
                sys_bins.append(s)
        clean_path = ":".join([str(ws["fake_bin"])] + sys_bins)
        env = dict(ws["env"], PATH=clean_path, ORCH_ARCHITECT="codex")

        # Disable gemini and sonnet in settings.json; add an enabled custom agent needing my-cli.
        self.run_orch(ws, "init")
        self.run_orch(ws, "agent", "disable", "gemini")
        self.run_orch(ws, "agent", "disable", "sonnet")
        self.run_orch(ws, "agent", "add", "bot", "--type", "custom", "--command", "my-cli --run")

        # Missing my-cli fails install check; disabled claude/agy are not required.
        res_fail = subprocess.run(
            ["/bin/bash", str(ws["kit"] / "install.sh")],
            cwd=str(ws["proj"]), env=env, capture_output=True, text=True, timeout=15,
        )
        self.assertEqual(res_fail.returncode, 1, (res_fail.stdout, res_fail.stderr))
        self.assertIn("my-cli", res_fail.stdout)
        self.assertIn("required", res_fail.stdout)

        # Adding my-cli to PATH makes install succeed (even without claude or agy).
        make_executable(ws["fake_bin"] / "my-cli", "#!/bin/sh\necho my-cli\n")
        res_ok = subprocess.run(
            ["/bin/bash", str(ws["kit"] / "install.sh")],
            cwd=str(ws["proj"]), env=env, capture_output=True, text=True, timeout=15,
        )
        self.assertEqual(res_ok.returncode, 0, (res_ok.stdout, res_ok.stderr))
        self.assertIn("my-cli", res_ok.stdout)


if __name__ == "__main__":
    unittest.main()
