"""Team ownership and desktop board calls on isolated boards."""
import concurrent.futures
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch


ORCH = Path(__file__).resolve().parents[1] / "bin" / "orch"


class TeamTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.state = self.home / "state"
        self.env = {"HOME": str(self.home), "ORCH_HOME": str(self.home),
                    "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
                    "ORCH_AGENT": "architect", "ORCH_PROJECT_ROOT": str(self.home / "project")}

    def cli(self, *args, code=0, **env):
        result = subprocess.run([sys.executable, str(ORCH), *args], env=dict(self.env, **env),
                                capture_output=True, text=True, timeout=10)
        self.assertIn(result.returncode, (code,) if isinstance(code, int) else code,
                      (args, result.stdout, result.stderr))
        return result

    def data(self, *args, **env):
        return json.loads(self.cli(*args, "--json", **env).stdout)

    def acquire(self, run="first", owner="app", pid=None, force=False, **kwargs):
        return self.cli("team", "acquire", "--owner", owner, "--run", run,
                        "--pid", str(os.getpid() if pid is None else pid),
                        *(["--force"] if force else []), **kwargs)

    def events(self):
        return [json.loads(line) for line in (self.state / "events.jsonl").read_text().splitlines()]

    def test_free_same_run_and_release(self):
        empty = {"live": False, "owner": None, "run": None, "pid": None, "started": None}
        self.assertEqual(self.data("team"), empty)
        self.acquire("run-1.2_x")
        record = json.loads((self.state / "team.json").read_text())
        self.assertIsInstance(record["started"], (int, float))
        self.assertEqual(record, {"owner": "app", "run": "run-1.2_x", "pid": os.getpid(),
                                  "started": record["started"]})
        self.assertEqual(self.data("team"), dict(record, live=True))
        self.acquire("run-1.2_x", "headless", os.getppid())
        updated = dict(record, live=True, owner="headless", pid=os.getppid())
        self.cli("team", "release", "--run", "wrong")
        self.assertEqual(self.data("team"), updated)
        self.cli("team", "release", "--run", "run-1.2_x")
        self.cli("team", "release", "--run", "run-1.2_x")
        self.assertEqual(self.data("team"), empty)
        self.assertEqual([e["type"] for e in self.events()], ["team"] * 3)

    def test_live_other_run_and_force(self):
        self.acquire()
        before = self.data("team")
        refused = self.acquire("second", "tmux", code=6)
        self.assertEqual(len(refused.stderr.splitlines()), 1)
        self.assertIn("app", refused.stderr)
        self.assertIn("first", refused.stderr)
        self.assertEqual(self.data("team"), before)
        self.acquire("second", "tmux", force=True)
        self.assertEqual(self.data("team")["run"], "second")

    def test_dead_pid_grace_and_stale_takeover(self):
        child = subprocess.Popen([sys.executable, "-c", "pass"], env=self.env)
        child.wait(timeout=5)
        self.acquire(pid=child.pid)
        self.acquire("other", code=6)
        path = self.state / "team.json"
        record = json.loads(path.read_text())
        record["started"] = time.time() - 31
        path.write_text(json.dumps(record))
        self.assertEqual(self.data("team"), dict(record, live=False))
        self.acquire("other")
        self.assertEqual(self.data("team")["run"], "other")

    def test_old_live_pid_and_permission_error(self):
        self.acquire()
        path = self.state / "team.json"
        record = json.loads(path.read_text())
        record["started"] -= 60
        path.write_text(json.dumps(record))
        self.assertTrue(self.data("team")["live"])
        with patch.dict(os.environ, self.env):
            module = runpy.run_path(str(ORCH))
            with patch("os.kill", side_effect=PermissionError):
                self.assertTrue(module["team_status"]()["live"])

    def test_worker_guard(self):
        self.acquire()
        before = self.data("team", ORCH_AGENT="codex")
        self.acquire("other", force=True, code=1, ORCH_AGENT="codex")
        self.cli("team", "release", "--run", "first", code=1, ORCH_AGENT="codex")
        self.assertEqual(self.data("team"), before)

    def test_invalid_acquires(self):
        for run in ("", "x" * 65, "a/b", "a b"):
            self.acquire(run, code=1)
        for pid in (0, -1, 2**32):
            self.acquire(pid=pid, code=1)
        self.acquire(owner="other", code=2)
        self.assertFalse((self.state / "team.json").exists())

    def test_two_acquires_racing(self):
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda run: self.acquire(run, code=(0, 6)), ("first", "second")))
        self.assertCountEqual([r.returncode for r in results], [0, 6])
        winner = "first" if results[0].returncode == 0 else "second"
        self.assertEqual(self.data("team")["run"], winner)
        self.assertEqual(len(self.events()), 1)

    def test_reset_keeps_team(self):
        self.acquire()
        before = self.data("team")
        self.cli("reset", "--yes")
        self.assertEqual(self.data("team"), before)

    def test_snapshot(self):
        self.acquire()
        self.cli("agent", "add", "reviewer", "--type", "codex")
        self.cli("heartbeat", "claude", "--status", "planning")
        self.cli("heartbeat", "codex", "--status", "idle")
        ids = [self.cli("add", "--to", "codex", "--title", title).stdout.strip()
               for title in ("first", "second")]
        self.cli("cancel", ids[0])
        for i, broken in enumerate(("{", "[]", '{"id":"T-9"}')):
            (self.state / "tasks" / ("T-99%d.json" % i)).write_text(broken)
        board = self.data("snapshot")
        self.assertEqual(set(board), {"schema", "now", "project", "team", "architect",
                                      "agents", "tasks", "counts", "config", "events", "checks"})
        self.assertEqual(board["schema"], 1)
        self.assertIsInstance(board["now"], (int, float))
        self.assertEqual(board["project"], {"name": "project", "root": str((self.home / "project").resolve())})
        self.assertEqual(board["team"], self.data("team"))
        self.assertEqual(board["config"], self.data("config"))
        self.assertEqual(board["tasks"], [self.data("show", tid) for tid in ids])
        self.assertEqual(board["counts"], {"queued": 1, "running": 0, "review": 0, "blocked": 0,
                                           "done": 0, "failed": 0, "cancelled": 1})
        self.assertEqual(board["events"], self.events())
        self.assertEqual(self.data("snapshot", "--events", "2")["events"], self.events()[-2:])
        self.assertEqual(self.data("snapshot", "--events", "0")["events"], [])
        self.assertEqual(board["architect"].pop("heartbeat")["status"], "planning")
        self.assertEqual(board["architect"], dict(self.data("architect"), chats=[]))
        models = self.data("model")
        for agent in board["agents"]:
            self.assertEqual(agent.pop("models"), models[agent["id"]])
            heartbeat = agent.pop("heartbeat")
            if agent["id"] == "codex":
                self.assertEqual(heartbeat["status"], "idle")
            elif agent["id"] == "reviewer":
                self.assertIsNone(heartbeat)
        self.assertEqual(board["agents"], self.data("agent"))

    def test_snapshot_event_limits(self):
        self.cli("init")
        with (self.state / "events.jsonl").open("a") as stream:
            for i in range(1001):
                stream.write(json.dumps({"text": str(i)}) + "\n")
        self.assertEqual(len(self.data("snapshot")["events"]), 100)
        self.assertEqual(len(self.data("snapshot", "--events", "1000")["events"]), 1000)
        for limit in ("-1", "1001"):
            self.cli("snapshot", "--json", "--events", limit, code=1)

    def test_app_nudge_uses_event_only(self):
        self.acquire()
        tmux = self.home / "tmux"
        tmux.write_text('#!/bin/sh\ntouch "$ORCH_HOME/called"\nexit 1\n')
        tmux.chmod(0o755)
        result = self.cli("nudge", "claude", "check", "board", PATH=str(self.home) + ":" + self.env["PATH"])
        self.assertFalse((self.home / "called").exists())
        self.assertEqual(result.stdout, "nudged\n")
        event = self.events()[-1]
        self.assertEqual((event["type"], event["from"], event["to"], event["text"]),
                         ("nudge", "architect", "architect", "check board"))
