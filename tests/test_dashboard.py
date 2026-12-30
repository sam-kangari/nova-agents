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
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from dash import actions, cards, data, panels, ui  # noqa: E402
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
        self.attrs = [[0] * self.w for _ in range(self.h)]

    def refresh(self):
        pass

    def addstr(self, y, x, text, attr=0):
        assert 0 <= y < self.h and 0 <= x and x + ui.width(text) <= self.w, (y, x, text)
        assert not any(ord(c) < 32 or 127 <= ord(c) < 160 or c == "\u202e" for c in text), repr(text)
        for ch in text:
            self.cells[y][x] = ch
            self.attrs[y][x] = attr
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
        os.environ.pop("ORCH_DASH_MOTION", None)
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
        # reading the agents and options is not a change to the board
        return [c for c in out if c["args"] not in (["agent", "--json"], ["config", "--json"])]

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

    def test_queue_order_respects_priority_order_created_and_id(self):
        self.task("T-0001", "queued", priority=2, created=100.0)
        self.task("T-0002", "queued", priority=2, created=200.0, order=0)
        self.task("T-0003", "queued", priority=2, created=50.0, order=150.0)
        self.task("T-0004", "queued", priority=1, created=300.0)
        self.task("T-0005", "queued", priority=2, created=100.0, order=None)
        app = self.app()
        expected = ["T-0004", "T-0002", "T-0001", "T-0005", "T-0003"]
        self.assertEqual([t["id"] for t in data.groups(app.tasks)[0]], expected)
        self.assertEqual([t["id"] for t in data.columns(app.tasks)[0]], expected)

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

    def test_selected_task_shortcuts_on_all_task_views(self):
        for status in ("review", "blocked", "failed"):
            self.task("T-0001", status)
            hint = "a approve  r send back" if status == "review" else "r queue again"
            for w, h in [(36, 10), (80, 24), (160, 45)]:
                app = self.app(w, h)
                for key in ("3" if status == "review" else "4", "b", "\n"):
                    app.key(key)
                    app.draw()
                    self.assertTrue(app.screen.text().splitlines()[-1].strip().startswith(hint))

    def test_review_hint_and_agent_time(self):
        self.task("T-0001", "review", runs=[{"started": 0, "finished": 720},
                                           {"started": 800, "finished": 830}, {"started": 900}])
        app = self.app()
        app.key("3")
        app.draw()
        self.assertIn("Enter to read the result", app.screen.text())
        narrow = self.app(36, 10)
        narrow.key("3")
        narrow.draw()
        self.assertNotIn("Enter to read the result", narrow.screen.text())
        app.key("\n")
        app.draw()
        self.assertIn("Time  12m 30s in 2 runs", app.screen.text())
        app.key("s")
        app.draw()
        self.assertIn("Total agent time  1m 30s", app.screen.text())
        self.assertEqual(data.task_time(data.normalise({"status": "running", "started": 5}), 50), "45s in 1 run")
        self.assertEqual(data.task_time(data.normalise({}), 50), "0s in 0 runs")

    def test_overview_content(self):
        self.seed()
        app = self.app(100, 30)
        app.draw()
        text = app.screen.text()
        for want in ("NOVA AGENTS", "1/6 done", "2 RUNNING 1", "ARCHITECT · lead", "CODEX · builder",
                     "THROUGHPUT", "T-0001", "COMMS", "TASK", "lead-model", "gpt-x"):
            self.assertIn(want, text)
        self.assertNotIn("PROVIDER", text)
        app.key("c")
        app.draw()
        for want in ("PROVIDER", "ROLE", "ELAPSED", "lead-model", "gpt-x"):
            self.assertIn(want, app.screen.text())
        self.assertNotIn("╭─ CODEX", app.screen.text())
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


STYLES = ("architect", "codex", "gemini", "sonnet", "user", "dim", "title", "border", "ok", "warn",
          "err", "sel", "glint")
SPINNING = set(ui.SPIN)


class CardTests(Board):
    def view(self, w=100, h=30):
        app = self.app(w, h)
        app.canvas.theme.styles = {name: i + 1 for i, name in enumerate(STYLES)}
        app.draw()
        return app

    def style(self, name):
        return STYLES.index(name) + 1

    def settings(self, **value):
        (self.home / "settings.json").write_text(json.dumps(value))

    def log(self, tid, age):
        path = self.home / "state" / "logs" / (tid + ".log")
        path.write_text("output\n")
        os.utime(str(path), (self.clock.value - age, self.clock.value - age))

    def working(self, age=1, **extra):
        self.task("T-0001", "running", title="Settings CLI", model="gpt-x", run_effort="high",
                  started=self.clock.value - 252, **extra)
        self.agent("codex", status="working", task="T-0001")
        self.log("T-0001", age)

    def find(self, app, name):
        """(x, y, width, height) of an agent's card."""
        head = "╭─ " + name.upper()
        for y, cells in enumerate(app.screen.cells):
            line = "".join(c or " " for c in cells)
            x = line.find(head)
            if x >= 0:
                right = line.index("╮", x)
                bottom = next(r for r in range(y + 1, app.screen.h) if app.screen.cells[r][x] == "╰")
                return x, y, right - x + 1, bottom - y + 1
        self.fail("no card for %s in\n%s" % (name, app.screen.text()))

    def card(self, app, name):
        x, y, w, h = self.find(app, name)
        return "\n".join("".join(row[x:x + w]) for row in app.screen.cells[y:y + h])

    def attr_of(self, app, name, text):
        x, y, w, h = self.find(app, name)
        for row in range(y, y + h):
            at = "".join(c or " " for c in app.screen.cells[row][x:x + w]).find(text)
            if at >= 0:
                return app.screen.attrs[row][x + at]
        self.fail("%r is not on the %s card" % (text, name))

    def later(self, app, seconds):
        self.clock.value += seconds
        app.tick()
        app.draw()

    def assert_still(self, app, name):
        before = self.card(app, name)
        self.assertFalse(SPINNING & set(before), before)
        self.assertFalse(app.animating())
        self.later(app, 0.001)
        self.assertEqual(self.card(app, name), before)

    def test_working_card_moves(self):
        self.working()
        app = self.view()
        card = self.card(app, "codex")
        for want in ("CODEX · builder", "WORKING", "hb 0s", "T-0001 Settings CLI", "4m12s", "out 1s",
                     "gpt-x · high", "0/1", "queue 0"):
            self.assertIn(want, card)
        self.assertTrue(SPINNING & set(card))
        self.assertTrue(app.animating())
        wave = card.split("\n")[3]
        self.later(app, 0.25)
        self.assertNotEqual(self.card(app, "codex").split("\n")[3], wave)
        borders = set()
        for _ in range(30):
            self.later(app, 0.1)
            x, y, _, _ = self.find(app, "codex")
            borders.add(app.screen.attrs[y][x])
        self.assertEqual(len(borders), 2)  # the border pulses

    def test_quiet_card_has_a_flat_wave(self):
        self.working(age=130)
        app = self.view()
        card = self.card(app, "codex")
        self.assertIn("▁▁▁ quiet 2m", card)
        self.assertNotIn("out ", card)
        self.assertEqual(self.attr_of(app, "codex", "quiet"), self.style("warn"))
        line = card.split("\n")[3]
        self.later(app, 0.25)
        self.assertEqual(self.card(app, "codex").split("\n")[3], line)
        self.log("T-0001", 0)  # it speaks again
        self.later(app, 0.6)
        self.assertIn("out ", self.card(app, "codex"))

    def test_a_run_without_output_yet(self):
        self.task("T-0001", "running", started=self.clock.value - 10)
        self.agent("codex", status="working", task="T-0001")
        app = self.view()
        self.assertIn("no output", self.card(app, "codex"))
        self.log("T-0001", 500)  # left over from the run before
        self.later(app, 0.6)
        self.assertIn("no output", self.card(app, "codex"))
        self.later(app, 60)
        self.agent("codex", status="working", task="T-0001")
        self.later(app, 0.6)
        self.assertIn("quiet 1m", self.card(app, "codex"))

    def test_architect_needs_no_log(self):
        self.agent("architect", status="reviewing")
        app = self.view()
        card = self.card(app, "architect")
        self.assertTrue(SPINNING & set(card))
        self.assertTrue(set(card.split("\n")[3]) & set(cards.WAVE))
        self.assertNotIn("quiet", card)

    def test_idle_card_is_still(self):
        self.agent("codex", status="idle", note="waiting for tasks")
        app = self.view()
        card = self.card(app, "codex")
        for want in ("● IDLE", "waiting for tasks"):
            self.assertIn(want, card)
        self.assert_still(app, "codex")

    def test_stale_and_offline_cards_are_dim_and_still(self):
        self.task("T-0001", "running")
        self.agent("codex", status="working", task="T-0001", heartbeat=self.clock.value - 200)
        self.log("T-0001", 1)
        app = self.view()
        card = self.card(app, "codex")
        self.assertIn("✖ STALE", card)
        self.assertIn("hb 3m20s", card)
        self.assertFalse(set(card) & set(cards.WAVE))
        self.assertIn("✖ OFFLINE", self.card(app, "gemini"))
        for name, label in (("codex", "STALE"), ("gemini", "OFFLINE")):
            self.assertEqual(self.attr_of(app, name, "✖"), self.style("err"))
            self.assertEqual(self.attr_of(app, name, label), self.style("dim"))
            x, y, _, _ = self.find(app, name)
            self.assertEqual(app.screen.attrs[y][x], self.style("dim"))
        self.assert_still(app, "codex")

    def test_working_without_a_heartbeat_does_not_spin(self):
        self.task("T-0001", "running")
        self.agent("codex", status="working", task="T-0001", heartbeat=0)
        self.agent("gemini", status="working")  # says it works, has no task
        app = self.view()
        self.assert_still(app, "codex")
        self.assert_still(app, "gemini")

    def test_switched_off_card(self):
        self.settings(agents={"gemini": {"enabled": False}, "codex": {"enabled": False}})
        self.agent("gemini", status="idle")
        self.working()
        app = self.view()
        card = self.card(app, "gemini")
        for want in ("○ OFF", "switched off"):
            self.assertIn(want, card)
        self.assertEqual(self.attr_of(app, "gemini", "OFF"), self.style("dim"))
        # a task that was already running is finished, and the card says what comes next
        self.assertIn("CODEX · turning off", self.card(app, "codex"))
        self.assertTrue(SPINNING & set(self.card(app, "codex")))
        app.key("c")
        app.draw()
        self.assertIn("○ off", app.screen.text())

    def test_motion_off_keeps_the_information(self):
        self.working()
        self.agent("architect", status="planning")
        self.settings(dashboard={"motion": False})
        os.environ["ORCH_DASH_MOTION"] = "1"
        app = self.view()
        self.assertFalse(app.motion)
        card = self.card(app, "codex")
        for want in ("● WORKING", "T-0001 Settings CLI", "4m12s", "out 1s", "gpt-x · high", "0/1"):
            self.assertIn(want, card)
        self.assertNotIn("▁▁▁", card)  # still tells apart from a quiet task
        self.assert_still(app, "codex")
        self.assert_still(app, "architect")

    def test_saved_settings_win_over_the_environment(self):
        os.environ["ORCH_DASH_MOTION"] = "0"
        self.assertFalse(self.app().motion)
        self.assertEqual(self.app().agent_view, "cards")
        self.settings(dashboard={"motion": True, "agents": "table"})
        app = self.view()
        self.assertEqual((app.motion, app.agent_view), (True, "table"))
        self.assertIn("PROVIDER", app.screen.text())
        app.key("c")
        app.draw()
        self.assertIn("╭─ CODEX", app.screen.text())
        self.later(app, 1)  # a re-read of the board does not undo the choice
        self.assertEqual(app.agent_view, "cards")

    def test_changed_tasks_flash_for_two_seconds(self):
        self.working()
        self.agent("architect", status="idle")
        app = self.view()
        self.task("T-0001", "review", title="Settings CLI")
        self.agent("codex", status="idle")
        self.later(app, 0.6)
        self.later(app, 0.001)
        for name in ("codex", "architect"):
            self.assertIn("T-0001 review", self.card(app, name))
        self.assertTrue(self.attr_of(app, "codex", "T-0001") & curses.A_REVERSE)
        self.assertTrue(app.animating())
        self.later(app, 2.1)
        for _ in range(60):  # the progress bar finishes its way too
            self.later(app, 1 / 12)
        self.assertNotIn("T-0001", self.card(app, "codex"))
        self.assertFalse(app.animating())

    def test_nothing_flashes_with_motion_off(self):
        self.task("T-0001")
        app = self.view()
        app.key("m")
        self.task("T-0001", "review")
        self.later(app, 0.6)
        self.assertNotIn("T-0001 review", self.card(app, "codex"))
        self.assertFalse(any(a & curses.A_REVERSE for row in app.screen.attrs for a in row))

    def test_progress_bar_eases_to_its_new_value(self):
        self.task("T-0001", "queued")
        self.agent("codex", status="idle")
        app = self.view()

        def filled():
            return self.card(app, "codex").split("\n")[5].count("■")

        self.assertEqual(filled(), 0)
        self.task("T-0001", "done", finished=self.clock.value)
        self.later(app, 0.6)
        seen = [filled()]
        while app.animating() and len(seen) < 60:
            self.later(app, 1 / 12)
            seen.append(filled())
        self.assertEqual(seen, sorted(seen))
        self.assertGreater(len(set(seen)), 2)
        self.assertEqual(self.card(app, "codex").split("\n")[5].count("·"), 0)
        self.assertLess(len(seen), 60)

    def test_added_agents_get_a_card_and_a_stable_colour(self):
        self.settings(agents={"scout": {"type": "ollama", "enabled": True, "role": "tester"},
                              "../x": {"type": "custom"}, "odd": {"type": "nope"}, "any": {"type": "codex"}})
        self.agent("scout", status="idle", model="small-model")
        self.task("T-0001", to="scout")
        app = self.view(140, 40)
        card = self.card(app, "scout")
        for want in ("SCOUT · tester", "IDLE", "small-model", "queue 1"):
            self.assertIn(want, card)
        self.assertEqual([r["name"] for r in app.rows()], ["architect", "codex", "gemini", "sonnet", "scout"])
        self.assertEqual(data.reason(app.by_id["T-0001"], app.by_id, app.agents, app.now), "ready")
        self.assertEqual(panels.who("scout"), panels.who("scout"))
        self.assertRegex(panels.who("scout"), r"^agent[0-5]$")
        self.assertEqual((panels.who("user"), panels.who("any"), panels.who("?")), ("user",) * 3)
        self.settings(agents="broken")
        self.later(app, 0.6)
        self.assertEqual(len(app.rows()), 4)

    def test_plan_wraps_then_shortens_then_gives_up(self):
        self.assertEqual(cards.plan(4, 100, 14), (4, 1, 7))
        self.assertEqual(cards.plan(8, 100, 14), (4, 2, 7))
        self.assertEqual(cards.plan(8, 100, 12), (4, 2, 6))
        self.assertEqual(cards.plan(8, 100, 10), (4, 2, 5))
        self.assertIsNone(cards.plan(8, 100, 9))
        self.assertEqual(cards.plan(2, 44, 5), (2, 1, 5))
        self.assertIsNone(cards.plan(8, 44, 40))

    def test_layouts(self):
        added = {"agent-number-%d" % i: {"type": "codex"} for i in range(5)}
        self.settings(agents=added)
        self.working()
        self.task("T-0002", "review", to="gemini")
        everyone = [r["name"] for r in self.app().rows()]
        self.assertEqual(len(everyone), 9)
        # (width, height, cards) -> (cards per row, card height); None is the table
        expected = {(44, 12, 2): (2, 5), (44, 12, 4): None, (44, 12, 8): None, (44, 12, 9): None,
                    (80, 24, 2): (2, 7), (80, 24, 4): (4, 7), (80, 24, 8): (4, 7), (80, 24, 9): None,
                    (100, 30, 2): (2, 7), (100, 30, 4): (4, 7), (100, 30, 8): (4, 7), (100, 30, 9): (5, 7),
                    (200, 50, 2): (2, 7), (200, 50, 4): (4, 7), (200, 50, 8): (8, 7), (200, 50, 9): (9, 7)}
        for (w, h, count), layout in expected.items():
            with self.subTest(size=(w, h), agents=count):
                app = self.app(w, h)
                rows = app.rows()[:count]
                app.rows = lambda rows=rows: rows
                app.draw()
                text = app.screen.text()
                lines = text.split("\n")
                self.assertIn("RUNNING  1", text)  # the task list is always there
                self.assertTrue(any(line.startswith(" T-0001") for line in lines), text)
                self.assertIn("q quit", lines[-1])
                if layout is None:
                    self.assertNotIn("╭─ ARCHITECT", text)
                    self.assertIn("architect", text)
                    continue
                per_row, height = layout
                boxes = [self.find(app, name[:8]) for name in everyone[:4][:count]]
                self.assertEqual({box[3] for box in boxes}, {height})
                corners = [line.count("╭─ ") for line in lines if "╭─ ARCHITECT" in line]
                self.assertEqual(corners, [per_row])
                total = sum(line.count("╭─ ") for line in lines if "COMMS" not in line)
                self.assertEqual(total, count)

    def test_board_uses_the_cards_when_there_is_room(self):
        self.working()
        for w, h, shown in ((100, 30, True), (80, 24, True), (44, 12, False), (80, 18, False)):
            with self.subTest(size=(w, h)):
                app = self.app(w, h)
                app.key("b")
                app.draw()
                text = app.screen.text()
                self.assertEqual("╭─ CODEX" in text, shown, text)
                self.assertIn("RUNNING 1", text)
        app = self.app(100, 30)
        self.press(app, "b", "c")
        app.draw()
        self.assertIn("╭─ CODEX · builder", app.screen.text())  # the small strip
        self.assertNotIn("■", app.screen.text())

    def test_asking_for_cards_in_a_small_window_says_why(self):
        app = self.app(44, 12)
        self.press(app, "c", "c")
        app.draw()
        self.assertIn("cards do not fit", app.screen.text())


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

    def test_review_r_requires_a_note_and_issues_requeue_directly(self):
        self.task("T-0001", "review")
        app = self.app()
        self.press(app, "3", "b", "\n", "r", "\n")
        self.assertIsNotNone(app.modal)
        self.assertEqual(self.args(), [])
        self.type(app, "fix it")
        app.key("\n")
        self.assertEqual(self.args(), [["reject", "T-0001", "--note", "fix it"]])
        for status in ("blocked", "failed"):
            self.task("T-0001", status)
            app = self.app()
            self.press(app, "4", "r")
            self.assertEqual(self.args(), [["requeue", "T-0001"]])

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


class SettingsTests(Board):
    """The settings screen, driven by keys against the real orch in a temporary home."""

    def setUp(self):
        super().setUp()
        shutil.copy2(str(ROOT / "bin" / "orch"), str(self.home / "bin" / "orch"))
        for name in list(os.environ):
            if name.startswith("ORCH_") or name.endswith(("_CMD", "_HOST", "_EFFORT_MAP")) or "_MODEL" in name:
                del os.environ[name]
        (self.home / "config.sh").write_text("CODEX_MODEL_LOW=small\nCODEX_MODEL_MEDIUM=mid\n"
                                             "CODEX_MODEL_HIGH=big\n")
        fake = self.home / "path"
        fake.mkdir()
        for name in ("codex", "agy", "claude", "my-agent"):
            (fake / name).write_text("#!/bin/sh\nexit 97\n")
            (fake / name).chmod(0o755)
        os.environ["PATH"] = "%s%s%s" % (fake, os.pathsep, os.environ.get("PATH", ""))
        os.environ["no_proxy"] = "127.0.0.1,localhost"

    def saved(self):
        return json.loads((self.home / "settings.json").read_text())

    def listed(self):
        app = actions.Orch(self.home)
        ok, text = app(["agent", "--json"])
        self.assertTrue(ok, text)
        return {a["id"]: a for a in json.loads(text)}

    def open(self, w=100, h=30):
        app = self.app(w, h)
        app.key("S")
        app.draw()
        return app

    def go(self, app, target):
        """Walk the cursor to an agent or option with the arrow keys."""
        for _ in range(20):
            self.press(app, curses.KEY_UP)
        for _ in range(20):
            app.draw()
            if app.setting[1] == target:
                return
            self.press(app, curses.KEY_DOWN)
        self.fail("no row " + target)

    def fill(self, app, *steps):
        """A str is typed over the field, an int steps a choice; each ends on the next field."""
        for step in steps:
            if isinstance(step, int):
                self.press(app, *[curses.KEY_RIGHT if step > 0 else curses.KEY_LEFT] * abs(step))
            elif step is not None:
                self.press(app, "\x15")
                self.type(app, step)
            self.press(app, "\t")

    def add(self, app, name, kind, model="", command=None, role=None):
        self.press(app, "A")
        choices = data.ADDED_TYPES
        self.fill(app, name, choices.index(kind) - choices.index("ollama"), model)
        if command is not None:
            self.fill(app, command)
        if role is not None:
            self.fill(app, role)
        self.press(app, "\x13")

    def screen(self, app):
        app.draw()
        return app.screen.text()

    def test_lists_agents_models_and_options(self):
        app = self.open()
        text = self.screen(app)
        for want in ("settings", "AGENTS", "3 of 3 on", "codex", "gemini", "sonnet", "claude", "agy",
                     "small, mid, big", "DASHBOARD", "motion", "agents view", "cards", "WORKERS", "poll",
                     "4 s", "timeout", "45 min", "needs nova-agents restart", "A add", "D remove"):
            self.assertIn(want, text)
        self.press(app, "\x1b")
        self.assertEqual(app.view, "overview")
        self.assertIn("S settings", self.screen(app))
        self.press(app, "?")
        self.assertIn("agents, motion and workers", self.screen(app))

    def test_live_panes_need_no_restart(self):
        for name in ("codex", "gemini"):
            self.agent(name, status="idle")
        self.agent("sonnet", status="offline", note="worker stopped")
        app = self.open()
        lines = {l.split("on ", 1)[1].split()[0]: l for l in self.screen(app).split("\n") if "● on " in l}
        self.assertNotIn("restart", lines["codex"])
        self.assertNotIn("restart", lines["gemini"])
        self.assertIn("needs nova-agents restart", lines["sonnet"])

    def test_narrow_screen_still_says_restart_is_needed(self):
        app = self.open(44, 12)
        self.go(app, "motion")
        self.assertIn("needs nova-agents restart", self.screen(app))

    def test_space_switches_an_agent_off_and_on(self):
        app = self.open()
        self.go(app, "gemini")
        self.press(app, " ")
        self.assertFalse(self.listed()["gemini"]["enabled"])
        self.assertIn("○ off gemini", self.screen(app))
        self.assertIn("gemini switched off", self.screen(app))
        self.press(app, " ")
        self.assertTrue(self.listed()["gemini"]["enabled"])
        self.assertIn("gemini switched on, needs nova-agents restart", self.screen(app))

    def test_add_edit_and_remove_an_ollama_agent(self):
        app = self.open()
        self.add(app, "local", "ollama")
        self.assertIsNotNone(app.modal)
        self.assertIn("model is required for ollama", self.screen(app))
        self.press(app, "\x1b")
        self.add(app, "local", "ollama", "qwen:7b", role="tester")
        self.assertIsNone(app.modal, app.modal and app.modal.error)
        agent = self.listed()["local"]
        self.assertEqual((agent["type"], agent["role"], agent["enabled"]), ("ollama", "tester", True))
        self.assertEqual(app.setting, ("agent", "local"))
        self.assertIn("qwen:7b", self.screen(app))
        # it is everywhere without a restart of the dashboard
        self.press(app, "\x1b")
        self.assertIn("LOCAL · tester", self.screen(app))
        self.press(app, "n")
        self.assertIn("local", app.modal["to"].choices)
        self.press(app, "\x1b", "M")
        self.assertIn("local", self.screen(app))
        self.press(app, "\x1b", "s")
        self.assertIn("local", self.screen(app))
        self.press(app, "\x1b", "S")

        self.go(app, "local")
        self.press(app, "\n")  # type, role, low, medium, high
        self.fill(app, None, "reviewer", None, None, "qwen:32b")
        self.press(app, "\x13")
        self.assertIsNone(app.modal, app.modal and app.modal.error)
        self.assertEqual(self.listed()["local"]["role"], "reviewer")
        self.assertEqual(self.saved()["lanes"]["local"]["high"]["model"], "qwen:32b")
        self.assertIn("qwen:7b, qwen:32b", self.screen(app))

        self.press(app, "D")
        self.assertIn("Remove the agent local?", self.screen(app))
        self.press(app, "n")
        self.assertIn("local", self.listed())
        self.press(app, "D", "y")
        self.assertNotIn("local", self.listed())
        self.assertNotIn("local", app.lanes)
        self.assertNotIn("qwen", self.screen(app))

    def test_add_and_edit_a_custom_agent(self):
        app = self.open()
        self.add(app, "mine", "custom", command="")
        self.assertIn("a custom agent needs a command", self.screen(app))
        self.press(app, "\x1b")
        self.add(app, "mine", "custom", command="-x {model}")
        self.assertIn("model is required", self.screen(app))
        self.press(app, "\x1b")
        self.add(app, "mine", "custom", command="my-agent --go; touch nope")
        self.assertIsNone(app.modal, app.modal and app.modal.error)
        self.assertEqual(self.listed()["mine"]["command"], "my-agent --go; touch nope")
        self.assertFalse((self.home / "nope").exists())
        self.go(app, "mine")
        self.press(app, "\n")  # type, role, command, models
        self.fill(app, None, None, "-my-agent run")
        self.press(app, "\x13")
        self.assertEqual(self.listed()["mine"]["command"], "-my-agent run")
        # to another type: the command row goes away and the saved models are checked
        self.press(app, "\n")
        self.press(app, curses.KEY_LEFT)  # custom -> lmstudio
        self.assertNotIn("command", [f.key for f in app.modal.fields])
        self.press(app, "\x13")
        self.assertIn("model is required for lmstudio", self.screen(app))
        self.fill(app, None, None, "m1", "m1", "m1")
        self.press(app, "\x13")
        self.assertIsNone(app.modal, app.modal and app.modal.error)
        self.assertEqual(self.listed()["mine"]["type"], "lmstudio")

    def test_edit_built_in_models(self):
        app = self.open()
        self.go(app, "codex")
        self.press(app, "\n")
        self.assertEqual([f.key for f in app.modal.fields], ["low", "medium", "high"])
        self.fill(app, "tiny")
        self.press(app, "\x13")
        self.assertIn("tiny, mid, big", self.screen(app))
        self.press(app, "\n")
        self.fill(app, "")
        self.press(app, "\x13")
        self.assertIn("small, mid, big", self.screen(app))
        self.press(app, "D")
        self.assertIn("codex is built in", self.screen(app))
        self.assertIsNone(app.modal)

    def test_orch_refusals_are_shown(self):
        app = self.open(44, 12)
        self.add(app, "codex", "claude")
        self.assertIsNotNone(app.modal)
        self.assertIn("reserved agent id", " ".join(self.screen(app).replace("│", " ").split()))
        self.press(app, "\x1b")
        self.add(app, "extra", "claude")
        self.task("T-0001", to="extra")
        self.go(app, "extra")
        self.press(app, "D", "y")
        text = " ".join(self.screen(app).split())
        self.assertIn("agent has queued, blocked, or running tasks", text)
        self.assertIn("extra", self.listed())

    def test_test_shows_each_check_and_does_not_block(self):
        release = threading.Event()

        class Tags(BaseHTTPRequestHandler):
            def do_GET(self):
                release.wait(5)
                body = json.dumps({"models": [{"name": "have:latest"}]}).encode()
                self.send_response(200)
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        try:
            server = ThreadingHTTPServer(("127.0.0.1", 0), Tags)
        except PermissionError:
            self.skipTest("sandbox blocks binding a local HTTP server")
        threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.addCleanup(release.set)
        os.environ["OLLAMA_HOST"] = "127.0.0.1:%d" % server.server_port
        app = self.open()
        self.add(app, "local", "ollama", "have")
        self.go(app, "local")
        self.press(app, "t")
        self.assertIn("checking", self.screen(app))
        self.press(app, "\x1b")  # the screen still answers while the test runs
        self.press(app, curses.KEY_UP)
        self.assertEqual(app.setting, ("agent", "sonnet"))
        self.assertIn("checking", self.screen(app))
        self.press(app, curses.KEY_DOWN, "t")
        release.set()
        app.tests["local"]["thread"].join(10)
        text = self.screen(app)
        for want in ("✔ binary", "✔ server", "✔ model.low: low: have", "all checks passed"):
            self.assertIn(want, text)
        self.press(app, "\x1b")
        self.assertIn("test ok", self.screen(app))

    def test_a_failed_test_says_what_is_wrong(self):
        app = self.open(44, 12)
        self.add(app, "mine", "custom", command="no-such-binary-here")
        self.go(app, "mine")
        self.press(app, "t")
        app.tests["mine"]["thread"].join(10)
        text = self.screen(app)
        self.assertIn("✖ binary", text)
        self.assertIn("not ready", text)

    def test_motion_view_poll_and_timeout_persist(self):
        app = self.open()
        self.go(app, "motion")
        self.press(app, " ")
        self.go(app, "view")
        self.press(app, "\n")
        self.go(app, "poll")
        self.press(app, "\n", "\x15", "9", "\n")
        self.go(app, "timeout")
        self.press(app, "\n", "\x15", "0", "\n")
        self.assertEqual(self.saved()["dashboard"], {"motion": False, "agents": "table"})
        self.assertEqual(self.saved()["worker"], {"poll": 9, "timeout_min": 0})
        self.assertIn("no limit", self.screen(app))
        again = self.open()
        self.assertEqual((again.motion, again.agent_view), (False, "table"))
        self.assertIn("9 s", self.screen(again))
        self.press(again, "m", "c")  # the keys save the same way
        self.assertEqual(self.saved()["dashboard"], {"motion": True, "agents": "cards"})
        self.go(again, "poll")
        self.press(again, "\n", "\x15", "9", "9", "\n")
        self.assertIn("invalid value for worker.poll", self.screen(again))
        self.press(again, "\x15", "\n")  # empty goes back to the default
        self.assertNotIn("poll", self.saved()["worker"])
        self.assertIn("4 s", self.screen(again))

    def test_changes_made_elsewhere_appear(self):
        app = self.open()
        orch = actions.Orch(self.home)
        for args in (["agent", "add", "late", "--type", "claude"], ["config", "dashboard.motion", "off"]):
            ok, text = orch(args)
            self.assertTrue(ok, text)
        self.clock.value += 1
        app.tick()
        self.assertFalse(app.motion)
        self.assertIn("late", self.screen(app))
        self.assertIn("late", app.models["lanes"])

    def test_registry_agrees_with_orch(self):
        (self.home / "config.sh").write_text('ORCH_WORKERS="codex sonnet"\n')
        app = self.open()
        self.assertEqual({n: (a["type"], a["enabled"]) for n, a in app.registry.items()},
                         {n: (a["type"], a["enabled"]) for n, a in self.listed().items()})
        self.assertFalse(app.registry["gemini"]["enabled"])

    def test_eight_agents_at_every_size(self):
        app = self.open()
        for i in range(5):
            self.add(app, "agent-number-%d" % i, "codex")
        self.assertEqual(len(app.lanes), 8)
        for w, h in SIZES + [(36, 10), (66, 16), (90, 22)]:
            app = self.open(w, h)
            for target in app.lanes + ["motion", "view", "poll", "timeout", "codex"]:
                with self.subTest(size=(w, h), row=target):
                    self.go(app, target)
                    lines = self.screen(app).split("\n")
                    want = "agents view" if target == "view" else target[:8]
                    self.assertTrue(any(l.startswith("› ") and want in l for l in lines), "\n".join(lines))
            self.press(app, "A")
            app.draw()
            self.press(app, "\x1b", "t")
            app.tests["codex"]["thread"].join(10)
            app.draw()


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
        steps = ["c", "c", "\n", "\n", esc, "b", "b", "?", esc, "M", down, "\n", esc, esc, "s", esc,
                 "S", down, "A", esc, esc,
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
