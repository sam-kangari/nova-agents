"""CLI contract tests. Every board and config lives in a temporary directory."""
import concurrent.futures
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


ORCH = Path(__file__).resolve().parents[1] / "bin" / "orch"


class OrchTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"),
                    "HOME": str(self.home), "ORCH_HOME": str(self.home),
                    "ORCH_AGENT": "claude", "NO_COLOR": "1"}
        self.cli("init")

    def cli(self, *args, code=0, stdin=None, env=None):
        result = subprocess.run([sys.executable, str(ORCH)] + list(args),
                                env=dict(self.env, **(env or {})), input=stdin,
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, code, (args, result.stdout, result.stderr))
        return result

    def data(self, *args, **kwargs):
        return json.loads(self.cli(*args, "--json", **kwargs).stdout)

    def add(self, *args, **kwargs):
        return self.cli("add", "--to", "codex", "--title", "Example task", *args, **kwargs).stdout.strip()

    def task(self, tid):
        return self.data("show", tid)

    def write_task(self, tid, **fields):
        path = self.home / "state" / "tasks" / (tid + ".json")
        data = json.loads(path.read_text())
        data.update(fields)
        path.write_text(json.dumps(data))

    def snapshot(self):
        return {str(p.relative_to(self.home)): p.read_bytes()
                for p in self.home.rglob("*") if p.is_file()}

    def events(self):
        return [json.loads(s) for s in (self.home / "state/events.jsonl").read_text().splitlines()]

    def test_architect_settings_and_provider_change(self):
        self.assertEqual(self.data("architect"), {"provider": "claude", "model": None, "effort": None})
        self.cli("architect", "codex", "--model", "test/model:v1", "--effort", "xhigh")
        self.assertEqual(self.data("architect"),
                         {"provider": "codex", "model": "test/model:v1", "effort": "xhigh"})
        self.cli("architect", "codex", "--effort", "none")
        self.assertEqual(self.data("architect")["model"], "test/model:v1")
        self.cli("architect", "gemini")
        self.assertEqual(self.data("architect"), {"provider": "gemini", "model": None, "effort": None})
        self.cli("architect", "claude", "--model", "opus", "--effort", "max")
        self.cli("architect", "--reset")
        self.assertNotIn("architect", json.loads((self.home / "settings.json").read_text()))
        self.assertIn("default", self.cli("architect").stdout)

    def test_config_defaults_and_environment_precedence(self):
        (self.home / "config.sh").write_text(
            'ORCH_ARCHITECT=gemini\nCODEX_MODEL_LOW=config-model\n'
            'GEMINI_EFFORT_MAP="low=high,medium=xhigh"\n'
            'echo loaded >> "$ORCH_HOME/config-loads"\necho quiet-please\n')
        self.assertEqual(self.data("architect")["provider"], "gemini")
        self.assertEqual((self.home / "config-loads").read_text().splitlines(), ["loaded"])
        grid = self.data("model", env={"CODEX_MODEL_LOW": "env-model"})
        self.assertEqual(grid["codex"]["low"], {"model": "env-model", "effort": "low", "source": "config"})
        self.assertEqual(grid["gemini"]["medium"]["effort"], "xhigh")
        self.assertEqual(grid["sonnet"]["high"]["model"], "default")
        (self.home / "config.sh").write_text("return 1\n")
        self.assertEqual(self.data("model")["codex"]["low"]["model"], "default")
        self.assertEqual(self.data("architect")["provider"], "claude")

    def test_model_cells_reset_and_null_defaults(self):
        self.cli("model", "codex", "high", "custom", "--effort", "max")
        self.cli("model", "codex", "high", "--effort", "xhigh")
        self.assertEqual(self.data("model")["codex"]["high"],
                         {"model": "custom", "effort": "xhigh", "source": "settings"})
        self.assertIn("custom", self.cli("model", "codex", "high").stdout)
        self.cli("model", "codex", "high", "--reset")
        self.assertEqual(self.data("model")["codex"]["high"]["source"], "config")
        (self.home / "settings.json").write_text(json.dumps({
            "architect": {"model": None, "effort": None},
            "lanes": {"codex": {"low": {"model": None, "effort": None}}}}))
        self.assertEqual(self.data("model")["codex"]["low"]["source"], "config")
        self.assertIsNone(self.data("architect")["model"])

    def test_claim_precedence_and_run_effort(self):
        self.cli("model", "codex", "medium", "cell", "--effort", "max")
        tid = self.add("--model", "override")
        task = self.data("claim", "codex", "--model-map", "medium=mapped", "--model", "fallback")
        self.assertEqual((task["model"], task["run_effort"]), ("override", "max"))
        self.assertEqual(task["runs"], [{"agent": "codex", "model": "override", "effort": "max",
                                          "started": task["started"], "finished": None, "outcome": None}])
        before = self.snapshot()
        self.data("claim", "codex", "--model", "other")
        self.assertEqual(before, self.snapshot())
        self.cli("requeue", tid, "--model", "")
        self.assertEqual(self.data("claim", "codex", "--model-map", "medium=mapped")["model"], "cell")
        self.cli("requeue", tid)
        self.cli("model", "codex", "medium", "--reset")
        task = self.data("claim", "codex", "--model-map", "medium=mapped", "--model", "fallback",
                         env={"CODEX_EFFORT_MAP": "medium=xhigh"})
        self.assertEqual((task["model"], task["run_effort"]), ("mapped", "xhigh"))
        self.cli("requeue", tid)
        task = self.data("claim", "codex", "--model", "fallback")
        self.assertEqual((task["model"], task["run_effort"]), ("fallback", "medium"))
        self.cli("requeue", tid)
        task = self.data("claim", "codex")
        self.assertIsNone(task["model"])
        self.assertEqual(task["attempts"], 5)

    def test_run_history_requeue_reject_and_review(self):
        tid = self.add()
        self.cli("claim", "codex", "--model", "first")
        self.cli("requeue", tid, "--to", "gemini", "--effort", "high", "--model", "second")
        task = self.task(tid)
        self.assertEqual(task["runs"][0]["outcome"], "requeued")
        self.assertIsNotNone(task["runs"][0]["finished"])
        self.assertIsNone(task["started"])
        self.assertIsNone(task["finished"])
        self.cli("claim", "gemini")
        self.cli("submit", tid, "--result", "Summary: ready")
        self.cli("reject", tid, "--note", "fix", "--model", "third", "--to", "codex")
        self.cli("claim", "codex")
        self.cli("submit", tid)
        self.cli("approve", tid)
        task = self.task(tid)
        self.assertEqual([r["model"] for r in task["runs"]], ["first", "second", "third"])
        self.assertEqual([r["outcome"] for r in task["runs"]], ["requeued", "review", "review"])
        self.assertEqual(task["status"], "done")
        self.assertEqual(self.data("stats")["lanes"]["codex"]["rework"], 1)

    def test_worker_finish_requires_running_without_changes(self):
        tid = self.add()
        for status in ("queued", "cancelled", "review", "done", "failed", "blocked"):
            self.write_task(tid, status=status)
            before = self.snapshot()
            for command, args in (("submit", ("--result", "late")),
                                  ("fail", ("--result", "late")),
                                  ("block", ("--reason", "late"))):
                result = self.cli(command, tid, *args, code=5)
                self.assertIn("not running", result.stderr)
                self.assertEqual(before, self.snapshot())
        self.cli("done", tid)
        self.cli("approve", tid)

    def test_each_running_finish_closes_run(self):
        for command, args, outcome in (("cancel", (), "cancelled"),
                                       ("fail", (), "failed"),
                                       ("block", ("--reason", "dependency"), "blocked"),
                                       ("done", (), "done"), ("approve", (), "done"),
                                       ("reject", ("--note", "retry"), "requeued")):
            tid = self.add()
            self.cli("claim", "codex")
            self.cli(command, tid, *args)
            task = self.task(tid)
            self.assertEqual(task["runs"][-1]["outcome"], outcome)
            self.assertIsNotNone(task["runs"][-1]["finished"])

    def test_edit_all_fields_and_clear(self):
        dep = self.add()
        tid = self.add("--model", "initial")
        self.cli("edit", tid, "--title", "-dash-title", "--body", "--literal-body",
                 "--to", "claude", "--priority", "1", "--effort", "high", "--model", "new",
                 "--deps", dep, "--files", "a.py,b.py", "--cwd", "src", "--accept", "run tests")
        task = self.task(tid)
        self.assertEqual(task["title"], "-dash-title")
        self.assertEqual(task["body"], "--literal-body")
        self.assertEqual(task["to"], "architect")
        self.assertEqual(task["files"], ["a.py", "b.py"])
        self.assertEqual(task["model_override"], "new")
        self.assertIsNone(task["model"])
        self.cli("edit", tid, "--deps", "", "--files", "", "--cwd", "", "--accept", "", "--model", "")
        task = self.task(tid)
        self.assertEqual(task["deps"], [])
        self.assertEqual(task["files"], [])
        self.assertEqual(task["cwd"], "")
        self.assertEqual(task["accept"], "")
        self.assertIsNone(task["model_override"])
        self.assertEqual(task["title"], "-dash-title")
        self.assertEqual(self.events()[-1]["type"], "edit")
        self.cli("edit", tid, "--body", "-", stdin="from stdin\n")
        self.assertEqual(self.task(tid)["body"], "from stdin\n")
        path = self.home / "body.txt"
        path.write_text("from file")
        self.cli("edit", tid, "--body-file", str(path))
        self.assertEqual(self.task(tid)["body"], "from file")
        self.cli("edit", tid, "--body=--help", "--title", "")
        self.assertEqual(self.task(tid)["body"], "--help")
        self.assertEqual(self.task(tid)["title"], "")

    def test_edit_running_and_dependency_validation_are_atomic(self):
        first = self.add()
        second = self.add("--deps", first)
        third = self.add("--deps", second)
        before = self.snapshot()
        for deps in (first, third, "T-9999", "../../escape"):
            self.cli("edit", first, "--title", "should not persist", "--deps", deps, code=1)
            self.assertEqual(before, self.snapshot())
        self.cli("add", "--to", "codex", "--title", "bad", "--deps", "T-9999", code=1)
        self.assertEqual(before, self.snapshot())
        self.cli("claim", "codex")
        before = self.snapshot()
        self.assertIn("cancel first", self.cli("edit", first, "--body", "changed", code=1).stderr)
        self.assertEqual(before, self.snapshot())
        self.cli("cancel", first)
        self.cli("edit", first, "--title", "cancelled but editable")

    def test_rm_restore_logs_dependencies_and_no_id_reuse(self):
        tid = self.add()
        dependent = self.add("--deps", tid)
        completed = self.add("--deps", tid)
        self.cli("done", completed)
        logs = self.home / "state/logs"
        for suffix in (".log", ".prompt.md", ".result.md"):
            (logs / (tid + suffix)).write_text(suffix)
        (logs / (tid + "0.log")).write_text("other task")
        before = self.snapshot()
        self.cli("rm", tid, code=1)
        self.assertEqual(before, self.snapshot())
        self.cli("rm", tid, "--force")
        self.assertEqual(self.task(dependent)["deps"], [])
        self.assertEqual(self.task(completed)["deps"], [tid])
        self.assertEqual([t["id"] for t in self.data("trash")], [tid])
        self.assertTrue((logs / (tid + "0.log")).exists())
        self.assertFalse((logs / (tid + ".log")).exists())
        self.assertIn(tid, self.cli("trash").stdout)
        self.cli("restore", tid)
        self.assertEqual(self.task(tid)["status"], "queued")
        for suffix in (".log", ".prompt.md", ".result.md"):
            self.assertEqual((logs / (tid + suffix)).read_text(), suffix)
        self.assertEqual(self.data("trash"), [])
        self.cli("claim", "codex")
        before = self.snapshot()
        self.cli("rm", tid, "--force", code=1)
        self.assertEqual(before, self.snapshot())
        self.cli("cancel", tid)
        self.cli("rm", tid)
        (self.home / "state/.counter").unlink()
        new_id = self.add()
        self.assertGreater(int(new_id[2:]), int(completed[2:]))
        self.cli("restore", tid)
        self.assertEqual(self.task(tid)["status"], "cancelled")

    def test_aliases_tasks_events_and_inboxes(self):
        tid = self.add("--to", "claude", "--from", "claude")
        self.assertEqual((self.task(tid)["to"], self.task(tid)["from"]), ("architect", "architect"))
        self.write_task(tid, to="claude", **{"from": "claude", "notes": [{"from": "claude", "ts": 1, "text": "old"}]})
        self.assertEqual(self.data("list", "--all", "--to", "claude")[0]["to"], "architect")
        self.assertEqual(self.data("claim", "claude")["to"], "architect")
        self.cli("note", tid, "hello", "--from", "claude")
        self.cli("msg", "--to", "claude", "--from", "codex", "new")
        old = {"ts": 1, "from": "claude", "to": "claude", "text": "legacy", "task": None}
        (self.home / "state/inbox/claude.jsonl").write_text(json.dumps(old) + "\n")
        peek = self.cli("inbox", "claude", "--peek").stdout
        self.assertIn("architect -> architect: legacy", peek)
        self.assertIn("codex -> architect: new", peek)
        self.assertEqual(self.cli("inbox", "architect").stdout, peek)
        self.assertEqual(self.cli("inbox", "claude").stdout, "")
        self.cli("msg", "--to", "all", "--from", "codex", "broadcast")
        self.assertIn("broadcast", self.cli("inbox", "architect").stdout)
        self.assertEqual(self.cli("inbox", "codex").stdout, "")
        self.assertNotIn('"claude"', json.dumps(self.events()))
        self.assertNotIn('"claude"', (self.home / "state/tasks" / (tid + ".json")).read_text())
        with (self.home / "state/events.jsonl").open("a") as fh:
            fh.write(json.dumps(dict(old, type="msg")) + "\n")
        self.assertIn("architect -> architect", self.cli("log").stdout)

    def test_legacy_heartbeat_is_merged_without_losing_fields(self):
        path = self.home / "state/agents/claude.json"
        old = {"name": "claude", "status": "planning", "heartbeat": 100,
               "pid": 123, "model": "legacy", "custom": "keep", "session": "old"}
        path.write_text(json.dumps(old))
        self.cli("init")
        canonical = self.home / "state/agents/architect.json"
        self.assertEqual(json.loads(canonical.read_text())["custom"], "keep")
        self.cli("hb", "claude", "--provider", "codex", "--effort", "xhigh",
                 "--model", "active", "--note", "working", "--announce",
                 env={"CLAUDE_CODE_SESSION_ID": "session-123"})
        task = json.loads(canonical.read_text())
        self.assertEqual(task["name"], "architect")
        self.assertEqual(task["pid"], 123)
        self.assertEqual(task["custom"], "keep")
        self.assertEqual(task["provider"], "codex")
        self.assertEqual(task["session"], "session-123")
        self.assertEqual(json.loads(path.read_text()), old)
        output = self.cli("status", "--plain").stdout
        self.assertIn("NOVA AGENTS", output)
        self.assertIn("architect", output)
        self.assertIn("codex / active", output)
        self.cli("hb", "architect", "--status", "idle")
        self.assertIsNone(json.loads(canonical.read_text())["session"])

    def test_legacy_run_migration(self):
        tid = self.add()
        self.write_task(tid, status="running", started=10, finished=None,
                        runs=[], model="old", run_effort="low")
        self.cli("requeue", tid)
        run = self.task(tid)["runs"][0]
        self.assertEqual((run["started"], run["model"], run["outcome"]), (10, "old", "requeued"))
        self.cli("claim", "codex", "--model", "new")
        self.assertEqual(len(self.task(tid)["runs"]), 2)

    def test_stats_exact_durations_and_hour_buckets(self):
        with patch.dict(os.environ, self.env, clear=True):
            module = runpy.run_path(str(ORCH))
        timestamp = 100 * 3600 + 1800
        tasks = [
            {"to": "codex", "status": "done", "started": timestamp - 40,
             "finished": timestamp - 10},
            {"to": "gemini", "status": "review", "runs": [
                {"agent": "codex", "started": timestamp - 100, "finished": timestamp - 80},
                {"agent": "gemini", "started": timestamp - 50, "finished": timestamp - 10}]},
            {"to": "sonnet", "status": "running", "started": timestamp - 15},
            {"to": "codex", "status": "queued"},
            {"to": "codex", "status": "failed"},
            {"to": "gemini", "status": "done", "finished": 77 * 3600},
            {"to": "gemini", "status": "done", "finished": 76 * 3600 + 3599},
        ]
        result = module["stats_data"](tasks, [{"type": "reject", "to": "codex"}], timestamp)
        self.assertEqual(result["lanes"]["codex"], {
            "done": 1, "failed": 1, "review": 0, "queued": 1, "rework": 1,
            "avg_seconds": 25, "busy_seconds": 50})
        self.assertEqual(result["lanes"]["gemini"]["avg_seconds"], 40)
        self.assertEqual(result["lanes"]["sonnet"]["busy_seconds"], 15)
        self.assertIsNone(result["lanes"]["sonnet"]["avg_seconds"])
        self.assertEqual(result["total"]["avg_seconds"], 30)
        self.assertEqual(result["total"]["busy_seconds"], 105)
        self.assertEqual(result["per_hour"], [1] + [0] * 22 + [1])
        self.assertEqual(len(self.data("stats")["per_hour"]), 24)
        self.assertIn("AVG (s)", self.cli("stats").stdout)

    def test_invalid_inputs_never_change_state(self):
        tid = self.add()
        before = self.snapshot()
        cases = [
            ("edit", tid, "--model", "bad;command"),
            ("edit", tid, "--model", "m" * 81),
            ("architect", "codex", "--model", "bad name"),
            ("architect", "--reset", "--model", "valid"),
            ("architect", "--model", "valid"),
            ("model", "codex", "high", "--reset", "--effort", "high"),
            ("model", "--effort", "high"),
            ("claim", "codex", "--model-map", "high=bad;name"),
            ("hb", "../../escape"),
            ("msg", "--to", "../../escape", "hello"),
        ]
        for args in cases:
            self.cli(*args, code=1)
            self.assertEqual(before, self.snapshot(), args)
        for command in ("show", "edit", "rm", "restore", "tail", "cancel", "wait"):
            self.cli(command, "../../escape", code=1)
            self.assertEqual(before, self.snapshot())
        for args in (("edit", tid, "--priority", "4"), ("architect", "codex", "--effort", "ultra"),
                     ("edit", tid, "--body", "text", "--body-file", "missing")):
            self.cli(*args, code=2)
            self.assertEqual(before, self.snapshot())
        self.cli("edit", tid, "--body-file", "missing", code=1)
        self.assertEqual(before, self.snapshot())

    def test_parallel_add_claim_and_settings_updates(self):
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            ids = list(pool.map(lambda _: self.add(), range(8)))
            claims = list(pool.map(lambda _: self.data("claim", "codex"), range(6)))
            jobs = [("codex", "low"), ("codex", "high"), ("gemini", "medium"), ("sonnet", "low")]
            list(pool.map(lambda pair: self.cli("model", *pair, "custom"), jobs))
        self.assertEqual(len(set(ids)), 8)
        self.assertEqual(len({t["id"] for t in claims}), 1)
        task = self.task(claims[0]["id"])
        self.assertEqual((task["attempts"], len(task["runs"])), (1, 1))
        grid = self.data("model")
        for lane, effort in jobs:
            self.assertEqual(grid[lane][effort]["model"], "custom")

    def test_priority_dependencies_any_and_force(self):
        first = self.add("--priority", "3")
        blocked = self.add("--priority", "1", "--deps", first)
        ready = self.add("--to", "any", "--priority", "2")
        self.assertEqual(self.cli("claim", "gemini").stdout.strip(), ready)
        self.assertEqual(self.cli("claim", "codex").stdout.strip(), first)
        self.cli("claim", "codex", "--force", code=3)
        self.cli("done", first)
        self.assertEqual(self.cli("claim", "codex").stdout.strip(), blocked)

    def test_help_lists_descriptions_and_basic_commands(self):
        output = self.cli("--help").stdout
        for command in ("architect", "model", "edit", "rm", "restore", "trash", "stats", "heartbeat"):
            self.assertIn(command, output)
            self.assertIn("usage:", self.cli(command, "--help").stdout)
        tid = self.add("--body", "-", stdin="task details")
        self.assertIn("task details", self.cli("show", tid).stdout)
        self.cli("wait", tid, "--timeout", "1", "--interval", "1", code=4)
        self.cli("done", tid)
        self.assertIn("all settled", self.cli("wait", tid).stdout)
        (self.home / "state/logs" / (tid + ".log")).write_text("first\nlast\n")
        self.assertEqual(self.cli("tail", tid, "-n", "1").stdout, "last\n")
        self.assertIn(tid, self.cli("ls", "--all").stdout)
        self.cli("reset", code=1)
        self.cli("reset", "--yes")
        self.assertEqual(self.data("list", "--all"), [])
        self.assertGreater(int(self.add()[2:]), int(tid[2:]))

    def test_model_name_cannot_look_like_a_flag(self):
        self.cli("model", "codex", "high", "--", "-x", code=1)
        self.cli("add", "--to", "codex", "--title", "t", "--model=-x", code=1)

    def test_heartbeat_provider_change_drops_old_model(self):
        self.cli("hb", "architect", "--provider", "claude", "--model", "opus", "--effort", "high")
        self.cli("hb", "architect", "--provider", "codex")
        record = json.loads((self.home / "state/agents/architect.json").read_text())
        self.assertEqual((record["provider"], record["model"], record["effort"]), ("codex", None, None))


if __name__ == "__main__":
    unittest.main()
