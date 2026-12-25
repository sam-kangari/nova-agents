import curses
import fcntl
import json
import os
import pty
import select
import shutil
import struct
import sys
import tempfile
import termios
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from dash import data, ui  # noqa: E402
from dash.app import App  # noqa: E402

SIZES = [(44, 12), (80, 24), (100, 30), (160, 45)]
NASTY = "evil \x1b[31mred\x1b]0;title\x07 \x9b2J \u202egnp.exe \r\x00 漢字のタスク 🚀 şğİ"

FAKE_ORCH = r'''#!/usr/bin/env python3
import json, os, sys
home = os.environ["ORCH_HOME"]
args = sys.argv[1:]
record = {"args": args, "agent": os.environ.get("ORCH_AGENT")}
if "--body-file" in args:
    record["body"] = open(args[args.index("--body-file") + 1]).read()
with open(os.path.join(home, "calls.jsonl"), "a") as fh:
    fh.write(json.dumps(record) + "\n")
fail = os.path.join(home, "fail")
if os.path.exists(fail):
    sys.exit("orch: " + open(fail).read())
cell = {"model": "m-default", "effort": "low", "source": "config"}
if args == ["architect", "--json"]:
    print(json.dumps({"provider": "codex", "model": "lead-model", "effort": "high"}))
elif args == ["model", "--json"]:
    print(json.dumps({l: {e: cell for e in ("low", "medium", "high")} for l in ("codex", "gemini", "sonnet")}))
elif args == ["stats", "--json"]:
    row = {"done": 3, "failed": 1, "review": 0, "queued": 2, "rework": 1, "avg_seconds": None, "busy_seconds": 90}
    print(json.dumps({"lanes": {"codex": row, "gemini": row}, "total": row, "per_hour": [0] * 23 + [3]}))
elif args[:1] == ["add"]:
    print("T-0099")
elif args[:1] == ["rm"]:
    os.rename(os.path.join(home, "state", "tasks", args[1] + ".json"), os.path.join(home, args[1] + ".trash"))
elif args[:1] == ["restore"]:
    os.rename(os.path.join(home, args[1] + ".trash"), os.path.join(home, "state", "tasks", args[1] + ".json"))
elif args[:1] == ["approve"]:
    path = os.path.join(home, "state", "tasks", args[1] + ".json")
    task = json.load(open(path))
    task["status"] = "done"
    json.dump(task, open(path, "w"))
'''


class Screen:
    """A window that records text and refuses anything outside its bounds."""

    def __init__(self, w, h):
        self.w, self.h = w, h
        self.erase()

    def getmaxyx(self):
        return self.h, self.w

    def erase(self):
        self.cells = [[" "] * self.w for _ in range(self.h)]

    def refresh(self):
        pass

    def addstr(self, y, x, text, attr=0):
        assert 0 <= y < self.h and 0 <= x and x + ui.width(text) <= self.w, (y, x, text)
        assert not any(ord(c) < 32 or 127 <= ord(c) < 160 or c == "\u202e" for c in text), repr(text)
        for ch in text:
            self.cells[y][x] = ch
            if ui.char_width(ch) == 2:
                self.cells[y][x + 1] = ""
            x += ui.char_width(ch)

    def text(self):
        return "\n".join("".join(row) for row in self.cells)


class Clock:
    def __init__(self):
        self.value = time.time()

    def __call__(self):
        return self.value


class Board(unittest.TestCase):
    def setUp(self):
        self.home = Path(tempfile.mkdtemp(prefix="nova-dash-"))
        self.addCleanup(shutil.rmtree, str(self.home), True)
        for name in ("bin", "state/tasks", "state/agents", "state/logs"):
            (self.home / name).mkdir(parents=True)
        orch = self.home / "bin" / "orch"
        orch.write_text(FAKE_ORCH)
        orch.chmod(0o755)
        self.old_env = dict(os.environ)
        self.addCleanup(self._restore_env)
        os.environ.pop("ORCH_WORKERS", None)
        os.environ.pop("ORCH_PROJECT_ROOT", None)
        self.clock = Clock()

    def _restore_env(self):
        os.environ.clear()
        os.environ.update(self.old_env)

    def task(self, tid, status="queued", **extra):
        now = self.clock.value
        task = dict(id=tid, title="Task " + tid, body="do it", to="codex", status=status, priority=2,
                    effort="medium", deps=[], files=[], created=now - 100 + int(tid[-2:]), updated=now - 50,
                    started=now - 30 if status == "running" else None, result="", notes=[])
        task["from"] = "claude"
        task.update(extra)
        (self.home / "state" / "tasks" / (tid + ".json")).write_text(json.dumps(task))

    def agent(self, name, **record):
        record.setdefault("heartbeat", self.clock.value)
        (self.home / "state" / "agents" / (name + ".json")).write_text(json.dumps(record))

    def seed(self):
        self.task("T-0001", "running", model="gpt-x", run_effort="xhigh", title=NASTY)
        self.task("T-0002", "review", to="gemini", result="## RESULT\nStatus: done\nSummary: all good")
        self.task("T-0003", "queued", deps=["T-0001"])
        self.task("T-0004", "failed", result="## RESULT\nStatus: blocked\nSummary: " + NASTY)
        self.task("T-0005", "blocked", notes=[{"from": "codex", "text": "BLOCKED: no key"}])
        self.task("T-0006", "done", finished=self.clock.value - 70)
        self.task("T-0007", "cancelled")
        self.agent("codex", status="working", task="T-0001", model="old")
        self.agent("sonnet", status="idle")
        self.agent("architect", status="planning", provider="codex", model="lead-model", effort="high")
        events = [{"ts": self.clock.value - 5, "type": "msg", "from": "claude", "to": "codex", "text": NASTY}]
        (self.home / "state" / "events.jsonl").write_text("".join(json.dumps(e) + "\n" for e in events) + "junk\n")
        (self.home / "state" / "logs" / "T-0001.log").write_text("start\n10%\r99%\n" + NASTY + "\n")

    def app(self, w=100, h=30, **kw):
        screen = Screen(w, h)
        app = App(ui.Canvas(screen, ui.Theme()), self.home, clock=self.clock, **kw)
        app.screen = screen
        return app

    def press(self, app, *keys):
        for key in keys:
            app.key(key)

    def type(self, app, text):
        self.press(app, *text)

    def calls(self, clear=True):
        path = self.home / "calls.jsonl"
        if not path.exists():
            return []
        out = [json.loads(line) for line in path.read_text().splitlines()]
        if clear:
            path.unlink()
        return out

    def args(self):
        return [c["args"] for c in self.calls()]


class DataTests(Board):
    def test_clean_and_width(self):
        cleaned = ui.clean(NASTY)
        for bad in ("\x1b", "\x07", "\x9b", "\u202e", "\x00", "\r", "title"):
            self.assertNotIn(bad, cleaned)
        self.assertIn("şğİ", cleaned)
        self.assertEqual(ui.width("漢a"), 3)
        self.assertEqual(ui.width(ui.fit("漢字漢字", 5)), 5)
        self.assertTrue(all(ui.width(line) <= 7 for line in ui.wrap(NASTY, 7)))

    def test_wrap_and_fit_edges(self):
        self.assertEqual(ui.fit(" 01 x", 7), " 01 x  ")
        self.assertEqual(ui.wrap("abc def ghi", 7), ["abc def", "ghi"])
        self.assertEqual(ui.wrap("漢字漢", 2), ["漢", "字", "漢"])
        self.assertEqual(len(ui.wrap("x" * 200000, 40)), 5000)
        self.assertEqual(ui.clean("a\x1b]0;unterminated\nnext line"), "a\nnext line")

    def test_groups_and_reasons(self):
        self.seed()
        app = self.app()
        buckets = data.groups(app.tasks)
        self.assertEqual([[t["id"][-1] for t in b] for b in buckets[:4]], [["3"], ["1"], ["2"], ["4", "5"]])
        why = {t["id"]: data.reason(t, app.by_id, app.agents, app.now) for t in app.tasks}
        self.assertEqual(why["T-0003"], "waits for T-0001")
        self.assertEqual(why["T-0002"], "needs your review")
        self.assertTrue(why["T-0004"].startswith("failed: evil"))
        self.assertEqual(why["T-0005"], "blocked: no key")
        self.task("T-0008", to="gemini")
        self.task("T-0009", to="sonnet")
        app.reload()
        why = {t["id"]: data.reason(t, app.by_id, app.agents, app.now) for t in app.tasks}
        self.assertEqual((why["T-0008"], why["T-0009"]), ("lane offline", "ready"))

    def test_agent_rows(self):
        self.seed()
        app = self.app()
        rows = {r["name"]: r for r in data.agent_rows(app.tasks, app.agents, app.now)}
        self.assertEqual(rows["architect"]["provider"], "codex")
        self.assertEqual(rows["architect"]["model"], "lead-model")
        self.assertEqual(rows["architect"]["queue"], 1)
        self.assertEqual((rows["codex"]["model"], rows["codex"]["effort"]), ("gpt-x", "xhigh"))
        self.assertEqual(rows["gemini"]["state"], "offline")

    def test_claude_architect_model_comes_from_transcript(self):
        rows = data.agent_rows([], {"architect": {"status": "idle", "session": "abc"}}, 0,
                               model_of=lambda s: ("claude-live-1", "max"))
        self.assertEqual((rows[0]["model"], rows[0]["effort"]), ("live-1", "max"))


class RenderTests(Board):
    def screens(self, app):
        yield "overview"
        for key in ("\n", "\n"):
            app.key(key)
            yield "inspect"
        self.press(app, "\x1b", "b")
        yield "board"
        self.press(app, "b", "?")
        yield "help"
        self.press(app, "\x1b", "M")
        yield "models"
        self.press(app, curses.KEY_DOWN, "\n")
        yield "cell form"
        self.press(app, "\x1b", "\x1b", "s")
        yield "stats"
        self.press(app, "\x1b", "n")
        self.type(app, "漢字 " * 40)
        yield "new form"
        self.press(app, "\x1b", "3", "R")
        yield "reject"
        self.press(app, "\x1b", "D")
        yield "confirm"
        self.press(app, "n")

    def test_every_screen_at_every_size(self):
        self.seed()
        for w, h in SIZES + [(36, 10), (30, 8), (66, 16), (70, 22)]:
            for empty in (False, True):
                app = self.app(w, h)
                if empty:
                    app.tasks, app.by_id, app.events, app.sel_id = [], {}, [], None
                for name in self.screens(app):
                    with self.subTest(size=(w, h), screen=name, empty=empty):
                        app.draw()

    def test_overview_content(self):
        self.seed()
        app = self.app(100, 30)
        app.draw()
        text = app.screen.text()
        for want in ("NOVA AGENTS", "1/6 done", "2 RUNNING 1", "PROVIDER", "ROLE", "ELAPSED", "THROUGHPUT",
                     "T-0001", "COMMS", "TASK", "lead-model", "gpt-x"):
            self.assertIn(want, text)
        small = self.app(44, 12)
        small.draw()
        for want in ("architect", "codex", "gemini", "sonnet", "T-0001"):
            self.assertIn(want, small.screen.text())

    def test_models_screen_labels_sources(self):
        (self.home / "settings.json").write_text(json.dumps({"architect": {"provider": "codex"}}))
        app = self.app(120, 30)
        app.key("M")
        app.draw()
        text = app.screen.text()
        self.assertIn("provider codex (settings)", text)
        self.assertIn("model lead-model (config)", text)
        self.assertIn('after "nova-agents restart"', text)


class SelectionTests(Board):
    def test_selection_follows_the_id(self):
        self.task("T-0002")
        self.task("T-0003")
        app = self.app()
        self.press(app, "1", curses.KEY_DOWN)
        self.assertEqual(app.sel_id, "T-0003")
        self.task("T-0001", priority=1)
        app.reload()
        self.assertEqual(app.sel_id, "T-0003")
        self.task("T-0003", "review")
        app.reload()
        self.assertEqual((app.sel_id, app.tab), ("T-0003", 2))

    def test_action_is_ignored_right_after_the_selection_jumps(self):
        self.task("T-0001", "review")
        self.task("T-0002", "review", updated=1)
        app = self.app()
        (self.home / "state" / "tasks" / "T-0001.json").unlink()
        app.reload()
        app.key("a")
        self.assertEqual(self.args(), [])
        self.clock.value += 1
        app.key("a")
        self.assertEqual(self.args()[0][:2], ["approve", "T-0002"])

    def test_confirm_keeps_its_task_across_refresh(self):
        self.task("T-0002")
        app = self.app()
        app.key("x")
        self.task("T-0001", "running")
        self.clock.value += 1
        app.tick()
        app.key("y")
        self.assertEqual(self.args(), [["cancel", "T-0002"]])


class ActionTests(Board):
    def test_edit_sends_only_changed_fields(self):
        self.task("T-0001", title="Old", accept="x", model_override="m1")
        app = self.app(edit_text=lambda text: text + "\n")
        self.press(app, "e", "!", "\t", "\t", "\t", curses.KEY_RIGHT)
        self.clock.value += 1
        app.tick()  # the board refreshes behind the form
        self.assertIsNotNone(app.modal)
        self.press(app, "\x13")
        self.assertEqual(self.calls()[0], {"agent": "user",
                                           "args": ["edit", "T-0001", "--title", "Old!", "--effort", "high"]})

    def test_edit_clearing_and_body(self):
        self.task("T-0001", accept="x", deps=["T-0000"])
        app = self.app(edit_text=lambda text: "new body\n")
        app.key("e")
        app.modal["accept"].set("")
        app.modal["title"].set("-dash")
        app.modal.index = [f.key for f in app.modal.fields].index("body")
        self.press(app, "\n", "\x13")
        call = self.calls()[0]
        self.assertEqual(call["args"][:4], ["edit", "T-0001", "--title=-dash", "--accept"])
        self.assertEqual(call["args"][4], "")
        self.assertEqual(call["body"], "new body\n")
        self.assertFalse(Path(call["args"][-1]).exists())

    def test_unchanged_edit_and_escape_write_nothing(self):
        self.task("T-0001")
        app = self.app()
        self.press(app, "e", "\x13", "e", "z", "\x1b")
        self.assertIsNone(app.modal)
        self.assertEqual(self.args(), [])

    def test_running_task_cannot_be_edited(self):
        self.task("T-0001", "running")
        app = self.app()
        for key in ("e", "+", "D"):
            app.key(key)
            self.assertIsNone(app.modal)
            self.assertIn("cancel it first", app.flash)
        self.assertEqual(self.args(), [])

    def test_new_task(self):
        app = self.app()
        app.key("n")
        self.press(app, "\x13")
        self.assertIn("title", app.modal.error)
        self.type(app, "Write docs")
        self.press(app, "\t", curses.KEY_RIGHT, "\x13")
        self.assertIsNone(app.modal)
        self.assertEqual(self.args(), [["add", "--to", "gemini", "--title", "Write docs",
                                        "--priority", "2", "--effort", "medium"]])

    def test_errors_keep_the_form_and_reach_the_footer(self):
        self.task("T-0001")
        (self.home / "fail").write_text("deps must exist")
        app = self.app()
        self.press(app, "e", "!", "\x13")
        self.assertIn("deps must exist", app.modal.error)
        self.press(app, "\x1b", "+")
        self.assertTrue(app.flash_error)
        app.draw()
        self.assertIn("deps must exist", app.screen.text())

    def test_effort_approve_reject_requeue(self):
        self.task("T-0001", "review")
        app = self.app()
        self.press(app, "+", "-", "R")
        self.type(app, "add tests")
        app.key("\n")
        self.clock.value += 1
        app.tick()
        app.key("a")
        self.clock.value += 1
        self.press(app, "5", "r")
        self.assertEqual(self.args(), [
            ["edit", "T-0001", "--effort", "high"], ["edit", "T-0001", "--effort", "low"],
            ["reject", "T-0001", "--note", "add tests"],
            ["approve", "T-0001", "--note", "approved from dashboard"], ["requeue", "T-0001"]])

    def test_remove_and_undo(self):
        self.task("T-0001")
        self.task("T-0002", deps=["T-0001"])
        app = self.app()
        app.key("D")
        self.assertIn("restore", " ".join(app.modal.lines))
        app.key("y")
        app.key("u")
        self.assertEqual(self.args(), [["rm", "T-0001", "--force"], ["restore", "T-0001"]])
        self.assertEqual(app.sel_id, "T-0001")

    def test_models_forms(self):
        app = self.app()
        app.key("M")
        self.calls()
        self.press(app, "\n", curses.KEY_RIGHT, "\x13")  # codex -> gemini
        self.assertEqual(self.args()[0], ["architect", "gemini"])
        self.press(app, curses.KEY_DOWN, curses.KEY_RIGHT, "\n")
        self.type(app, "gpt-new")
        self.press(app, "\x13")
        self.assertEqual(self.args()[0], ["model", "codex", "medium", "gpt-new"])
        self.press(app, "d", "y")
        self.assertEqual(self.args()[0], ["model", "codex", "medium", "--reset"])

    def test_clearing_one_saved_value_resets_then_keeps_the_other(self):
        (self.home / "settings.json").write_text(json.dumps(
            {"lanes": {"codex": {"low": {"model": "a", "effort": "max"}}}}))
        app = self.app()
        self.press(app, "M", curses.KEY_DOWN, "\n", "\x15")
        self.calls()
        app.key("\x13")
        self.assertEqual(self.args()[:2], [["model", "codex", "low", "--reset"],
                                           ["model", "codex", "low", "--effort", "max"]])

    def test_bad_model_name_is_refused(self):
        self.task("T-0001")
        app = self.app()
        app.key("e")
        app.modal["model"].set("x; rm -rf")
        app.key("\x13")
        self.assertIn("model", app.modal.error)
        self.assertEqual(self.args(), [])


class TerminalTests(Board):
    def run_pty(self, w, h, steps):
        pid, fd = pty.fork()
        if pid == 0:
            os.environ.update(ORCH_HOME=str(self.home), TERM="xterm-256color", LANG="en_US.UTF-8",
                              LC_ALL="en_US.UTF-8", EDITOR=str(self.home / "editor"), VISUAL="")
            os.environ.pop("LINES", None)
            os.environ.pop("COLUMNS", None)
            fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", h, w, 0, 0))
            os.execv(sys.executable, [sys.executable, str(ROOT / "dashboard.py")])
        output = bytearray()

        def drain(seconds):
            end = time.time() + seconds
            while time.time() < end:
                if select.select([fd], [], [], 0.02)[0]:
                    try:
                        chunk = os.read(fd, 65536)
                    except OSError:
                        return
                    if not chunk:
                        return
                    output.extend(chunk)

        drain(0.8)
        for step in steps:
            os.write(fd, step.encode())
            # leave the editor time to hand the terminal back before typing on
            drain(1.0 if step == "\n" else 0.12)
        os.write(fd, b"q")
        status = None
        # Linux reports a closed terminal at once, so wait on the clock, not on reads
        deadline = time.time() + 10
        while time.time() < deadline:
            drain(0.05)
            time.sleep(0.02)
            done, status = os.waitpid(pid, os.WNOHANG)
            if done:
                break
        else:
            os.kill(pid, 9)
            os.waitpid(pid, 0)
            self.fail("dashboard did not quit")
        os.close(fd)
        text = output.decode("utf-8", "replace")
        self.assertNotIn("Traceback", text)
        self.assertEqual(status, 0, text[-500:])

    def test_pty_at_all_sizes(self):
        self.seed()
        editor = self.home / "editor"
        editor.write_text('#!/bin/sh\necho edited > "$1"\n')
        editor.chmod(0o755)
        down, esc = "\x1bOB", "\x1b"
        # body is the tenth field: nine tabs, Enter opens the editor
        steps = ["\n", "\n", esc, "b", "b", "?", esc, "M", down, "\n", esc, esc, "s", esc,
                 "n", "ğ漢", "\t" * 9, "\n", "\x13", "1", "e", esc]
        for w, h in SIZES:
            with self.subTest(size=(w, h)):
                self.run_pty(w, h, steps)
                adds = [c for c in self.calls() if c["args"][:1] == ["add"]]
                self.assertEqual(len(adds), 1)
                self.assertEqual(adds[0]["body"], "edited\n")
                self.assertIn("ğ漢", adds[0]["args"])


if __name__ == "__main__":
    unittest.main()
