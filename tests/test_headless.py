"""Headless supervision with isolated boards, real workers, and fake CLIs."""
import json
import io
import os
from pathlib import Path
import re
import runpy
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest import mock

from tests.test_launcher import LauncherWorkspaceMixin, make_executable, pid_alive, wait_until


class HeadlessTests(LauncherWorkspaceMixin, unittest.TestCase):
    def workspace(self):
        ws = self.make_workspace(fake_bins=("codex", "agy", "claude"))
        # An explicit tool directory proves no installed tmux can be invoked.
        for name in ("bash", "env", "dirname", "clear", "mkdir", "date", "cksum", "sleep",
                     "pgrep", "tail", "head", "grep", "cut", "rm", "cat", "tr"):
            (ws["fake_bin"] / name).symlink_to(shutil.which(name))
        (ws["fake_bin"] / "python3").symlink_to(sys.executable)
        ws["env"].update(PATH=str(ws["fake_bin"]), ORCH_POLL="1", ORCH_WATCH_TICK="1")
        self.assertIsNone(shutil.which("tmux", path=ws["env"]["PATH"]))
        self.configure_process_listing(ws)
        self.run_orch(ws, "init")
        for agent in ("gemini", "sonnet"):
            self.run_orch(ws, "agent", "disable", agent)
        return ws

    def events(self, ws):
        path = ws["root"] / "team.out"
        if not path.exists():
            return []
        return [json.loads(line) for line in path.read_text().splitlines() if line.endswith("}")]

    def start(self, ws, *args, pipe=False, devnull=False):
        out = open(ws["root"] / "team.out", "a")
        err = open(ws["root"] / "team.err", "a")
        self.addCleanup(out.close)
        self.addCleanup(err.close)
        proc = subprocess.Popen(
            [str(ws["kit"] / "bin/team"), "run", "--run", "test-headless", *args],
            env=ws["env"], stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL if devnull else (subprocess.PIPE if pipe else out), stderr=err,
        )

        def cleanup():
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=5)
            proc.stdin.close()
            if proc.stdout:
                proc.stdout.close()
            # Only exact pids from this test; also clean up if an assertion fails.
            pids = self.pids(ws)
            for pid in pids:
                try:
                    os.killpg(pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                try:
                    os.kill(pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
        self.addCleanup(cleanup)
        return proc

    def pids(self, ws):
        pids = [e["pid"] for e in self.events(ws) if e["type"] == "worker_started"]
        pids.extend(record["pid"] for record in self.read_records(ws))
        path = ws["root"] / "cli-pids.json"
        if path.exists():
            pids.extend(json.loads(path.read_text()).values())
        hb = ws["kit"] / "state/agents/codex.json"
        if hb.exists():
            pid = json.loads(hb.read_text()).get("pid")
            if pid:
                pids.append(pid)
        return set(pids)

    def assert_stopped(self, ws, proc, code=0, released=True, pids=None):
        self.assertEqual(proc.wait(timeout=15), code, (ws["root"] / "team.err").read_text())
        pids = pids or self.pids(ws)
        self.assertTrue(pids)
        self.assertTrue(wait_until(lambda: all(not pid_alive(p) for p in pids), timeout=5), pids)
        team = json.loads(self.run_orch(ws, "team", "--json").stdout)
        if released:
            self.assertIsNone(team["run"])
        return team

    def running(self, ws, *args, pipe=False, devnull=False):
        tid = self.run_orch(ws, "add", "--to", "codex", "--title", "Long task").stdout.strip()
        ws["env"].update(FAKE_CLI_MODE="sleep_with_child",
                         FAKE_CLI_PID_FILE=str(ws["root"] / "cli-pids.json"))
        proc = self.start(ws, *args, pipe=pipe, devnull=devnull)
        self.assertTrue(wait_until(lambda: (ws["root"] / "cli-pids.json").exists()),
                        (ws["root"] / "team.err").read_text())
        return proc, tid

    def status(self, ws, tid):
        return json.loads(self.run_orch(ws, "show", tid, "--json").stdout)["status"]

    def task(self, ws, tid):
        return json.loads(self.run_orch(ws, "show", tid, "--json").stdout)

    def progress_cli(self, ws, body):
        ws["env"]["FAKE_PROGRESS_ROOT"] = str(ws["root"])
        make_executable(ws["fake_bin"] / "codex", "#!%s\n" % sys.executable + '''
import os, sys, time
from pathlib import Path
root = Path(os.environ["FAKE_PROGRESS_ROOT"])
prompt = sys.argv[-1]
(root / "received-prompt.md").write_text(prompt)
def wait_for(name):
    while not (root / name).exists():
        time.sleep(0.05)
''' + body)

    def test_progress_arrives_live_ignores_bad_lines_and_keeps_last_valid(self):
        ws = self.workspace()
        tid = self.run_orch(ws, "add", "--to", "codex", "--title", "Live progress").stdout.strip()
        self.progress_cli(ws, '''
print("PROGRESS 1/3: Reading", flush=True)
print("PROGRESS 2/3: Writing tests", flush=True)
wait_for("bad-lines")
for line in ("PROGRESS 5/3: invalid", "PROGRESS 0/0: invalid", "PROGRESS 1/3: bad\\x1b[31m",
             "PROGRESS 1/3: bad\\ttext", "PROGRESS 1/3: " + "x" * 121,
             "PROGRESS 1/3: " + "x" * 100000):
    print(line, flush=True)
(root / "bad-lines-sent").touch()
wait_for("finish")
print("PROGRESS 3/3: Checking results")
print("## RESULT\\nStatus: done\\nSummary: Progress checked", flush=True)
''')
        proc = self.start(ws)
        self.assertTrue(wait_until(lambda: (self.task(ws, tid).get("runs") or [{}])[-1].get("progress", {}).get("step") == 2,
                                   timeout=20))
        task = self.task(ws, tid)
        self.assertEqual(task["status"], "running")
        self.assertEqual(task["runs"][-1]["progress"]["text"], "Writing tests")
        progress = task["runs"][-1]["progress"]
        (ws["root"] / "bad-lines").touch()
        self.assertTrue(wait_until(lambda: (ws["root"] / "bad-lines-sent").exists()))
        time.sleep(2)
        self.assertEqual(self.task(ws, tid)["runs"][-1]["progress"], progress)
        self.assertEqual(self.status(ws, tid), "running")
        (ws["root"] / "finish").touch()
        self.assertTrue(wait_until(lambda: self.status(ws, tid) == "review", timeout=20))
        task = self.task(ws, tid)
        self.assertEqual(task["runs"][-1]["progress"]["step"], 3)
        self.assertIn("Summary: Progress checked", task["runs"][-1]["result"])
        events = (ws["kit"] / "state/events.jsonl").read_text()
        self.assertNotIn('"type": "progress"', events)
        proc.terminate()
        self.assert_stopped(ws, proc)

    def test_echoed_prompt_and_missing_reports_do_not_invent_progress(self):
        ws = self.workspace()
        tid = self.run_orch(ws, "add", "--to", "codex", "--title", "Echo test",
                           "--body", "Example only:\nPROGRESS 2/3: echoed instruction").stdout.strip()
        self.progress_cli(ws, '''
print(prompt, flush=True)
print("PROGRESS 5/3: bad", flush=True)
wait_for("finish")
print("## RESULT\\nStatus: done\\nSummary: No report", flush=True)
''')
        proc = self.start(ws)
        self.assertTrue(wait_until(lambda: (ws["root"] / "received-prompt.md").exists(), timeout=20))
        time.sleep(2)
        self.assertEqual(self.status(ws, tid), "running")
        self.assertNotIn("progress", self.task(ws, tid)["runs"][-1])
        (ws["root"] / "finish").touch()
        self.assertTrue(wait_until(lambda: self.status(ws, tid) == "review", timeout=20))
        self.assertNotIn("progress", self.task(ws, tid)["runs"][-1])
        self.assertNotIn("echoed instruction", self.task(ws, tid)["result"])
        proc.terminate()
        self.assert_stopped(ws, proc)

    def test_progress_at_exit_is_read_without_a_watch_tick(self):
        ws = self.workspace()
        ws["env"]["ORCH_WATCH_TICK"] = "3600"
        tid = self.run_orch(ws, "add", "--to", "codex", "--title", "Buffered progress").stdout.strip()
        self.progress_cli(ws, '''
print("## RESULT\\nStatus: done\\nSummary: Buffered output")
print("PROGRESS 3/3: Finished", end="", flush=True)
''')
        proc = self.start(ws)
        self.assertTrue(wait_until(lambda: self.status(ws, tid) == "review", timeout=20))
        self.assertEqual(self.task(ws, tid)["runs"][-1]["progress"]["step"], 3)
        proc.terminate()
        self.assert_stopped(ws, proc)

    def test_continue_and_reject_run_with_prior_result_and_new_message(self):
        for command in ("continue", "reject"):
            with self.subTest(command=command):
                ws = self.workspace()
                tid = self.run_orch(ws, "add", "--to", "codex", "--title", "Continue work",
                                   "--body", "Original scope").stdout.strip()
                self.run_orch(ws, "claim", "codex")
                self.run_orch(ws, "submit", tid, "--result", "## RESULT\nSummary: Earlier implementation\nPROGRESS 1/3: earlier output")
                self.run_orch(ws, command, tid, "--note", "Add the missing edge case")
                self.progress_cli(ws, '''
print(prompt, flush=True)
print("PROGRESS 1/3: earlier output", flush=True)
print("## RESULT\\nStatus: done\\nSummary: Edge case covered", flush=True)
''')
                proc = self.start(ws)
                self.assertTrue(wait_until(lambda: self.status(ws, tid) == "review", timeout=20))
                prompt = (ws["root"] / "received-prompt.md").read_text()
                self.assertLess(prompt.index("# THIS TASK CONTINUES"), prompt.index("# YOUR TASK"))
                self.assertLess(prompt.index("Earlier implementation"), prompt.index("Add the missing edge case"))
                self.assertIn("## What to do now\n\n" + ("FOLLOW UP: " if command == "continue" else "CHANGES REQUESTED: ") +
                              "Add the missing edge case", prompt)
                self.assertIn("Original scope", prompt)
                task = self.task(ws, tid)
                self.assertIn("Earlier implementation", task["runs"][0]["result"])
                self.assertIn("Edge case covered", task["runs"][1]["result"])
                self.assertNotIn("Earlier implementation", task["result"])
                self.assertEqual(task["runs"][1]["progress"]["step"], 1)
                proc.terminate()
                self.assert_stopped(ws, proc)

    def unit_team(self, ws):
        module = runpy.run_path(str(ws["kit"] / "bin/team"))
        out = open(ws["root"] / "unit.out", "w")
        self.addCleanup(out.close)
        with mock.patch.object(sys, "stdout", out):
            team = module["Team"](SimpleNamespace(run="unit", owner="headless", stdin_guard=False))
        team.emit = mock.Mock()
        team.read_team = mock.Mock(return_value={"run": "unit", "pid": os.getpid()})
        return team, module

    def record_supervisor_calls(self, ws):
        orch = ws["kit"] / "bin/orch"
        shebang, body = orch.read_text().split("\n", 1)
        orch.write_text(shebang + "\n" + '''
import json, os, sys
from pathlib import Path
if os.environ.get("ORCH_AGENT") == "architect":
    with Path(os.environ["ORCH_HOME"]).joinpath("calls.jsonl").open("a") as log:
        log.write(json.dumps(sys.argv[1:]) + "\\n")
    if sys.argv[1:] == ["agent", "--json"] and Path(os.environ["ORCH_HOME"]).joinpath("fail-read").exists():
        print("invalid agent json")
        sys.exit(0)
''' + body)

    def supervisor_calls(self, ws):
        path = ws["kit"] / "calls.jsonl"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def test_devnull_stdout_keeps_running_and_stops_cli_tree(self):
        ws = self.workspace()
        proc, tid = self.running(ws, devnull=True)
        self.assertEqual(self.status(ws, tid), "running")
        self.assertIsNone(proc.poll())
        proc.terminate()
        self.assert_stopped(ws, proc)
        self.assertEqual(self.status(ws, tid), "queued")

    def test_regular_file_stdout_keeps_running_and_writes_events(self):
        ws = self.workspace()
        proc, tid = self.running(ws)
        self.assertIsNone(proc.poll())
        self.assertTrue(any(e["type"] == "worker_started" for e in self.events(ws)))
        proc.terminate()
        self.assert_stopped(ws, proc)
        self.assertEqual(self.status(ws, tid), "queued")
        self.assertEqual(self.events(ws)[-1]["type"], "stopped")

    def test_only_pipe_and_socket_stdout_are_polled_and_nonblocking(self):
        ws = self.workspace()
        module = runpy.run_path(str(ws["kit"] / "bin/team"))
        for mode in (stat.S_IFCHR, stat.S_IFREG, stat.S_IFIFO, stat.S_IFSOCK):
            with self.subTest(mode=mode), \
                    mock.patch.object(os, "fstat", return_value=SimpleNamespace(st_mode=mode)), \
                    mock.patch.object(os, "set_blocking") as blocking, \
                    mock.patch.object(module["select"], "poll") as poll:
                module["Team"](SimpleNamespace(run="unit", stdin_guard=False))
                if mode in (stat.S_IFIFO, stat.S_IFSOCK):
                    blocking.assert_called_once_with(sys.stdout.fileno(), False)
                    poll.return_value.register.assert_called_once()
                else:
                    blocking.assert_not_called()
                    poll.return_value.register.assert_not_called()

    def test_stdout_pollnval_is_not_a_hangup(self):
        ws = self.workspace()
        team, module = self.unit_team(ws)
        team.poller = mock.Mock()
        team.poller.poll.return_value = [(team.stdout, module["select"].POLLNVAL)]
        team.io(0)
        self.assertFalse(team.stopping)
        team.poller.unregister.assert_not_called()
        team.poller.poll.return_value = [(team.stdout, module["select"].POLLHUP)]
        team.io(0)
        self.assertTrue(team.stopping)

    def test_bad_lock_read_recovers_without_requeueing_or_restarting(self):
        ws = self.workspace()
        proc, tid = self.running(ws)
        pids = self.pids(ws)
        path = ws["kit"] / "state/team.json"
        original = path.read_text()
        try:
            path.write_text("{")
            self.assertTrue(wait_until(lambda: "read failed (1/10)" in
                                      (ws["root"] / "team.err").read_text()))
        finally:
            path.write_text(original)
        # Allow the next two ticks to read the repaired record.
        time.sleep(2.2)
        self.assertIsNone(proc.poll())
        self.assertEqual(self.status(ws, tid), "running")
        self.assertTrue(all(pid_alive(pid) for pid in pids))
        self.assertEqual(len([e for e in self.events(ws) if e["type"] == "worker_started"]), 1)
        self.assertEqual(len((ws["root"] / "team.err").read_text().splitlines()), 1)
        proc.terminate()
        self.assert_stopped(ws, proc, pids=pids)

    def test_agent_read_error_and_timeout_retry_and_reset_failure_count(self):
        ws = self.workspace()
        for error in (RuntimeError("read failed\nsecond line"),
                      subprocess.TimeoutExpired("orch agent", 5),
                      json.JSONDecodeError("bad json", "{", 1)):
            with self.subTest(error=error):
                team, _ = self.unit_team(ws)
                worker = {"proc": mock.Mock(), "delay": 1, "next": 0}
                team.workers["codex"] = worker
                team.read = mock.Mock(side_effect=[error, [{"id": "codex", "enabled": True}]])
                with mock.patch.object(sys, "stderr") as err:
                    team.tick()
                self.assertEqual(team.failures, 1)
                self.assertFalse(team.stopping)
                self.assertIs(team.workers["codex"], worker)
                self.assertEqual("".join(c.args[0] for c in err.write.call_args_list).count("\n"), 1)
                team.tick()
                self.assertEqual(team.failures, 0)
                self.assertFalse(team.stopping)
                team.tick()
                self.assertEqual(team.read.call_count, 2)

    def test_ten_consecutive_read_failures_stop_with_one(self):
        ws = self.workspace()
        team, module = self.unit_team(ws)
        team.read = mock.Mock(side_effect=RuntimeError("temporarily unreadable"))
        team.orch = mock.Mock(return_value=SimpleNamespace(returncode=0))
        team.groups = mock.Mock(return_value=set())
        team.shutdown = mock.Mock()
        team.io = mock.Mock()
        with mock.patch.object(module["time"], "monotonic", side_effect=range(100)), \
                mock.patch.object(module["signal"], "signal"), mock.patch.object(sys, "stderr"):
            self.assertEqual(team.main(), 1)
        self.assertEqual(team.read.call_count, 10)
        team.shutdown.assert_called_once()

    def test_repeated_agent_read_failures_requeue_and_stop_cli_tree(self):
        ws = self.workspace()
        self.record_supervisor_calls(ws)
        proc, tid = self.running(ws)
        (ws["kit"] / "fail-read").touch()
        with (ws["kit"] / "config.sh").open("a") as config:
            config.write("\n# trigger failed reload\n")
        self.assert_stopped(ws, proc, code=1)
        self.assertEqual(self.status(ws, tid), "queued")
        errors = (ws["root"] / "team.err").read_text().splitlines()
        self.assertEqual(len(errors), 10, errors)
        self.assertIn("read failed (10/10)", errors[-1])

    def test_idle_supervisor_caches_agents_and_reloads_both_config_files(self):
        ws = self.workspace()
        self.record_supervisor_calls(ws)
        proc = self.start(ws)
        self.assertTrue(wait_until(lambda: any(e["type"] == "worker_started" for e in self.events(ws))))
        time.sleep(2.2)
        self.assertEqual(self.supervisor_calls(ws).count(["agent", "--json"]), 1)
        self.assertNotIn(["team", "--json"], self.supervisor_calls(ws))
        with (ws["kit"] / "config.sh").open("a") as config:
            config.write("\n# reload test\n")
        self.assertTrue(wait_until(lambda: self.supervisor_calls(ws).count(["agent", "--json"]) == 2))
        self.run_orch(ws, "agent", "enable", "gemini")
        self.assertTrue(wait_until(lambda: any(e.get("agent") == "gemini" and e["type"] == "worker_started"
                                              for e in self.events(ws))))
        self.assertEqual(self.supervisor_calls(ws).count(["agent", "--json"]), 3)
        proc.terminate()
        self.assert_stopped(ws, proc)

    def test_stale_worker_match_requires_exact_install_agent_run_and_session(self):
        ws = self.workspace()
        team, module = self.unit_team(ws)
        team.stale_run = "old.run"
        team.agents = [{"id": "codex", "enabled": True}, {"id": "sonnet", "enabled": False}]
        worker = (ws["kit"] / "bin/worker").resolve()
        rows = [
            "101 bash %s codex old.run" % worker,
            "102 /bin/bash %s sonnet old.run" % worker,
            "103 %s codex old.run" % worker,
            "104 bash /other/bin/worker codex old.run",
            "105 bash %s unknown old.run" % worker,
            "106 bash %s codex oldXrun" % worker,
            "107 bash %s codex old.run.extra" % worker,
            "108 bash %s codex old.run extra" % worker,
            "109 sh -c bash %s codex old.run" % worker,
            "110 bash %s codex old.run" % worker,
        ]
        with mock.patch.object(module["subprocess"], "run", return_value=SimpleNamespace(stdout="\n".join(rows))), \
                mock.patch.object(os, "getsid", side_effect=lambda pid: 999 if pid == 110 else pid):
            self.assertEqual(team.stale_workers(), {101, 102, 103})

    def test_sigkill_restart_cleans_old_worker_and_cli_before_reclaim(self):
        ws = self.workspace()
        if not (ws["fake_bin"] / "ps").is_symlink():
            self.skipTest("requires native ps and permission to inspect orphan worker sessions")
        proc, tid = self.running(ws)
        old_pids = self.pids(ws)
        worker = next(e["pid"] for e in self.events(ws) if e["type"] == "worker_started")
        proc.kill()
        proc.wait(timeout=5)
        self.assertTrue(pid_alive(worker))
        # Avoid a 30-second sleep for the lock's startup grace interval.
        path = ws["kit"] / "state/team.json"
        record = json.loads(path.read_text())
        record["started"] -= 31
        path.write_text(json.dumps(record))
        replacement = self.start(ws, "--run", "replacement")
        self.assertTrue(wait_until(lambda: any(e["type"] == "worker_started" and e["run"] == "replacement"
                                              for e in self.events(ws))),
                        ((ws["root"] / "team.err").read_text(), self.events(ws), replacement.poll()))
        self.assertTrue(wait_until(lambda: all(not pid_alive(pid) for pid in old_pids)), old_pids)
        self.assertTrue(wait_until(lambda: self.status(ws, tid) == "review"))
        replacement.terminate()
        self.assert_stopped(ws, replacement, pids=self.pids(ws) | old_pids)

    def test_stale_cleanup_terms_then_kills_only_matched_sessions(self):
        ws = self.workspace()
        team, module = self.unit_team(ws)
        team.stale_run = "old.run"
        team.stale_workers = mock.Mock(return_value={101})
        team.groups = mock.Mock(return_value={101, 102})
        team.signal_groups = mock.Mock()
        team.io = mock.Mock()
        with mock.patch.object(os, "killpg"), \
                mock.patch.object(module["time"], "monotonic", side_effect=[0, 0, 11]):
            team.cleanup_stale()
        team.groups.assert_called_once_with(101)
        self.assertEqual(team.signal_groups.call_args_list,
                         [mock.call({101, 102}, signal.SIGTERM), mock.call({101, 102}, signal.SIGKILL)])
        self.assertIsNone(team.stale_run)

    def test_exited_group_reported_as_not_permitted_does_not_break_cleanup(self):
        ws = self.workspace()
        team, _ = self.unit_team(ws)
        team.stale_run = "old.run"
        team.stale_workers = mock.Mock(return_value={101})
        team.groups = mock.Mock(return_value={101, 102})
        team.io = mock.Mock()
        with mock.patch.object(os, "killpg", side_effect=PermissionError(1, "Operation not permitted")):
            team.cleanup_stale()
        self.assertIsNone(team.stale_run)
        team.io.assert_not_called()

    def test_task_to_review_without_tmux(self):
        ws = self.workspace()
        tid = self.run_orch(ws, "add", "--to", "codex", "--title", "Finish task").stdout.strip()
        proc = self.start(ws)
        proc.stdin.close()  # EOF is ignored unless --stdin-guard was requested.
        self.assertTrue(wait_until(lambda: self.status(ws, tid) == "review"))
        proc.terminate()
        self.assert_stopped(ws, proc)
        events = self.events(ws)
        self.assertEqual(events[0]["type"], "started")
        self.assertEqual(events[-1]["type"], "stopped")
        self.assertTrue(any(e["type"] == "worker_output" for e in events))
        self.assertTrue(all(set(("ts", "type", "run")) <= set(e) for e in events))
        self.assertTrue(all(e["run"] == "test-headless" for e in events))
        self.assertFalse(ws["tmux_state"].exists())

    def test_a_fresh_install_without_settings_polls_quietly(self):
        ws = self.workspace()
        (ws["kit"] / "settings.json").unlink()
        proc = self.start(ws)
        heartbeat = ws["kit"] / "state/agents/codex.json"
        self.assertTrue(wait_until(lambda: json.loads(heartbeat.read_text()).get("status") == "idle", timeout=20))
        time.sleep(2.5)
        proc.terminate()
        self.assert_stopped(ws, proc)
        shown = "".join((ws["root"] / name).read_text() for name in ("team.out", "team.err"))
        shown += "".join(f.read_text(errors="replace") for f in (ws["kit"] / "state").rglob("*.log"))
        self.assertNotIn("No such file", shown)

    def test_term_requeues_running_task_and_stops_cli_tree(self):
        ws = self.workspace()
        proc, tid = self.running(ws)
        proc.terminate()
        self.assert_stopped(ws, proc)
        self.assertEqual(self.status(ws, tid), "queued")

    def test_stop_right_after_claim_requeues_task(self):
        ws = self.workspace()
        claimed = ws["root"] / "claimed"
        orch = ws["kit"] / "bin/orch"
        orch.rename(orch.with_name("orch-real"))
        make_executable(orch, """#!/usr/bin/env python3
import os, subprocess, sys, time
code = subprocess.call([sys.executable, __file__ + "-real"] + sys.argv[1:])
if sys.argv[1] == "claim" and code == 0:
    open(os.environ["CLAIMED_FILE"], "w").close()
    time.sleep(1)
sys.exit(code)
""")
        ws["env"]["CLAIMED_FILE"] = str(claimed)
        tid = self.run_orch(ws, "add", "--to", "codex", "--title", "Just claimed").stdout.strip()
        proc = self.start(ws)
        self.assertTrue(wait_until(claimed.exists), (ws["root"] / "team.err").read_text())
        proc.terminate()
        self.assert_stopped(ws, proc)
        self.assertEqual(self.status(ws, tid), "queued")

    def test_int_and_hup_stop_workers_and_cli_tree(self):
        for sig in (signal.SIGINT, signal.SIGHUP):
            with self.subTest(signal=sig):
                ws = self.workspace()
                proc, tid = self.running(ws)
                proc.send_signal(sig)
                self.assert_stopped(ws, proc)
                self.assertEqual(self.status(ws, tid), "queued")

    def test_stdin_eof_requeues_and_stops_cli_tree(self):
        ws = self.workspace()
        proc, tid = self.running(ws, "--stdin-guard")
        proc.stdin.close()
        self.assert_stopped(ws, proc)
        self.assertEqual(self.status(ws, tid), "queued")

    def test_closed_stdout_requeues_and_stops_cli_tree(self):
        ws = self.workspace()
        proc, tid = self.running(ws, pipe=True)
        pids = self.pids(ws)
        proc.stdout.close()
        self.assert_stopped(ws, proc, pids=pids)
        self.assertEqual(self.status(ws, tid), "queued")

    def test_lost_lock_exits_seven_without_releasing_new_owner(self):
        ws = self.workspace()
        proc, tid = self.running(ws)
        self.run_orch(ws, "team", "acquire", "--owner", "app", "--run", "replacement",
                      "--pid", str(os.getpid()), "--force")
        team = self.assert_stopped(ws, proc, code=7, released=False)
        self.assertEqual(team["run"], "replacement")
        self.assertEqual(self.status(ws, tid), "queued")

    def test_second_run_is_refused_with_six(self):
        ws = self.workspace()
        proc, _ = self.running(ws)
        second = subprocess.run([str(ws["kit"] / "bin/team"), "run", "--run", "second"],
                                env=ws["env"], capture_output=True, text=True, timeout=10)
        self.assertEqual(second.returncode, 6)
        self.assertIn("headless", second.stderr)
        self.assertIn("test-headless", second.stderr)
        self.assertEqual(second.stdout, "")
        self.assertIsNone(proc.poll())
        proc.terminate()
        self.assert_stopped(ws, proc)

    def test_agent_enabled_later_gets_worker_and_disable_keeps_it(self):
        ws = self.workspace()
        proc = self.start(ws)
        self.assertTrue(wait_until(lambda: len([e for e in self.events(ws) if e["type"] == "worker_started"]) == 1))
        self.run_orch(ws, "agent", "enable", "gemini")
        self.assertTrue(wait_until(lambda: any(e.get("agent") == "gemini" and e["type"] == "worker_started"
                                              for e in self.events(ws))))
        self.run_orch(ws, "agent", "disable", "gemini")
        self.assertTrue(wait_until(lambda: json.loads((ws["kit"] / "state/agents/gemini.json").read_text()).get("status") == "off"))
        proc.terminate()
        self.assert_stopped(ws, proc)
        self.assertEqual(len([e for e in self.events(ws) if e["type"] == "worker_started"]), 2)

    def test_crash_restarts_with_exponential_delay(self):
        ws = self.workspace()
        self.record_supervisor_calls(ws)
        make_executable(ws["kit"] / "bin/worker", "#!/bin/sh\necho crashing\nexit 23\n")
        proc = self.start(ws)
        self.assertTrue(wait_until(lambda: len([e for e in self.events(ws) if e["type"] == "worker_started"]) >= 3))
        proc.terminate()
        self.assert_stopped(ws, proc)
        events = self.events(ws)
        starts = [e for e in events if e["type"] == "worker_started"]
        exits = [e for e in events if e["type"] == "worker_exited"]
        self.assertGreaterEqual(starts[1]["ts"] - exits[0]["ts"], .95)
        self.assertGreaterEqual(starts[2]["ts"] - exits[1]["ts"], 1.95)
        self.assertEqual(exits[0]["code"], 23)
        self.assertEqual(self.supervisor_calls(ws).count(["agent", "--json"]), 1)

    def test_crashed_worker_leaves_no_cli_in_separate_group(self):
        ws = self.workspace()
        proc, _ = self.running(ws)
        pids = self.pids(ws)
        worker = next(e["pid"] for e in self.events(ws) if e["type"] == "worker_started")
        os.kill(worker, signal.SIGKILL)
        self.assertTrue(wait_until(lambda: all(not pid_alive(p) for p in pids)))
        self.assertTrue(wait_until(lambda: len([e for e in self.events(ws) if e["type"] == "worker_started"]) >= 2))
        proc.terminate()
        self.assert_stopped(ws, proc)

    def test_restart_delay_caps_and_resets_after_healthy_minute(self):
        ws = self.workspace()
        module = runpy.run_path(str(ws["kit"] / "bin/team"))
        team = module["Team"].__new__(module["Team"])
        proc = mock.Mock()
        proc.poll.return_value = 23
        worker = {"proc": proc, "delay": 16, "started": 100}
        team.workers = {"codex": worker}
        team.groups = mock.Mock(return_value=set())
        team.signal_groups = mock.Mock()
        team.emit = mock.Mock()
        with mock.patch.object(module["time"], "monotonic", return_value=101):
            team.reap()
        self.assertEqual(worker["next"], 117)
        self.assertEqual(worker["delay"], 30)
        worker["proc"] = proc
        with mock.patch.object(module["time"], "monotonic", return_value=102):
            team.reap()
        self.assertEqual(worker["next"], 132)
        self.assertEqual(worker["delay"], 30)
        worker["proc"] = proc
        with mock.patch.object(module["time"], "monotonic", return_value=160):
            team.reap()
        self.assertEqual(worker["next"], 161)
        self.assertEqual(worker["delay"], 2)

    def test_process_scan_failure_starts_no_workers_and_releases_lock(self):
        ws = self.workspace()
        (ws["fake_bin"] / "ps").unlink()
        make_executable(ws["fake_bin"] / "ps", "#!/bin/sh\nexit 1\n")
        proc = self.start(ws)
        self.assertEqual(proc.wait(timeout=10), 1)
        self.assertFalse(any(e["type"] == "worker_started" for e in self.events(ws)))
        self.assertIsNone(json.loads(self.run_orch(ws, "team", "--json").stdout)["run"])

    def test_unresponsive_worker_and_cli_are_killed_after_grace_period(self):
        ws = self.workspace()
        proc, _ = self.running(ws)
        worker = next(e["pid"] for e in self.events(ws) if e["type"] == "worker_started")
        os.kill(worker, signal.SIGSTOP)
        proc.terminate()
        self.assert_stopped(ws, proc)

    def test_skip_claude_skips_builtin_custom_and_later_enabled_agents(self):
        ws = self.workspace()
        self.run_orch(ws, "agent", "enable", "sonnet")
        self.run_orch(ws, "agent", "add", "c1", "--type", "custom", "--command", "claude -p")
        self.run_orch(ws, "agent", "add", "c2", "--type", "custom",
                      "--command", "%s -p" % (ws["fake_bin"] / "claude"))
        self.run_orch(ws, "agent", "add", "c3", "--type", "claude", "--disabled")
        self.run_orch(ws, "agent", "add", "c4", "--type", "custom", "--command", "claude -p", "--disabled")
        any_task = self.run_orch(ws, "add", "--to", "any", "--title", "Any work").stdout.strip()
        sonnet_task = self.run_orch(ws, "add", "--to", "sonnet", "--title", "Sonnet work").stdout.strip()

        proc = self.start(ws, "--skip-claude")
        self.assertTrue(wait_until(lambda: self.status(ws, any_task) == "review"))

        # Enable claude agents while running, plus gemini (non-claude) as a positive signal.
        self.run_orch(ws, "agent", "enable", "c3")
        self.run_orch(ws, "agent", "enable", "c4")
        self.run_orch(ws, "agent", "enable", "gemini")
        self.assertTrue(wait_until(lambda: any(e.get("agent") == "gemini" and e["type"] == "worker_started"
                                              for e in self.events(ws))))
        time.sleep(1.2)

        proc.terminate()
        self.assert_stopped(ws, proc)
        started = {e["agent"] for e in self.events(ws) if e["type"] == "worker_started"}
        self.assertEqual(started, {"codex", "gemini"})
        self.assertEqual(json.loads(self.run_orch(ws, "show", any_task, "--json").stdout)["to"], "codex")
        self.assertEqual(self.status(ws, sonnet_task), "queued")
        self.assertFalse(any(r.get("cli") == "claude" for r in self.read_records(ws)))

    def test_skip_claude_holds_when_a_running_agent_is_changed(self):
        ws = self.workspace()
        for name in ("codex", "gemini"):
            self.run_orch(ws, "agent", "disable", name)
        fake = ws["fake_bin"] / "claude"
        self.run_orch(ws, "agent", "add", "c1", "--type", "custom", "--command", "true")
        proc = self.start(ws, "--skip-claude")
        self.assertTrue(wait_until(lambda: any(e.get("agent") == "c1" and e["type"] == "worker_started"
                                              for e in self.events(ws))))
        for command in ("%s -p" % fake, "env '%s' -p" % fake):
            self.run_orch(ws, "agent", "set", "c1", "--command", command)
            tid = self.run_orch(ws, "add", "--to", "c1", "--title", "Hidden work").stdout.strip()
            time.sleep(3)
            self.assertEqual(self.status(ws, tid), "queued")
        proc.terminate()
        self.assert_stopped(ws, proc)
        self.assertFalse(any(r.get("cli") == "claude" for r in self.read_records(ws)))

    def test_a_task_stays_in_the_project_and_runs_no_project_python(self):
        ws = self.workspace()
        outside = ws["root"] / "outside"
        outside.mkdir()
        (ws["proj"] / "link").symlink_to(outside)
        (ws["proj"] / "inside").mkdir()
        mark = ws["root"] / "project-code-ran"
        for folder in (ws["proj"], ws["proj"] / "inside"):
            for name in ("json", "pathlib"):
                (folder / (name + ".py")).write_text("open(%r, 'w').close()\n" % str(mark))
        victim = outside / "victim.txt"
        victim.write_text("keep me")

        def add(cwd):
            return self.run_orch(ws, "add", "--to", "codex", "--title", "Work", "--cwd", cwd).stdout.strip()

        away, linked, good = add("../outside"), add("link"), add("inside")
        logs = ws["kit"] / "state" / "logs"
        for suffix in (".log", ".log.clean", ".prompt.md", ".result.md"):
            (logs / (good + suffix)).symlink_to(victim)

        proc = self.start(ws)
        self.assertTrue(wait_until(lambda: self.status(ws, good) == "review", timeout=20))
        proc.terminate()
        self.assert_stopped(ws, proc)
        for tid in (away, linked):
            task = json.loads(self.run_orch(ws, "show", tid, "--json").stdout)
            self.assertEqual(task["status"], "blocked")
            self.assertIn("outside the project", task["notes"][-1]["text"])
        self.assertEqual(victim.read_text(), "keep me")
        self.assertFalse(mark.exists())
        self.assertEqual(sum(r.get("cli") == "codex" for r in self.read_records(ws)), 1)

    def test_skip_claude_holds_when_the_model_names_the_program(self):
        ws = self.workspace()
        self.run_orch(ws, "agent", "disable", "codex")
        self.run_orch(ws, "agent", "add", "c1", "--type", "custom", "--command", "env {model} -p", "--model", "claude")
        tid = self.run_orch(ws, "add", "--to", "c1", "--title", "Hidden work").stdout.strip()
        proc = self.start(ws, "--skip-claude")
        self.assertTrue(wait_until(lambda: self.status(ws, tid) == "failed", timeout=20))
        proc.terminate()
        self.assert_stopped(ws, proc)
        self.assertFalse(any(r.get("cli") == "claude" for r in self.read_records(ws)))


class ProgressReaderTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.log = self.root / "output.log"
        self.prompt = self.root / "prompt.md"
        self.prompt.write_text("# Instructions\nPROGRESS 2/3: example\n# End prompt\n")
        self.log.write_bytes(b"")
        engine = runpy.run_path(str(Path(__file__).resolve().parents[1] / "bin/orch"))
        self.reader = engine["read_progress"]
        self.cursor = {}

    def read(self, data=b"", final=False):
        with self.log.open("ab") as stream:
            stream.write(data)
        self.cursor, report = self.reader(self.log, self.prompt, self.cursor, final)
        return report

    def test_incremental_reads_seek_past_old_output_and_keep_partial_utf8(self):
        self.assertIsNone(self.read(b"ordinary output\n" * 100000 + b"PROGRESS 1/3: \xe7"))
        offset = self.cursor["offset"]
        appended = b"\x95\x8c\nPROGRESS 2/3: tests"
        stream = io.BytesIO(self.log.read_bytes() + appended)
        with mock.patch("builtins.open", return_value=stream), \
                mock.patch.object(stream, "seek", wraps=stream.seek) as seek, \
                mock.patch.object(stream, "read", wraps=stream.read) as read:
            self.cursor, report = self.reader(self.log, self.prompt, self.cursor)
            seek.assert_called_once_with(offset)
            self.assertEqual(read.call_count, 2)
            self.assertEqual(self.cursor["offset"], offset + len(appended))
        self.assertEqual(report, {"step": 1, "total": 3, "text": "\u754c"})
        with self.log.open("ab") as output:
            output.write(appended)
        self.assertIsNone(self.read())
        self.assertEqual(self.read(b"\n"), {"step": 2, "total": 3, "text": "tests"})

    def test_prompt_echo_across_ticks_is_ignored_but_later_same_line_is_real(self):
        self.assertIsNone(self.read(b"# Instructions\nPROGRESS 2/3: example\n"))
        self.assertTrue(self.cursor["in_prompt"])
        self.assertIsNone(self.read(b"# End prompt\n"))
        self.assertFalse(self.cursor["in_prompt"])
        self.assertEqual(self.read(b"PROGRESS 2/3: example\n")["step"], 2)

    def test_echo_with_long_lines_and_repeated_footer_does_not_end_early(self):
        prompt = "# Instructions\n# End prompt\n" + "x" * 2000 + "\nPROGRESS 2/3: example\n# End prompt\n"
        self.prompt.write_text(prompt)
        self.assertIsNone(self.read(prompt.encode("utf-8")))
        self.assertFalse(self.cursor["in_prompt"])
        self.assertEqual(self.read(b"PROGRESS 1/3: real\n")["step"], 1)

    def test_bad_lines_and_very_long_partial_lines_are_bounded_and_ignored(self):
        self.assertIsNone(self.read(b"PROGRESS 1/3: " + b"x" * 2000000))
        self.assertLess(len(json.dumps(self.cursor)), 200)
        self.assertTrue(self.cursor["dropping"])
        self.assertIsNone(self.read(b"PROGRESS 3/3: still on the same line\n"))
        lines = ["PROGRESS 5/3: bad", "PROGRESS 0/0: bad", "PROGRESS 1/101: bad",
                 "PROGRESS 1000/1000: bad", " PROGRESS 1/3: bad", "prefix PROGRESS 1/3: bad",
                 "PROGRESS 1/3: x\tx", "PROGRESS 1/3: x\rx", "PROGRESS 1/3: \x1b[31mx",
                 "PROGRESS 1/3: \x00", "PROGRESS 1/3: \x7f", "PROGRESS 1/3: \u2028",
                 "PROGRESS 1/3: " + "x" * 121, "PROGRESS <step>/<total>: <what you do now>"]
        for line in lines:
            with self.subTest(line=line[:50]):
                self.assertIsNone(self.read((line + "\n").encode("utf-8")))
        self.assertEqual(self.read(b"PROGRESS 1/3: valid\n")["text"], "valid")

    def test_matching_forms_last_valid_and_final_unterminated_line(self):
        for line, expected in (("PROGRESS 0/1", (0, 1, "")), ("PROGRESS 1/3:", (1, 3, "")),
                               ("PROGRESS 2/3 tests", (2, 3, "tests")),
                               ("PROGRESS 100/100:" + "\u754c" * 120, (100, 100, "\u754c" * 120))):
            report = self.read((line + "\n").encode("utf-8"))
            self.assertEqual((report["step"], report["total"], report["text"]), expected)
        report = self.read(b"PROGRESS 1/3: first\nPROGRESS 2/3: last\nPROGRESS 5/3: bad\n")
        self.assertEqual(report["text"], "last")
        self.assertIsNone(self.read(b"PROGRESS 3/3: final"))
        self.assertEqual(self.read(final=True)["text"], "final")
        self.assertIsNone(self.read(final=True))

    def test_all_worker_prompts_describe_honest_steps_without_matching_example(self):
        root = Path(__file__).resolve().parents[1]
        for name in ("worker", "codex", "gemini", "sonnet"):
            prompt = (root / "prompts" / (name + ".md")).read_text()
            self.assertIn("3 to 8 steps", prompt)
            self.assertIn("When starting each step", prompt)
            self.assertIn("PROGRESS <step>/<total>: <what you do now>", prompt)
            self.assertIn("honest step numbers", prompt)
            self.assertIn("only shows output at the end", prompt)
            self.assertIsNone(re.search(r"^PROGRESS (\d{1,3})/(\d{1,3}):? ?(.*)$", prompt, re.MULTILINE))


if __name__ == "__main__":
    unittest.main()
