"""CLI contract tests. Every board and config lives in a temporary directory."""
import concurrent.futures
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import runpy
import signal
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import redirect_stdout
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

    def test_continue_from_every_status_and_retry_options(self):
        for status in ("queued", "running", "review", "done", "failed", "blocked", "cancelled"):
            with self.subTest(status=status):
                tid = self.add("--body", "Original brief", "--files", "src/example.py")
                self.write_task(tid, status=status, started=10, finished=20, order=123,
                                result="Earlier result", attempts=1)
                before = self.snapshot()
                result = self.cli("continue", tid, "--note", "Add coverage", "--to", "gemini",
                                  "--effort", "high", "--model", "new-model", "--from", "user",
                                  "--if-status", status, code=1 if status in ("queued", "running") else 0)
                if status in ("queued", "running"):
                    self.assertIn("left unchanged", result.stderr)
                    self.assertEqual(self.snapshot(), before)
                    continue
                self.assertEqual(result.stdout, tid + " -> queued (continued)\n")
                task = self.task(tid)
                self.assertEqual((task["status"], task["to"], task["effort"], task["model_override"]),
                                 ("queued", "gemini", "high", "new-model"))
                self.assertIsNone(task["started"])
                self.assertIsNone(task["finished"])
                self.assertNotIn("order", task)
                self.assertEqual(task["result"], "Earlier result")
                self.assertEqual(task["body"], "Original brief")
                self.assertEqual(task["files"], ["src/example.py"])
                self.assertEqual(task["attempts"], 1)
                self.assertEqual(task["runs"][0]["result"], "Earlier result")
                note = task["notes"][-1]
                self.assertEqual(set(note), {"from", "ts", "text"})
                self.assertEqual((note["from"], note["text"]), ("user", "FOLLOW UP: Add coverage"))
                event = self.events()[-1]
                self.assertEqual((event["type"], event["from"], event["to"], event["task"], event["text"]),
                                 ("continue", "user", "gemini", tid, "Add coverage"))

    def test_continue_validation_is_atomic_and_model_can_be_cleared(self):
        tid = self.add("--model", "original")
        self.cli("done", tid)
        for args, code in ((("--note", ""), 1), (("--note", " \n\t"), 1),
                           ((), 2), (("--note", "next", "--if-status", "review"), 1),
                           (("--note", "next", "--model", "bad model"), 1),
                           (("--note", "next", "--effort", "xhigh"), 2)):
            before = self.snapshot()
            self.cli("continue", tid, *args, code=code)
            self.assertEqual(self.snapshot(), before)
        self.cli("continue", tid, "--note", "next", "--model", "")
        self.assertIsNone(self.task(tid)["model_override"])
        self.assertEqual(self.task(tid)["to"], "codex")
        self.assertEqual(self.task(tid)["effort"], "medium")

    def test_run_results_survive_continue_reject_approval_and_failure(self):
        tid = self.add()
        self.cli("claim", "codex")
        self.cli("submit", tid, "--result", "First result")
        first = self.task(tid)["runs"][0]
        self.cli("approve", tid, "--note", "Looks good")
        self.cli("continue", tid, "--note", "Next step")
        self.cli("claim", "codex")
        self.assertEqual(self.task(tid)["runs"][0], first)
        self.assertNotIn("result", self.task(tid)["runs"][1])
        result_file = self.home / "failure.md"
        result_file.write_text("Second result")
        self.cli("fail", tid, "--result-file", str(result_file))
        self.cli("reject", tid, "--note", "Fix it")
        self.cli("claim", "codex")
        self.cli("submit", tid)
        task = self.task(tid)
        self.assertEqual([r["result"] for r in task["runs"]], ["First result", "Second result", ""])
        self.assertEqual(task["result"], "Second result")
        self.assertEqual([n["text"] for n in task["notes"]],
                         ["APPROVED: Looks good", "FOLLOW UP: Next step", "CHANGES REQUESTED: Fix it"])
        self.cli("continue", tid, "--note", "Try again")
        self.cli("claim", "codex")
        self.cli("block", tid, "--reason", "Missing input")
        self.cli("continue", tid, "--note", "Input supplied")
        self.assertEqual(self.task(tid)["runs"][-1]["result"], "")
        self.assertEqual(self.task(tid)["notes"][-2]["text"], "BLOCKED: Missing input")

    def test_run_result_limit_is_utf8_bytes_and_keeps_task_result(self):
        for command, result in (("submit", "a" * 16384), ("fail", "b" * 16385),
                                ("submit", "\u754c" * 6000)):
            with self.subTest(command=command, length=len(result)):
                tid = self.add()
                self.cli("claim", "codex")
                self.cli(command, tid, "--result", result)
                task = self.task(tid)
                saved = task["runs"][-1]["result"]
                self.assertLessEqual(len(saved.encode("utf-8")), 16384)
                self.assertEqual(task["result"], result)
                if len(result.encode("utf-8")) > 16384:
                    self.assertTrue(saved.endswith("\n(cut)"))
                    self.assertTrue(result.startswith(saved[:-6]))
                    self.assertNotIn("\ufffd", saved)
                else:
                    self.assertEqual(saved, result)

    def test_legacy_results_migrate_before_a_new_run(self):
        for existing_runs in ([], [{"agent": "codex", "started": 10, "finished": 20, "outcome": "review"}]):
            tid = self.add()
            self.write_task(tid, status="review", started=10, finished=20,
                            result="Saved by an older engine", runs=existing_runs)
            self.cli("continue", tid, "--note", "Keep going")
            self.cli("claim", "codex")
            self.cli("submit", tid, "--result", "New result")
            self.assertEqual([r["result"] for r in self.task(tid)["runs"]],
                             ["Saved by an older engine", "New result"])

    def test_progress_bounds_idempotence_no_events_and_display(self):
        tid = self.add()
        self.cli("claim", "codex")
        self.assertNotIn("progress", self.task(tid)["runs"][-1])
        self.assertNotIn("Progress:", self.cli("show", tid).stdout)
        status = self.cli("status", "--plain").stdout
        self.assertIn("waiting for a report", status)
        self.assertIn("elapsed", status)
        events = self.events()
        for step, total, text in ((0, 1, ""), (2, 5, "Writing tests"), (100, 100, "x" * 120)):
            self.cli("progress", tid, "--step", str(step), "--total", str(total), "--text", text,
                     "--from", "codex")
            task = self.task(tid)
            progress = task["runs"][-1]["progress"]
            self.assertEqual(set(progress), {"step", "total", "text", "ts"})
            self.assertEqual((progress["step"], progress["total"], progress["text"]), (step, total, text))
            self.assertIsInstance(progress["ts"], float)
            self.assertEqual(self.events(), events)
            before = self.snapshot()
            self.cli("progress", tid, "--step", str(step), "--total", str(total), "--text", text)
            self.assertEqual(self.snapshot(), before)
            self.assertIn("Progress: %d/%d" % (step, total), self.cli("show", tid).stdout)
            self.assertIn("Progress: %d/%d" % (step, total), self.cli("status", "--plain").stdout)
        self.cli("submit", tid, "--result", "Ready")
        self.assertEqual(self.task(tid)["runs"][-1]["progress"], progress)
        self.cli("continue", tid, "--note", "Next")
        self.cli("claim", "codex")
        task = self.task(tid)
        self.assertEqual(task["runs"][0]["progress"], progress)
        self.assertNotIn("progress", task["runs"][1])
        self.assertNotIn("Progress:", self.cli("show", tid).stdout)

    def test_progress_invalid_values_and_closed_statuses_change_nothing(self):
        tid = self.add()
        self.cli("claim", "codex")
        for step, total, text in ((5, 3, ""), (-1, 3, ""), (0, 0, ""), (1, 101, ""),
                                  (1, -1, ""), (1, 3, "x" * 121), (1, 3, "line\nbreak"),
                                  (1, 3, "carriage\rreturn"), (1, 3, "tab\t"), (1, 3, "\x1b[31m"),
                                  (1, 3, "\x7f"), (1, 3, "\u0085"), (1, 3, "\u2028"),
                                  (1, 3, "\u202e")):
            before = self.snapshot()
            self.cli("progress", tid, "--step", str(step), "--total", str(total), "--text", text, code=1)
            self.assertEqual(self.snapshot(), before)
        for args in (("--step", "1.5", "--total", "3"), ("--step", "1"), ("--total", "3")):
            before = self.snapshot()
            self.cli("progress", tid, *args, code=2)
            self.assertEqual(self.snapshot(), before)
        for status in ("queued", "review", "done", "failed", "blocked", "cancelled"):
            self.write_task(tid, status=status)
            before = self.snapshot()
            self.cli("progress", tid, "--step", "1", "--total", "3", code=5)
            self.assertEqual(self.snapshot(), before)

    def test_progress_legacy_open_run_and_no_open_run(self):
        tid = self.add()
        self.write_task(tid, status="running", started=10, runs=[])
        self.cli("progress", tid, "--step", "1", "--total", "3")
        task = self.task(tid)
        self.assertEqual(task["runs"][0]["started"], 10)
        self.assertEqual(task["runs"][0]["progress"]["step"], 1)
        self.write_task(tid, runs=[], started=None)
        before = self.snapshot()
        self.cli("progress", tid, "--step", "1", "--total", "3", code=1)
        self.assertEqual(self.snapshot(), before)

    def test_approval_and_blocker_are_not_the_next_instruction(self):
        module = runpy.run_path(str(ORCH))
        task = self.task(self.add("--body", "Original brief"))
        task.update(runs=[{"agent": "codex", "started": 1, "finished": 2, "outcome": "review", "result": "ok"}],
                    notes=[{"from": "user", "ts": 3, "text": "APPROVED: good"},
                           {"from": "codex", "ts": 4, "text": "BLOCKED: no key"}])
        ending = module["continuation"](task).split("## What to do now")[1]
        self.assertIn("Continue the original brief", ending)
        task["notes"].insert(0, {"from": "user", "ts": 1, "text": "FOLLOW UP: Add a test"})
        ending = module["continuation"](task).split("## What to do now")[1]
        self.assertIn("FOLLOW UP: Add a test", ending)

    def test_continuation_conversation_order_and_oldest_results_cut_first(self):
        module = runpy.run_path(str(ORCH))
        tid = self.add("--body", "Original brief")
        task = self.task(tid)
        self.assertEqual(module["continuation"](task), "")
        task.update(status="running", runs=[
            {"agent": "codex", "started": 1, "finished": 2, "outcome": "review", "result": "a" * 16384},
            {"agent": "gemini", "started": 4, "finished": 5, "outcome": "failed", "result": "b" * 16384},
            {"agent": "codex", "started": 7, "finished": 8, "outcome": "review", "result": "c" * 16384},
            {"agent": "codex", "started": 10, "finished": None, "outcome": None}], notes=[
            {"from": "user", "ts": 9, "text": "FOLLOW UP: Newest request"},
            {"from": "architect", "ts": 3, "text": "CHANGES REQUESTED: Fix first"},
            {"from": "user", "ts": 6, "text": "FOLLOW UP: Fix second"}])
        output = io.StringIO()
        with redirect_stdout(output):
            module["print_prompt_task"](task)
        prompt = output.getvalue()
        ordered = ["# THIS TASK CONTINUES", "Run 1", "CHANGES REQUESTED: Fix first", "Run 2",
                   "FOLLOW UP: Fix second", "Run 3", "FOLLOW UP: Newest request", "## What to do now",
                   "# YOUR TASK", "Original brief"]
        self.assertEqual([prompt.index(s) for s in ordered], sorted(prompt.index(s) for s in ordered))
        self.assertIn("Do not start over", prompt)
        self.assertIn("not a resumed CLI session", prompt)
        self.assertIn("## What to do now\n\nFOLLOW UP: Newest request", prompt)
        self.assertNotIn("Run 4", prompt)
        self.assertNotIn("a" * 100, prompt)
        self.assertIn("c" * 16384, prompt)
        self.assertEqual(prompt.count("(cut)"), 2)
        self.assertEqual(task["runs"][0]["result"], "a" * 16384)

    def test_continuation_keeps_result_when_old_run_details_are_missing(self):
        tid = self.add()
        self.cli("done", tid, "--result", "Earlier work without timing")
        self.cli("continue", tid, "--note", "Build on it")
        self.cli("claim", "codex")
        module = runpy.run_path(str(ORCH))
        history = module["continuation"](self.task(tid))
        self.assertIn("Earlier work without timing", history)
        self.assertLess(history.index("Earlier work without timing"), history.index("FOLLOW UP: Build on it"))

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
        self.assertIn("AGENT TIME", self.cli("stats").stdout)

    def test_show_and_stats_time_and_reset_archive(self):
        tid = self.add()
        runs = [{"started": 0, "finished": 720}, {"started": 800, "finished": 830}, {"started": 900}]
        self.write_task(tid, status="review", runs=runs)
        self.assertIn("Time  : 12m 30s in 2 runs", self.cli("show", tid).stdout)
        self.assertEqual(self.task(tid), json.loads((self.home / "state/tasks" / (tid + ".json")).read_text()))
        self.assertIn("12m 30s", self.cli("stats").stdout)
        self.assertEqual(self.data("stats")["total"]["busy_seconds"], 750)
        self.cli("reset", "--yes")
        self.assertEqual(self.data("stats")["total"]["busy_seconds"], 0)
        saved = next((self.home / "archive").glob("*/tasks/" + tid + ".json"))
        self.assertEqual(json.loads(saved.read_text())["runs"], runs)

    def test_reset_refuses_running_task_before_archiving(self):
        tid = self.add()
        self.cli("claim", "codex")
        before = self.snapshot()
        error = self.cli("reset", "--yes", code=1).stderr
        self.assertIn("running", error)
        self.assertIn(tid, error)
        self.assertEqual(self.snapshot(), before)
        self.assertFalse((self.home / "archive").exists())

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
        for command in ("architect", "model", "edit", "move", "rm", "restore", "trash", "stats", "heartbeat"):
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


    def fake_binary(self, name="fake-agent"):
        directory = self.home / "fake-bin"
        directory.mkdir(exist_ok=True)
        binary = directory / name
        binary.write_text("#!/bin/sh\necho ran >> \"$ORCH_HOME/executed\"\nexit 99\n")
        binary.chmod(0o755)
        return {"PATH": str(directory) + os.pathsep + self.env["PATH"]}

    def test_agent_list_show_and_legacy_settings(self):
        legacy = {"architect": {"provider": "codex"},
                  "lanes": {"codex": {"high": {"model": "saved", "effort": "max"}}}}
        (self.home / "settings.json").write_text(json.dumps(legacy))
        before = self.snapshot()
        agents = self.data("agent")
        self.assertEqual([a["id"] for a in agents], ["codex", "gemini", "sonnet"])
        self.assertEqual([a["type"] for a in agents], ["codex", "gemini", "claude"])
        for agent in agents:
            self.assertEqual(set(agent), {"id", "type", "role", "enabled", "builtin", "command", "bin"})
            self.assertTrue(agent["enabled"])
            self.assertTrue(agent["builtin"])
            self.assertEqual(agent["role"], "builder")
            self.assertEqual(agent, self.data("agent", "show", agent["id"]))
        self.assertIn("sonnet", self.cli("agent").stdout)
        self.assertIn("codex exec", self.cli("agent", "show", "codex").stdout)
        self.assertEqual(self.data("model")["codex"]["high"]["model"], "saved")
        self.assertEqual(self.data("config")["worker.poll"], {"value": 4, "source": "config"})
        self.assertEqual(before, self.snapshot())
        self.cli("agent", "disable", "sonnet")
        saved = json.loads((self.home / "settings.json").read_text())
        for key in legacy:
            self.assertEqual(saved[key], legacy[key])

    def test_agent_add_types_templates_and_model_inheritance(self):
        (self.home / "config.sh").write_text(
            'CODEX_CMD="fake-code --model {model}"\nGEMINI_CMD="fake-gem -m {model}"\n'
            'SONNET_CMD="fake-chat {effort}"\nOLLAMA_CMD="fake-local {model}"\n'
            'LMSTUDIO_CMD="fake-studio {model}"\nCODEX_MODEL_LOW=code-low\n'
            'SONNET_MODEL_HIGH=chat-high\nGEMINI_MODEL_MEDIUM=gem-mid\n'
            'GEMINI_EFFORT_MAP="medium=high"\n')
        for name, kind in (("code", "codex"), ("chat", "claude"), ("gem", "gemini")):
            self.cli("agent", "add", name, "--type", kind)
        grid = self.data("model")
        self.assertEqual(grid["code"]["low"]["model"], "code-low")
        self.assertEqual(grid["chat"]["high"]["model"], "chat-high")
        self.assertEqual(grid["gem"]["medium"], {"model": "gem-mid", "effort": "high", "source": "config"})
        self.assertEqual(self.data("agent", "show", "chat")["command"], "fake-chat {effort}")
        self.cli("agent", "add", "local", "--type", "ollama", "--model", "test/model:v1",
                 "--effort", "none", "--role", "reviewer", "--disabled")
        self.cli("agent", "add", "studio", "--type", "lmstudio", "--model", "test-model")
        agent = self.data("agent", "show", "local")
        self.assertEqual((agent["role"], agent["enabled"], agent["builtin"]), ("reviewer", False, False))
        self.assertEqual(agent["command"], "fake-local {model}")
        self.assertEqual(self.data("agent", "show", "studio")["command"], "fake-studio {model}")
        for cell in self.data("model")["local"].values():
            self.assertEqual(cell, {"model": "test/model:v1", "effort": "none", "source": "settings"})
        self.assertEqual([a["id"] for a in self.data("agent")],
                         ["codex", "gemini", "sonnet", "code", "chat", "gem", "local", "studio"])
        before = self.snapshot()
        self.cli("agent", "add", "ninth", "--type", "codex", code=1)
        self.assertEqual(before, self.snapshot())
        self.assertEqual(self.data("agent", "show", "local", env={"OLLAMA_CMD": "env-local {model}"})["bin"], "env-local")

    def test_agent_custom_command_is_data_and_model_is_optional(self):
        command = "fake-agent --file {prompt_file} ; touch should-not-exist $(echo bad)"
        self.cli("agent", "add", "custom_1", "--type", "custom", "--command", command)
        self.assertEqual(self.data("agent", "show", "custom_1")["command"], command)
        self.assertIsNone(self.data("model")["custom_1"]["low"]["model"])
        self.cli("agent", "test", "custom_1", env=self.fake_binary())
        self.assertFalse((self.home / "executed").exists())
        self.cli("agent", "set", "custom_1", "--command", "fake-agent -m {model}", code=1)
        for effort in ("low", "medium", "high"):
            self.cli("model", "custom_1", effort, "test-model")
        self.cli("agent", "set", "custom_1", "--command", "fake-agent {model} {effort}", "--role", "reviewer")
        self.assertEqual(self.data("agent", "show", "custom_1")["role"], "reviewer")
        self.cli("agent", "set", "custom_1", "--type", "ollama")
        self.assertIn("--local-provider ollama", self.data("agent", "show", "custom_1")["command"])
        self.cli("agent", "set", "custom_1", "--type", "lmstudio")
        self.assertIn("--local-provider lmstudio", self.data("agent", "show", "custom_1")["command"])
        self.cli("agent", "set", "custom_1", "--type", "custom")
        self.assertEqual(self.data("agent", "show", "custom_1")["command"], "fake-agent {model} {effort}")

    def test_agent_validation_and_builtin_refusals_are_atomic(self):
        self.cli("agent", "add", "valid-id_1234567", "--type", "codex")
        before = self.snapshot()
        for name in ("architect", "claude", "user", "any", "all", "codex", "gemini", "sonnet",
                     "Upper", "1start", "-start", "has.dot", "a" * 17, "../escape", "valid-id_1234567"):
            self.cli("agent", "add", name, "--type", "codex", code=2 if name == "-start" else 1)
            self.assertEqual(before, self.snapshot())
        for args in (("--type", "ollama"), ("--type", "lmstudio"), ("--type", "custom"),
                     ("--type", "custom", "--command", "fake {model}"),
                     ("--type", "codex", "--model", "bad;model"),
                     ("--type", "codex", "--role", ""),
                     ("--type", "codex", "--role", "two\nlines")):
            self.cli("agent", "add", "invalid", *args, code=1)
            self.assertEqual(before, self.snapshot())
        for value in ("", " ", "fake\ncommand", "fake\tcommand", "fake\rcommand", "fake\x7fcommand", "x" * 501):
            self.cli("agent", "add", "invalid", "--type", "custom", "--command", value, code=1)
            self.cli("agent", "set", "valid-id_1234567", "--command", value, code=1)
            self.assertEqual(before, self.snapshot())
        for name in ("codex", "gemini", "sonnet"):
            for args in (("rm", name), ("set", name, "--type", "custom", "--command", "fake"),
                         ("set", name, "--role", "reviewer")):
                self.cli("agent", *args, code=1)
                self.assertEqual(before, self.snapshot())
        for action in ("show", "set", "enable", "disable", "rm", "test"):
            self.cli("agent", action, "missing", code=1)
            self.assertEqual(before, self.snapshot())
        self.cli("agent", "add", "invalid", "--type", "unknown", code=2)
        self.cli("agent", "add", "invalid", "--type", "codex", "--effort", "unknown", code=2)
        self.assertEqual(before, self.snapshot())

    def test_registry_enabled_defaults_config_and_overrides(self):
        (self.home / "config.sh").write_text('ORCH_WORKERS="codex"\n')
        self.cli("agent", "add", "local", "--type", "custom", "--command", "fake-agent")
        agents = self.data("agent")
        self.assertEqual([a["id"] for a in agents if a["enabled"]], ["codex", "local"])
        self.cli("agent", "enable", "gemini")
        self.cli("agent", "disable", "codex")
        agents = self.data("agent", env={"ORCH_WORKERS": "codex sonnet"})
        self.assertEqual([a["id"] for a in agents if a["enabled"]], ["gemini", "sonnet", "local"])
        self.assertEqual((self.home / "config.sh").read_text(), 'ORCH_WORKERS="codex"\n')
        self.cli("agent", "disable", "local")
        before = self.snapshot()
        result = self.cli("claim", "local", "--json", code=3)
        self.assertEqual(result.stdout, "")
        self.assertEqual(before, self.snapshot())
        line = next(line for line in self.cli("status", "--plain").stdout.splitlines() if "local" in line)
        self.assertIn("off", line)

    def test_disabled_agents_warn_and_do_not_claim_or_stop_running_tasks(self):
        self.cli("agent", "add", "local", "--type", "ollama", "--model", "test-model")
        tid = self.add("--to", "local")
        self.assertEqual(self.data("claim", "local")["model"], "test-model")
        self.cli("agent", "disable", "local")
        before = self.snapshot()
        self.cli("claim", "local", code=3)
        self.cli("claim", "local", "--force", code=3)
        self.assertEqual(before, self.snapshot())
        self.assertEqual(self.task(tid)["status"], "running")
        self.cli("submit", tid, "--result", "finished after disable")
        for args in (("add", "--to", "local", "--title", "queued while off"),
                     ("edit", tid, "--to", "local"), ("requeue", tid, "--to", "local"),
                     ("reject", tid, "--to", "local", "--note", "again"),
                     ("msg", "--to", "local", "hello")):
            self.assertIn("warning: agent local is disabled", self.cli(*args).stderr)
        self.cli("claim", "local", code=3)
        self.cli("agent", "enable", "local")
        self.assertEqual(self.cli("claim", "local").stdout.strip(), tid)

    def test_added_agent_in_all_existing_commands(self):
        self.cli("agent", "add", "reviewer", "--type", "gemini")
        self.cli("init")
        self.assertTrue((self.home / "state/agents/reviewer.json").exists())
        self.cli("model", "reviewer", "medium", "saved", "--effort", "high")
        tid = self.add("--to", "reviewer")
        self.assertEqual(self.data("list", "--to", "reviewer")[0]["id"], tid)
        self.assertEqual(self.data("claim", "reviewer")["model"], "saved")
        self.cli("hb", "reviewer", "--task", tid, "--model", "saved")
        self.assertIn("reviewer", self.cli("status", "--plain").stdout)
        self.assertIn("reviewer", self.data("stats")["lanes"])
        self.cli("msg", "--to", "reviewer", "direct")
        self.cli("msg", "--to", "all", "broadcast")
        inbox = self.cli("inbox", "reviewer").stdout
        self.assertIn("direct", inbox)
        self.assertIn("broadcast", inbox)
        self.cli("model", "reviewer", "medium", "--reset")
        self.assertEqual(self.data("model")["reviewer"]["medium"]["source"], "config")
        self.cli("model", "missing", "medium", "model", code=1)

    def test_agent_remove_refuses_unsettled_tasks_and_cleans_models(self):
        self.cli("agent", "add", "local", "--type", "ollama", "--model", "test-model")
        tid = self.add("--to", "local")
        for status in ("queued", "blocked", "running"):
            self.write_task(tid, status=status)
            before = self.snapshot()
            self.cli("agent", "rm", "local", code=1)
            self.assertEqual(before, self.snapshot())
        self.write_task(tid, status="review")
        self.cli("agent", "rm", "local")
        data = json.loads((self.home / "settings.json").read_text())
        self.assertNotIn("local", data["agents"])
        self.assertNotIn("local", data["lanes"])
        self.assertEqual(self.task(tid)["to"], "local")
        self.assertIn("local", self.data("stats")["lanes"])
        self.cli("agent", "add", "local", "--type", "custom", "--command", "fake-agent")
        self.assertIsNone(self.data("model")["local"]["high"]["model"])

    def test_config_all_keys_values_reset_and_precedence(self):
        (self.home / "config.sh").write_text('ORCH_DASH_MOTION=0\nORCH_POLL=6\nORCH_TASK_TIMEOUT_MIN=90\n')
        defaults = self.data("config")
        self.assertEqual(defaults, {
            "dashboard.motion": {"value": False, "source": "config"},
            "dashboard.agents": {"value": "cards", "source": "config"},
            "worker.poll": {"value": 6, "source": "config"},
            "worker.timeout_min": {"value": 90, "source": "config"}})
        self.assertEqual(self.data("config", env={"ORCH_POLL": "8"})["worker.poll"]["value"], 8)
        cases = (("dashboard.motion", "on", True), ("dashboard.motion", "off", False),
                 ("dashboard.agents", "table", "table"), ("dashboard.agents", "cards", "cards"),
                 ("worker.poll", "1", 1), ("worker.poll", "60", 60),
                 ("worker.timeout_min", "0", 0), ("worker.timeout_min", "1440", 1440))
        for key, arg, value in cases:
            self.cli("config", key, arg)
            self.assertEqual(self.data("config", key)[key], {"value": value, "source": "settings"})
        self.assertEqual(self.data("config", env={"ORCH_POLL": "8"})["worker.poll"]["value"], 60)
        self.assertIn("dashboard.motion = off (settings)", self.cli("config").stdout)
        self.assertIn("worker.poll = 60 (settings)", self.cli("config", "worker.poll").stdout)
        saved = json.loads((self.home / "settings.json").read_text())
        self.assertIs(saved["dashboard"]["motion"], False)
        self.assertEqual(saved["worker"], {"poll": 60, "timeout_min": 1440})
        for key in defaults:
            self.cli("config", key, "--reset")
        self.assertEqual(self.data("config"), defaults)

    def test_config_invalid_writes_are_atomic(self):
        self.cli("config", "worker.poll", "3")
        before = self.snapshot()
        for key, value in (("dashboard.motion", "true"), ("dashboard.motion", "1"),
                           ("dashboard.agents", "grid"), ("worker.poll", "0"), ("worker.poll", "61"),
                           ("worker.poll", "1.5"), ("worker.timeout_min", "-1"),
                           ("worker.timeout_min", "1441"), ("worker.timeout_min", "no"),
                           ("unknown", "yes")):
            self.cli("config", key, value, code=1)
            self.assertEqual(before, self.snapshot())
        self.cli("config", "unknown", code=1)
        self.cli("config", "--reset", code=1)
        self.cli("config", "worker.poll", "2", "--reset", code=1)
        self.assertEqual(before, self.snapshot())

    def test_workers_cannot_write_registry_or_config_even_when_disabled(self):
        self.cli("agent", "add", "local", "--type", "custom", "--command", "fake-agent", "--disabled")
        writes = (("agent", "add", "other", "--type", "codex"),
                  ("agent", "set", "local", "--command", "other-command"),
                  ("agent", "enable", "local"), ("agent", "disable", "sonnet"),
                  ("agent", "rm", "local"), ("config", "worker.poll", "1"),
                  ("config", "worker.timeout_min", "--reset"),
                  ("config", "dashboard.motion", "off"))
        for worker in ("codex", "gemini", "sonnet", "local"):
            before = self.snapshot()
            for args in writes:
                self.assertIn("workers cannot", self.cli(*args, env={"ORCH_AGENT": worker}, code=1).stderr)
                self.assertEqual(before, self.snapshot())
            self.data("agent", env={"ORCH_AGENT": worker})
            self.data("agent", "show", "local", env={"ORCH_AGENT": worker})
            self.data("config", env={"ORCH_AGENT": worker})
        self.cli("agent", "enable", "local", env={"ORCH_AGENT": "user"})
        self.cli("config", "worker.poll", "2", env={"ORCH_AGENT": "architect"})

    def test_malformed_settings_entries_are_skipped(self):
        path = self.home / "settings.json"
        with patch.dict(os.environ, self.env, clear=True):
            module = runpy.run_path(str(ORCH))
            module["config_defaults"]()
        for invalid in (None, [], "bad", True, 7):
            for data in (invalid, {"agents": invalid, "lanes": invalid, "architect": invalid,
                                   "dashboard": invalid, "worker": invalid},
                         {"agents": {"codex": invalid, "bad": invalid},
                          "lanes": {"codex": invalid}},
                         {"lanes": {"codex": {"low": invalid}}}):
                path.write_text(json.dumps(data))
                self.assertEqual(len(module["agent_registry"]()), 3)
                self.assertEqual(module["model_settings"]()["codex"]["low"]["model"], "default")
                self.assertEqual(module["architect_settings"]()["provider"], "claude")
                self.assertEqual(module["config_settings"]()["worker.poll"]["value"], 4)
        entries = {"badtype": {"type": []}, "badflag": {"type": "codex", "enabled": "false"},
                   "badrole": {"type": "gemini", "role": {}}, "nocommand": {"type": "custom"},
                   "badcmd": {"type": "custom", "command": "a\nb"}, "unknown": {"type": "unknown"},
                   "../escape": {"type": "codex"}, "architect": {"type": "codex"},
                   "valid": {"type": "custom", "command": "fake-agent"},
                   "codex": {"type": "custom", "command": [], "enabled": "false"}}
        path.write_text(json.dumps({"agents": entries,
                                    "lanes": {"codex": {"low": {"model": [], "effort": {}}}},
                                    "architect": {"provider": [], "model": {}, "effort": []},
                                    "worker": {"poll": True}, "dashboard": {"motion": []}}))
        self.assertEqual([a["id"] for a in self.data("agent")], ["codex", "gemini", "sonnet", "valid"])
        self.assertEqual(self.data("agent", "show", "codex")["type"], "codex")
        self.data("model")
        self.data("config")
        self.data("architect")
        self.cli("status", "--plain")
        self.cli("model", "codex", "low", "repaired")
        self.cli("config", "worker.poll", "2")
        for raw in ("{broken", '[]', '"string"'):
            path.write_text(raw)
            self.assertEqual(len(self.data("agent")), 3)
        path.write_bytes(b"\xff")
        self.assertEqual(len(self.data("agent")), 3)

    def test_local_agent_http_checks_and_missing_models(self):
        requests = []
        responses = {"/api/tags": {"models": [{"name": "test-model"}, {"model": "other-model"}]},
                     "/v1/models": {"data": [{"id": "test-model"}, {"id": "other-model"}]}}

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                requests.append(self.path)
                payload = json.dumps(responses[self.path]).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *args):
                pass

        try:
            server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        except PermissionError:
            self.skipTest("sandbox blocks binding a local HTTP server")
        thread = threading.Thread(target=lambda: server.serve_forever(poll_interval=0.01), daemon=True)
        thread.start()
        try:
            env = self.fake_binary("codex")
            base = "http://127.0.0.1:%d" % server.server_port
            env.update(OLLAMA_HOST=base + "/", LMSTUDIO_HOST=base.removeprefix("http://"))
            for kind, endpoint in (("ollama", "/api/tags"), ("lmstudio", "/v1/models")):
                self.cli("agent", "add", kind, "--type", kind, "--model", "test-model")
                self.cli("model", kind, "high", "other-model")
                result = self.data("agent", "test", kind, env=env)
                self.assertTrue(result["ok"])
                self.assertEqual(len(result["checks"]), 5)
                self.assertEqual(requests[-1], endpoint)
                for check in result["checks"]:
                    self.assertEqual(set(check), {"name", "ok", "text"})
                    self.assertIs(check["ok"], True)
                self.cli("model", kind, "medium", "missing-model")
                result = self.data("agent", "test", kind, env=env, code=1)
                self.assertEqual([c["name"] for c in result["checks"] if not c["ok"]], ["model.medium"])
                responses[endpoint] = {"unexpected": []}
                result = self.data("agent", "test", kind, env=env, code=1)
                self.assertFalse(next(c["ok"] for c in result["checks"] if c["name"] == "server"))
            self.assertFalse((self.home / "executed").exists())
        finally:
            server.shutdown()
            thread.join(timeout=2)
            server.server_close()
        result = self.data("agent", "test", "ollama", env=env, code=1)
        self.assertFalse(result["ok"])
        self.assertFalse(next(c["ok"] for c in result["checks"] if c["name"] == "server"))

    def test_agent_test_binary_failure_and_http_timeout_contract(self):
        self.cli("agent", "add", "local", "--type", "ollama", "--model", "test-model")
        self.cli("agent", "add", "custom", "--type", "custom", "--command", "missing-binary-123")
        result = self.data("agent", "test", "custom", code=1)
        self.assertFalse(result["ok"])
        self.assertEqual(result["checks"][0]["name"], "binary")
        self.assertIn("failed binary", self.cli("agent", "test", "custom", code=1).stdout)
        with patch.dict(os.environ, self.env, clear=True):
            module = runpy.run_path(str(ORCH))
            with patch("urllib.request.urlopen", side_effect=TimeoutError("timed out")) as request:
                with redirect_stdout(io.StringIO()), self.assertRaises(SystemExit) as raised:
                    module["test_agent"](module["agent_registry"]()["local"], module["settings"](), True)
                self.assertEqual(raised.exception.code, 1)
                request.assert_called_once_with("http://localhost:11434/api/tags", timeout=2)

    def test_local_agent_http_responses_without_network(self):
        env = self.fake_binary("codex")
        for kind in ("ollama", "lmstudio"):
            self.cli("agent", "add", kind, "--type", kind, "--model", "test-model")
        with patch.dict(os.environ, dict(self.env, **env), clear=True):
            module = runpy.run_path(str(ORCH))
            for kind, endpoint, payload in (
                    ("ollama", "http://localhost:11434/api/tags", {"models": [{"name": "test-model"}]}),
                    ("lmstudio", "http://localhost:1234/v1/models", {"data": [{"id": "test-model"}]})):
                agent = module["agent_registry"]()[kind]
                for body, ok in ((json.dumps(payload), True), ('{"models": [], "data": []}', False),
                                 ('{"unexpected": []}', False), ('not json', False)):
                    output = io.StringIO()
                    with patch("urllib.request.urlopen", return_value=io.StringIO(body)) as request:
                        with redirect_stdout(output):
                            if ok:
                                module["test_agent"](agent, module["settings"](), True)
                            else:
                                with self.assertRaises(SystemExit) as raised:
                                    module["test_agent"](agent, module["settings"](), True)
                                self.assertEqual(raised.exception.code, 1)
                        request.assert_called_once_with(endpoint, timeout=2)
                    result = json.loads(output.getvalue())
                    self.assertEqual(result["ok"], ok)
                    self.assertEqual(len(result["checks"]), 5)
        self.assertFalse((self.home / "executed").exists())

    def test_parallel_registry_and_config_updates_keep_all_fields(self):
        jobs = [("agent", "add", name, "--type", "codex") for name in ("first", "second", "third")]
        jobs += [("agent", "disable", "sonnet"), ("config", "dashboard.motion", "off"),
                 ("config", "worker.poll", "2"), ("model", "codex", "high", "saved")]
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            list(pool.map(lambda args: self.cli(*args), jobs))
        self.assertEqual(set(a["id"] for a in self.data("agent")),
                         {"codex", "gemini", "sonnet", "first", "second", "third"})
        self.assertFalse(self.data("agent", "show", "sonnet")["enabled"])
        self.assertEqual(self.data("config")["worker.poll"]["value"], 2)
        self.assertFalse(self.data("config")["dashboard.motion"]["value"])
        self.assertEqual(self.data("model")["codex"]["high"]["model"], "saved")
        self.assertFalse((self.home / "settings.json.tmp").exists())

    def test_move_across_priorities_edges_and_claim_order(self):
        a = self.add("--to", "codex", "--priority", "1")
        b = self.add("--to", "gemini", "--priority", "1")
        c = self.add("--to", "any", "--priority", "2")
        d = self.add("--to", "codex", "--priority", "3")

        # Snapshot omits order until set.
        snap = self.data("snapshot")
        self.assertTrue(all("order" not in t for t in snap["tasks"]))

        # Move across priorities and mixed agents: d (codex, pri 3) before b (gemini, pri 1).
        before_events = len(self.events())
        self.cli("move", d, "--before", b)
        self.assertEqual(len(self.events()), before_events + 1)
        ev = self.events()[-1]
        self.assertEqual((ev["type"], ev["task"]), ("move", d))
        self.assertEqual(self.task(d)["priority"], 1)
        self.assertIn("order", self.task(d))

        # Snapshot carries order only for tasks that have it.
        snap_by_id = {t["id"]: t for t in self.data("snapshot")["tasks"]}
        self.assertIn("order", snap_by_id[d])
        self.assertNotIn("order", snap_by_id[a])

        # Move before the first: c (any, pri 2) before a (codex, pri 1).
        self.cli("move", c, "--before", a)
        self.assertEqual(self.task(c)["priority"], 1)

        # Move after the last: a (codex, pri 1) after b (gemini, pri 1).
        self.cli("move", a, "--after", b)
        e = self.add("--to", "codex", "--priority", "1")

        # Expected pri 1 order: c (any), d (codex), b (gemini), a (codex), e (codex).
        # Codex should claim c, then d, then a, then e.
        claimed = []
        for _ in range(4):
            tid = self.cli("claim", "codex", "--force").stdout.strip()
            claimed.append(tid)
        self.assertEqual(claimed, [c, d, a, e])
        self.assertEqual(self.cli("claim", "gemini").stdout.strip(), b)

    def test_move_200_times_into_same_gap_renumbers_cleanly(self):
        first = self.add("--to", "codex", "--priority", "2")
        last = self.add("--to", "codex", "--priority", "2")
        x = self.add("--to", "codex", "--priority", "2")
        y = self.add("--to", "codex", "--priority", "2")
        # Give identical timestamps to test immediate tie-breaking renumber too.
        for tid in (first, last, x, y):
            self.write_task(tid, created=1700000000.0)

        with patch.dict(os.environ, self.env, clear=True):
            module = runpy.run_path(str(ORCH))
            from types import SimpleNamespace
            # Alternate moving x and y right after first into the shrinking gap (first, ...).
            for i in range(200):
                moving = x if i % 2 == 0 else y
                events_before = len(self.events())
                with redirect_stdout(io.StringIO()):
                    module["cmd_move"](SimpleNamespace(id=moving, before=None, after=first))
                self.assertEqual(len(self.events()), events_before + 1)

        # After 200 moves (last i=199 moved y right after first), order must be: first, y, x, last.
        ordered = []
        for _ in range(4):
            ordered.append(self.cli("claim", "codex", "--force").stdout.strip())
        self.assertEqual(ordered, [first, y, x, last])
        orders = [self.task(tid)["order"] for tid in ordered]
        self.assertEqual(orders, sorted(orders))
        self.assertEqual(len(set(orders)), 4)

    def test_move_concurrent_calls_are_serialized(self):
        a = self.add("--to", "codex", "--priority", "2")
        b = self.add("--to", "codex", "--priority", "2")
        c = self.add("--to", "codex", "--priority", "2")
        d = self.add("--to", "codex", "--priority", "2")
        before_events = len(self.events())
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            f1 = pool.submit(self.cli, "move", c, "--before", a)
            f2 = pool.submit(self.cli, "move", d, "--after", b)
            f1.result()
            f2.result()
        self.assertEqual(len(self.events()), before_events + 2)
        self.assertEqual([e["type"] for e in self.events()[-2:]], ["move", "move"])
        # Both c and d must remain valid queued tasks with numeric order.
        tasks = {t["id"]: t for t in self.data("snapshot")["tasks"]}
        self.assertIn("order", tasks[c])
        self.assertIn("order", tasks[d])
        claimed = [self.cli("claim", "codex", "--force").stdout.strip() for _ in range(4)]
        self.assertEqual(set(claimed), {a, b, c, d})
        self.assertLess(claimed.index(c), claimed.index(a))
        self.assertGreater(claimed.index(d), claimed.index(b))

    def test_move_edit_requeue_and_reject_order_behavior(self):
        first = self.add("--to", "codex", "--priority", "2")
        second = self.add("--to", "codex", "--priority", "2")
        self.cli("move", second, "--before", first)
        saved_order = self.task(second)["order"]

        # Editing non-priority fields or same priority preserves order.
        self.cli("edit", second, "--title", "Renamed", "--effort", "high", "--priority", "2")
        self.assertEqual(self.task(second)["order"], saved_order)

        # Changing priority clears order.
        self.cli("edit", second, "--priority", "1")
        self.assertNotIn("order", self.task(second))
        snap_task = next(t for t in self.data("snapshot")["tasks"] if t["id"] == second)
        self.assertNotIn("order", snap_task)

        # Move again, then requeue clears order.
        self.cli("move", second, "--before", first)
        self.assertIn("order", self.task(second))
        self.cli("requeue", second)
        self.assertNotIn("order", self.task(second))

        # Move again, claim, submit, reject clears order.
        self.cli("move", second, "--before", first)
        self.assertEqual(self.cli("claim", "codex").stdout.strip(), second)
        self.cli("submit", second, "--result", "done")
        self.cli("reject", second, "--note", "fix")
        self.assertNotIn("order", self.task(second))
        # Now first is older than second (both pri 2, no order), so first claims first.
        self.assertEqual(self.cli("claim", "codex").stdout.strip(), first)

        # Snapshot drops null/invalid order fields if present on disk.
        self.write_task(second, order=None)
        snap_second = next(t for t in self.data("snapshot")["tasks"] if t["id"] == second)
        self.assertNotIn("order", snap_second)

    def test_move_bad_ids_flags_and_non_queued_states_are_atomic(self):
        q1 = self.add("--to", "codex")
        q2 = self.add("--to", "codex")
        other = self.add("--to", "codex")
        before = self.snapshot()

        # Bad IDs, missing IDs, same ID.
        for args in (
            ("move", "bad", "--before", q1),
            ("move", "../../escape", "--before", q1),
            ("move", q1, "--before", "bad"),
            ("move", q1, "--after", "../../escape"),
            ("move", "T-9999", "--before", q1),
            ("move", q1, "--after", "T-9999"),
            ("move", q1, "--before", q1),
            ("move", q1, "--after", q1),
        ):
            self.cli(*args, code=1)
            self.assertEqual(before, self.snapshot(), args)

        # Missing or conflicting placement flags.
        for args in (
            ("move", q1),
            ("move", q1, "--before", q2, "--after", q2),
        ):
            self.cli(*args, code=2)
            self.assertEqual(before, self.snapshot(), args)

        # Every non-queued status refused as either source or target.
        for status in ("running", "review", "blocked", "done", "failed", "cancelled"):
            self.write_task(other, status=status)
            snap = self.snapshot()
            for args in (
                ("move", other, "--before", q1),
                ("move", q1, "--after", other),
            ):
                self.cli(*args, code=1)
                self.assertEqual(snap, self.snapshot(), (status, args))

    def test_if_status_changes_nothing_when_the_task_moved_on(self):
        tid = self.add()
        for args in (("approve", tid), ("reject", tid, "--note", "fix"), ("requeue", tid), ("cancel", tid)):
            before = self.snapshot()
            result = self.cli(*args, "--if-status", "review", code=1)
            self.assertIn("%s is now queued" % tid, result.stderr)
            self.assertEqual(before, self.snapshot(), args)
        self.cli("cancel", tid, "--if-status", "queued")
        self.assertEqual(self.task(tid)["status"], "cancelled")


class JointCheckTests(unittest.TestCase):
    """One command tied to several tasks. It gates their approval."""

    cli, data, add, task = OrchTests.cli, OrchTests.data, OrchTests.add, OrchTests.task
    write_task, snapshot, events = OrchTests.write_task, OrchTests.snapshot, OrchTests.events

    # Waits for the test to create "go". Bounded, so a broken test cannot hang.
    HOLD = ("touch started; i=0; while [ ! -f go ] && [ $i -lt 400 ]; do sleep 0.05; i=$((i+1)); done; "
            "test -f go")

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.project = self.home / "project"
        self.project.mkdir()
        self.env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": str(self.home),
                    "ORCH_HOME": str(self.home), "ORCH_PROJECT_ROOT": str(self.project),
                    "ORCH_AGENT": "claude", "NO_COLOR": "1"}
        self.cli("init")

    def submit(self, tid):
        self.cli("claim", "codex")
        self.assertEqual(self.task(tid)["status"], "running")
        self.cli("submit", tid, "--result", "Ready")

    def pair(self, run="true", *args, submit=True):
        ids = [self.add(), self.add()]
        if submit:
            for tid in ids:
                self.submit(tid)
        cid = self.cli("check", "add", *ids, "--run", run, *args).stdout.strip()
        return ids[0], ids[1], cid

    def check(self, cid):
        return self.data("check", "show", cid)

    def refused(self, *args, code=1):
        before = self.snapshot()
        result = self.cli(*args, code=code)
        self.assertEqual(self.snapshot(), before, args)
        return result.stderr

    def assert_gated(self, tid, cid, state):
        for command in ("approve", "done"):
            error = self.refused(command, tid, code=7)
            self.assertIn("%s is %s" % (cid, state), error)
            self.assertIn("orch check run " + cid, error)

    def start_run(self, cid):
        for name in ("started", "go"):
            (self.project / name).unlink(missing_ok=True)
        proc = subprocess.Popen([sys.executable, str(ORCH), "check", "run", cid], env=self.env,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                                preexec_fn=lambda: signal.signal(signal.SIGINT, signal.SIG_DFL))
        self.addCleanup(self.stop, proc)
        self.wait_for(self.project / "started")
        return proc

    def stop(self, proc):
        if proc.poll() is None:
            proc.kill()
        proc.communicate()

    def release(self, proc, code):
        (self.project / "go").touch()
        out, error = proc.communicate(timeout=20)
        self.assertEqual(proc.returncode, code, (out, error))
        return out, error

    def wait_for(self, path):
        deadline = time.monotonic() + 10
        while not (path.exists() and (path.name != "child.pid" or path.read_text().endswith("\n"))):
            self.assertLess(time.monotonic(), deadline, "no " + path.name)
            time.sleep(0.02)

    def assert_dead(self, pid):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                return
            time.sleep(0.02)
        os.kill(pid, signal.SIGKILL)
        self.fail("child process %d survived" % pid)

    def test_add_validates_and_saves_the_record(self):
        first, second = self.add(), self.add()
        done, failed, cancelled = self.add(), self.add(), self.add()
        self.cli("done", done)
        self.write_task(failed, status="failed")
        self.cli("cancel", cancelled)
        for args, message in (
                ((first,), "at least 2"), ((first, first.lower()), "at least 2"),
                ((first, "T-9999"), "no such task"), ((first, "nope"), "invalid task id"),
                ((first, done), "already done"), ((first, failed), "already failed"),
                ((first, cancelled), "already cancelled")):
            self.assertIn(message, self.refused("check", "add", *args, "--run", "true"))
        for run in ("", "  \n"):
            self.assertIn("--run", self.refused("check", "add", first, second, "--run", run))
        for timeout in ("0", "3601", "-1"):
            self.assertIn("--timeout", self.refused("check", "add", first, second, "--run", "true",
                                                    "--timeout", timeout))
        self.refused("check", "add", first, second, code=2)
        self.assertEqual(self.cli("check", "list").stdout, "(no checks)\n")

        self.assertEqual(self.cli("check", "add", first, second, first, "--run", "-x").stdout, "C-0001\n")
        record = json.loads((self.home / "state/checks/C-0001.json").read_text())
        self.assertEqual(set(record), {"id", "tasks", "run", "cwd", "timeout", "from", "created",
                                       "updated", "last"})
        self.assertEqual((record["tasks"], record["run"], record["cwd"], record["timeout"],
                          record["from"], record["last"]),
                         ([first, second], "-x", "", 600, "architect", None))
        self.assertEqual((self.events()[-1]["type"], self.events()[-1]["from"]), ("check", "architect"))
        for timeout, cid in (("1", "C-0002"), ("3600", "C-0003")):
            self.assertEqual(self.cli("check", "add", first, second, "--run=true",
                                      "--timeout", timeout).stdout.strip(), cid)
        self.assertEqual([(c["id"], c["state"]) for c in self.data("check", "list")],
                         [("C-0001", "pending"), ("C-0002", "pending"), ("C-0003", "pending")])
        self.assertIn("pending", self.cli("check", "list").stdout)
        self.assertIn("not run yet", self.cli("check", "show", "c-0001").stdout)
        for args in (("show", "C-9999"), ("rm", "C-9999"), ("run", "C-9999"), ("show", "../x")):
            self.refused("check", *args)

    def test_ids_are_never_reused_and_reset_archives_checks(self):
        first, second, cid = self.pair(submit=False)
        self.cli("check", "rm", cid)
        self.assertEqual(self.events()[-1]["type"], "check")
        self.assertEqual(self.cli("check", "add", first, second, "--run", "true").stdout, "C-0002\n")
        self.cli("reset", "--yes")
        archived = list((self.home / "archive").glob("*/checks/C-0002.json"))
        self.assertEqual(len(archived), 1)
        self.assertEqual(self.data("check", "list"), [])
        self.assertEqual(self.pair(submit=False)[2], "C-0003")

    def test_run_needs_every_member_submitted(self):
        first, second, cid = self.pair("touch ran", submit=False)
        self.assert_gated(first, cid, "pending")
        error = self.refused("check", "run", cid, code=5)
        self.assertIn("%s (queued), %s (queued)" % (first, second), error)
        self.submit(first)
        self.cli("claim", "codex")
        error = self.refused("check", "run", cid, code=5)
        self.assertIn("%s (running)" % second, error)
        self.assertNotIn(first, error)
        self.assertFalse((self.project / "ran").exists())

    def test_gate_until_the_check_passes(self):
        first, second, cid = self.pair("echo checking; test -f fixed")
        self.assert_gated(first, cid, "pending")
        result = self.cli("check", "run", cid, code=1)
        self.assertEqual(result.stdout, "checking\nC-0001 failed (exit 1)\n")
        record = self.check(cid)
        self.assertEqual(record["state"], "failed")
        last = record["last"]
        self.assertEqual(set(last), {"outcome", "exit", "started", "finished", "attempts", "output"})
        self.assertEqual((last["outcome"], last["exit"], last["attempts"], last["output"]),
                         ("failed", 1, {first: 1, second: 1}, "checking\n"))
        self.assert_gated(first, cid, "failed")
        self.assert_gated(second, cid, "failed")
        self.assertEqual((self.events()[-1]["type"], self.events()[-1]["text"]),
                         ("check", "C-0001 failed (exit 1)"))

        (self.project / "fixed").touch()
        self.assertEqual(self.cli("check", "run", cid).stdout, "checking\nC-0001 passed\n")
        self.assertEqual(self.check(cid)["state"], "passed")
        self.assertEqual((self.home / "state/logs/C-0001.log").read_text(), "checking\n")
        self.assertIn("Last   : passed", self.cli("check", "show", cid).stdout)
        self.cli("approve", first)
        # A member that is done still counts, so the other one is not locked out.
        self.assertEqual(self.check(cid)["state"], "passed")
        self.cli("done", second)
        for tid in (first, second):
            self.assertFalse(any("JOINT CHECK" in n["text"] for n in self.task(tid).get("notes", [])))

    def test_every_check_on_a_task_must_pass(self):
        first, second, one = self.pair()
        two = self.cli("check", "add", first, second, "--run", "false").stdout.strip()
        self.cli("check", "run", one)
        self.cli("check", "run", two, code=1)
        error = self.refused("approve", first, code=7)
        self.assertIn("%s is failed" % two, error)
        self.assertNotIn(one, error)

    def test_rework_makes_the_check_stale(self):
        first, second, cid = self.pair()
        self.cli("check", "run", cid)
        # Rejected but not claimed yet: attempts have not moved, the status has.
        self.cli("reject", first, "--note", "fix")
        self.assertEqual(self.task(first)["attempts"], 1)
        self.assertEqual(self.check(cid)["state"], "stale")
        self.assert_gated(second, cid, "stale")
        self.assert_gated(first, cid, "stale")
        self.submit(first)
        self.assertEqual(self.check(cid)["state"], "stale")
        self.assert_gated(second, cid, "stale")
        self.cli("check", "run", cid)
        self.cli("approve", second)
        self.cli("approve", first)

    def test_force_skips_the_gate_and_says_so(self):
        first, second, cid = self.pair("false")
        other = self.cli("check", "add", first, second, "--run", "true").stdout.strip()
        self.cli("check", "run", cid, code=1)
        self.cli("approve", first, "--force", "--note", "Accepted as is")
        self.cli("done", second, "--force", "--from", "user")
        for tid, author in ((first, "architect"), (second, "user")):
            task = self.task(tid)
            self.assertEqual(task["status"], "done")
            skipped = [(n["from"], n["text"]) for n in task["notes"] if "JOINT CHECK" in n["text"]]
            self.assertEqual(skipped, [(author, "JOINT CHECK SKIPPED: " + cid),
                                       (author, "JOINT CHECK SKIPPED: " + other)])
        # The record of a skip is history, not the next instruction.
        self.cli("requeue", second)
        self.cli("claim", "codex")
        # The same call bin/worker makes to build a prompt.
        script = ("import runpy, sys; e = runpy.run_path(sys.argv[1]); "
                  "e['print_prompt_task'](e['load_task'](sys.argv[2]))")
        prompt = subprocess.run([sys.executable, "-c", script, str(ORCH), second], env=self.env,
                                capture_output=True, text=True, check=True, timeout=10).stdout
        self.assertIn("Continue the original brief", prompt)
        self.assertIn("Joint check: C-0001 [stale] with %s: false" % first, prompt)

    def test_member_reworked_while_the_command_runs(self):
        first, second, cid = self.pair(self.HOLD, "--timeout", "30")
        for resubmit in (False, True):
            with self.subTest(resubmit=resubmit):
                proc = self.start_run(cid)
                self.cli("reject", first, "--note", "fix")
                if resubmit:
                    self.submit(first)
                before = self.task(first)["attempts"] - (1 if resubmit else 0)
                out, error = self.release(proc, 1)
                self.assertNotIn("passed", out)
                self.assertIn("stale", error)
                record = self.check(cid)
                self.assertEqual((record["state"], record["last"]["outcome"]), ("stale", "passed"))
                self.assertEqual(record["last"]["attempts"][first], before)
                self.assertNotIn("passed", self.events()[-1]["text"])
                self.assert_gated(second, cid, "stale")
                if not resubmit:
                    self.submit(first)

    def test_board_is_usable_while_a_check_runs(self):
        first, second, cid = self.pair(self.HOLD, "--timeout", "30")
        proc = self.start_run(cid)
        third = self.add()
        self.cli("note", first, "still reviewing")
        self.assertEqual(len(self.data("list")), 3)
        self.assertEqual(self.data("snapshot")["checks"][0]["state"], "pending")
        self.cli("claim", "codex")
        self.cli("submit", third)
        self.assertIsNone(proc.poll())
        out, _ = self.release(proc, 0)
        self.assertEqual(out, "C-0001 passed\n")

    def test_check_removed_while_it_runs_saves_nothing(self):
        first, second, cid = self.pair(self.HOLD, "--timeout", "30")
        proc = self.start_run(cid)
        self.cli("check", "rm", cid)
        before = self.snapshot()
        (self.project / "go").touch()
        out, error = proc.communicate(timeout=20)
        self.assertEqual((proc.returncode, out), (1, ""), error)
        self.assertIn("removed", error)
        self.assertEqual(self.snapshot().keys() - {"project/go"}, before.keys() - {"project/go"})
        self.assertFalse((self.home / "state/logs/C-0001.log").exists())

    def test_timeout_kills_child_processes(self):
        first, second, cid = self.pair("echo begin; sleep 30 & echo $! > child.pid; wait",
                                       "--timeout", "1")
        result = self.cli("check", "run", cid, code=1)
        self.assertEqual(result.stdout, "begin\nC-0001 failed (timeout)\n")
        self.assert_dead(int((self.project / "child.pid").read_text()))
        record = self.check(cid)
        self.assertEqual((record["state"], record["last"]["outcome"], record["last"]["exit"]),
                         ("failed", "timeout", None))
        self.assert_gated(first, cid, "failed")

    def test_interrupting_a_run_kills_child_processes(self):
        first, second, cid = self.pair("touch started; sleep 30 & echo $! > child.pid; wait",
                                       "--timeout", "30")
        for signum in (signal.SIGINT, signal.SIGTERM):
            with self.subTest(signal=signum):
                (self.project / "child.pid").unlink(missing_ok=True)
                proc = self.start_run(cid)
                self.wait_for(self.project / "child.pid")
                proc.send_signal(signum)
                _, error = proc.communicate(timeout=20)
                self.assertEqual(proc.returncode, 130, error)
                self.assert_dead(int((self.project / "child.pid").read_text()))
                self.assertIsNone(self.check(cid)["last"])

    def test_output_is_cut_to_a_tail_and_the_log_is_whole(self):
        script = "import sys; sys.stdout.write('start' + '\\u754c' * 8000 + 'end'); sys.stderr.write('!')"
        (self.project / "noisy.py").write_text(script)
        first, second, cid = self.pair('PYTHONIOENCODING=utf-8 "%s" noisy.py' % sys.executable)
        self.cli("check", "run", cid)
        output = self.check(cid)["last"]["output"]
        self.assertLessEqual(len(output.encode("utf-8")), 16384)
        self.assertGreater(len(output.encode("utf-8")), 16000)
        self.assertNotIn("start", output)
        self.assertNotIn("\ufffd", output)
        self.assertIn("end", output)
        log = (self.home / "state/logs/C-0001.log").read_text(encoding="utf-8")
        self.assertIn("start", log)
        self.assertEqual(log.count("\u754c"), 8000)

    def test_cwd_and_stdin(self):
        inside = self.project / "web"
        inside.mkdir()
        outside = self.home / "outside"
        outside.mkdir()
        (self.project / "link").symlink_to(outside)
        first, second = self.add(), self.add()
        for cwd in ("..", "web/../..", str(outside), "link", "link/deeper"):
            with self.subTest(cwd=cwd):
                self.assertIn("inside the project", self.refused(
                    "check", "add", first, second, "--run", "true", "--cwd", cwd))
        self.submit(first)
        self.submit(second)
        cid = self.cli("check", "add", first, second, "--run", "cat; pwd -P", "--cwd", "web").stdout.strip()
        self.assertEqual(self.cli("check", "run", cid, stdin="typed\n").stdout,
                         "%s\n%s passed\n" % (inside, cid))
        # A link swapped in after the check was added is refused at run time.
        inside.rmdir()
        self.assertIn("does not exist", self.refused("check", "run", cid))
        inside.symlink_to(outside)
        self.assertIn("inside the project", self.refused("check", "run", cid))

    def test_dependencies_between_members_are_refused(self):
        first = self.add()
        middle = self.add("--deps", first)
        last = self.add("--deps", middle)
        other = self.add()
        for pair in ((first, middle), (middle, first), (first, last)):
            error = self.refused("check", "add", *pair, "--run", "true")
            self.assertIn("could never start", error)
        self.cli("check", "add", last, other, "--run", "true")
        # Direct and through another task, in either direction.
        for tid, deps in ((other, last), (other, middle + "," + last), (last, other)):
            error = self.refused("edit", tid, "--deps", deps)
            self.assertIn("C-0001", error)
            self.assertIn("could never start", error)
        bridge = self.add("--deps", other)
        self.assertIn("C-0001", self.refused("edit", middle, "--deps", bridge))
        # A task that only waits for the members is fine.
        self.add("--deps", last + "," + other)
        self.cli("edit", other, "--deps", first)
        # Only a dangling dependency lets a new task join two members.
        following = "T-%04d" % (int(self.add()[2:]) + 1)
        self.cli("edit", other, "--deps", "")
        self.write_task(other, deps=[following])
        error = self.refused("add", "--to", "codex", "--title", "Bridge", "--deps", last)
        self.assertIn("could never start", error)

    def test_workers_cannot_add_run_or_remove(self):
        first, second, cid = self.pair("touch ran")
        worker = {"ORCH_AGENT": "codex"}
        for args in (("add", first, second, "--run", "true"), ("run", cid), ("rm", cid)):
            before = self.snapshot()
            error = self.cli("check", *args, code=1, env=worker).stderr
            self.assertIn("workers cannot", error)
            self.assertEqual(self.snapshot(), before)
        self.assertEqual(self.data("check", "list", env=worker)[0]["id"], cid)
        self.assertEqual(self.data("check", "show", cid, env=worker)["state"], "pending")
        for command in ("approve", "done"):
            before = self.snapshot()
            error = self.cli(command, first, "--force", code=7, env=worker).stderr
            self.assertIn("workers cannot skip", error)
            self.assertEqual(self.snapshot(), before)

    def test_removing_a_member(self):
        first, second, third = self.add(), self.add(), self.add()
        cid = self.cli("check", "add", first, second, third, "--run", "true").stdout.strip()
        error = self.refused("rm", first)
        self.assertIn(cid, error)
        self.assertIn("--force", error)
        self.cli("rm", first, "--force")
        self.assertEqual(self.check(cid)["tasks"], [second, third])
        self.cli("rm", second, "--force")
        self.assertEqual(self.data("check", "list"), [])
        self.assertIn("removed", self.events()[-2]["text"])
        self.assertEqual(self.events()[-2]["type"], "check")
        self.cli("done", third)

    def test_show_and_snapshot(self):
        first, second, third = self.add(), self.add(), self.add()
        self.cli("check", "add", first, second, third, "--run", "make contract")
        line = "Joint check: C-0001 [pending] with %s, %s: make contract\n" % (second, third)
        self.assertIn(line, self.cli("show", first).stdout)
        self.assertNotIn("Joint check", self.cli("show", self.add()).stdout)
        self.assertNotIn("checks", self.task(first))
        snapshot = self.data("snapshot")
        self.assertEqual(snapshot["schema"], 1)
        self.assertEqual(snapshot["checks"], self.data("check", "list"))
        self.assertEqual(snapshot["checks"][0]["state"], "pending")

    def test_board_without_a_checks_folder(self):
        tid = self.add()
        (self.home / "state/checks").rmdir()
        self.assertNotIn("Joint check", self.cli("show", tid).stdout)
        self.assertFalse((self.home / "state/checks").exists())
        self.submit(tid)
        self.assertEqual(self.data("snapshot")["checks"], [])
        self.assertEqual(self.data("check", "list"), [])
        self.cli("edit", self.add(), "--deps", tid)
        self.cli("approve", tid)

    def test_api_and_client_that_pass_alone_but_break_together(self):
        def write(name, source):
            (self.project / name).write_text(source)

        def own_check(name):
            subprocess.run([sys.executable, name], cwd=self.project, check=True, timeout=10,
                           env=dict(self.env, PYTHONDONTWRITEBYTECODE="1"))

        write("api.py", "def profile():\n    return {'user_name': 'Ada'}\n")
        write("test_api.py", "from api import profile\nassert profile()['user_name'] == 'Ada'\n")
        write("client.py", "def greet(data):\n    return 'Hi ' + data['username']\n")
        write("test_client.py",
              "from client import greet\nassert greet({'username': 'Ada'}) == 'Hi Ada'\n")
        write("contract.py", "from api import profile\nfrom client import greet\n"
                             "assert greet(profile()) == 'Hi Ada'\n")

        api = self.add("--title", "Profile API", "--files", "api.py,test_api.py")
        client = self.add("--title", "Profile client", "--files", "client.py,test_client.py")
        cid = self.cli("check", "add", api, client, "--run",
                       'PYTHONDONTWRITEBYTECODE=1 "%s" contract.py' % sys.executable).stdout.strip()
        for tid, name in ((api, "test_api.py"), (client, "test_client.py")):
            own_check(name)
            self.submit(tid)

        result = self.cli("check", "run", cid, code=1)
        self.assertIn("KeyError", result.stdout)
        self.assertIn("C-0001 failed (exit 1)", result.stdout)
        self.assert_gated(api, cid, "failed")
        self.assert_gated(client, cid, "failed")

        self.cli("reject", client, "--note", "The API sends user_name")
        self.assert_gated(api, cid, "stale")
        self.cli("claim", "codex")
        write("client.py", "def greet(data):\n    return 'Hi ' + data['user_name']\n")
        write("test_client.py",
              "from client import greet\nassert greet({'user_name': 'Ada'}) == 'Hi Ada'\n")
        own_check("test_client.py")
        self.cli("submit", client, "--result", "Reads user_name")

        self.assertEqual(self.cli("check", "run", cid).stdout, "C-0001 passed\n")
        self.cli("approve", api)
        self.cli("approve", client)
        self.assertEqual([self.task(t)["status"] for t in (api, client)], ["done", "done"])


if __name__ == "__main__":
    unittest.main()
