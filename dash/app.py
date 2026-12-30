"""Dashboard state: what is selected, which screen is open and what each key does."""
import curses
import os
import time

from . import actions, board, cards, data, overview, screens, settings, ui
from .forms import BACKSPACE, ENTER, ESC

SETTLE = 0.5  # seconds after the selection moves by itself during which actions are ignored
FLASH = 2.0   # seconds a task blinks after its status changes
TASK_KEYS = ("e", "+", "=", "-", "a", "R", "r", "C", "x", "D")
UP, DOWN = (curses.KEY_UP, "k"), (curses.KEY_DOWN, "j")
LEFT, RIGHT = (curses.KEY_LEFT, "h"), (curses.KEY_RIGHT, "l")
MAX_QUERY = 100


class App:
    def __init__(self, canvas, home, orch=None, edit_text=None, clock=time.time):
        self.canvas = canvas
        self.store = data.Store(home)
        self.orch = orch or actions.Orch(home)
        self.edit_text = edit_text
        self.clock = clock
        self.now = clock()
        root = os.environ.get("ORCH_PROJECT_ROOT") or ""
        self.project = ui.one_line(os.path.basename(root.rstrip("/")))
        self.view = "overview"   # overview | board | models | stats | settings | help
        self.back = "overview"
        self.inspect = self.log_view = False
        self.modal = None
        self.tab = 0
        self.col = 1
        self.follow = True
        self.sel_id = None
        self.sel_row = 0
        self.moved_at = 0.0
        self.query = ""          # the History filter
        self.filtering = False   # typing it
        self.scroll = 0
        self.cursor = (0, 0)     # models screen
        self.models, self.stats, self.stats_at = {}, {}, 0.0
        self.removed = []
        self.messages_only = False
        self.motion, self.agent_view = True, "cards"  # until the options are read
        self.config = {}         # the options as last read
        self.registry, self.registry_error = {}, ""  # agents by id, from orch
        self.stamp, self.asked_at = None, 0.0
        self.tests = {}          # agent id -> the latest "orch agent test"
        self.setting, self.setting_at, self.settings_top = None, 0, 0  # settings screen cursor
        self.announce_view = False
        self.moving = False      # set by draw() when something on screen is animating
        self.statuses = None     # task id -> status at the last read
        self.changed = {}        # task id -> when its status changed
        self.shown = {}          # progress bar -> (fraction on screen, when)
        self.output = {}         # running task id -> when its log last grew
        self.settings = {}
        self.flash, self.flash_at, self.flash_error = "", 0.0, False
        self.quit = False
        self.tasks, self.by_id, self.agents, self.events = [], {}, {}, []
        self.loaded_at = 0.0
        self.reload()

    # ------------------------------------------------------ data and selection
    def reload(self):
        self.now = self.clock()
        self.tasks = self.store.tasks()
        self.by_id = {t["id"]: t for t in self.tasks}
        self.settings = self.store.settings()
        actions.refresh(self)
        self.agents = self.store.agents(self.registry)
        self.events = self.store.events()
        self.output = {t["id"]: self.store.log_mtime(t["id"]) for t in self.tasks if t["status"] == "running"}
        self.track()
        self.loaded_at = self.now
        self.sync()

    def track(self):
        """Remember which tasks changed status just now."""
        seen = {t["id"]: t["status"] for t in self.tasks}
        if self.statuses is not None:
            self.changed.update((tid, self.now) for tid, status in seen.items() if self.statuses.get(tid) != status)
        self.changed = {tid: at for tid, at in self.changed.items() if tid in seen and self.now - at < FLASH}
        self.statuses = seen

    def tick(self):
        self.now = self.clock()
        if self.now - self.loaded_at >= 0.5:
            self.reload()
        if self.view == "stats" and self.now - self.stats_at >= 5:
            actions.load_stats(self)

    @property
    def on_board(self):
        return (self.back if self.view in ("models", "stats", "settings", "help") else self.view) == "board"

    def lists(self):
        if self.on_board:
            return data.columns(self.tasks)
        lists = data.groups(self.tasks)
        if self.query.strip():
            keep = self.sel_id if self.inspect else None  # do not pull away what is being read
            lists[data.HISTORY] = [t for t in lists[data.HISTORY]
                                   if t["id"] == keep or data.matches(t, self.query)]
        return lists

    def in_history(self):
        return not self.on_board and self.tab == data.HISTORY

    @property
    def pane(self):
        return self.col if self.on_board else self.tab

    @pane.setter
    def pane(self, value):
        if self.on_board:
            self.col = value
        else:
            self.tab = value

    def sync(self):
        """Keep the selection on the same task id whatever the refresh moved around."""
        lists = self.lists()
        of = data.COLUMN_OF if self.on_board else data.TAB_OF
        auto = self.follow and not (self.on_board or self.inspect or self.modal)
        if auto:
            self.tab = next((i for i in (1, 2, 3, 0, 4) if lists[i]), 0)
        task = self.by_id.get(self.sel_id)
        if task and not auto and all(t["id"] != self.sel_id for t in lists[self.pane]):
            # stay in History when only the filter hides the task
            if not (self.query and self.in_history() and task["status"] in data.PAST):
                self.pane = of[task["status"]]
        rows = lists[self.pane]
        ids = [t["id"] for t in rows]
        if self.sel_id not in ids:
            new = ids[min(self.sel_row, len(ids) - 1)] if ids else None
            if new != self.sel_id:
                if self.inspect:
                    self.inspect = False
                if self.sel_id is not None:
                    self.moved_at = self.now
                self.sel_id = new
        if self.sel_id in ids:
            self.sel_row = ids.index(self.sel_id)

    def selected(self):
        return self.by_id.get(self.sel_id)

    def select(self, tid):
        """Jump to a task the user just made or restored."""
        self.follow = False
        self.sel_id = tid
        self.sync()

    def release(self):
        """The selected task was moved by an action: take its neighbour in this list."""
        lists = self.lists()
        rows = [t["id"] for t in lists[self.pane] if t["id"] != self.sel_id]
        self.sel_id = rows[min(self.sel_row, len(rows) - 1)] if rows else None
        self.follow = False
        self.inspect = False
        self.moved_at = self.now
        self.sync()

    def step_off(self, tid):
        """Before a reload that moves the selected task away: keep this list, take its neighbour."""
        if self.sel_id != tid:
            return
        rows = [t["id"] for t in self.lists()[self.pane] if t["id"] != tid]
        self.sel_id = rows[min(self.sel_row, len(rows) - 1)] if rows else None
        self.follow = self.inspect = False
        self.moved_at = self.now

    def say(self, text, error=False):
        self.flash, self.flash_at, self.flash_error = text, self.clock(), error

    # ------------------------------------------------------ agents and motion
    @property
    def lanes(self):
        return list(self.registry)

    def rows(self):
        return data.agent_rows(self.tasks, self.agents, self.now, lanes=self.registry)

    def card_layout(self, count, w, room):
        """Where the agent cards go, or None for the table."""
        layout = cards.plan(count, w, room) if self.agent_view == "cards" else None
        if self.announce_view and self.agent_view == "cards" and not layout:
            self.say("cards do not fit this window, showing the table")
        self.announce_view = False
        return layout

    def blink(self, tid):
        """None unless the task just changed; then whether to highlight it now."""
        at = self.changed.get(tid)
        if not self.motion or at is None or self.now - at >= FLASH:
            return None
        self.moving = True
        return int((self.now - at) * 5) % 2 == 0

    def ease(self, key, target, still=False):
        """The fraction to draw for a progress bar on its way to target."""
        value, at = self.shown.get(key, (target, self.now))
        if still or not self.motion:
            value = target
        else:
            value += (target - value) * (1 - 0.82 ** (min(0.1, max(0.0, self.now - at)) * 12))
            if abs(target - value) < 0.004:
                value = target
        self.shown[key] = (value, self.now)
        if value != target:
            self.moving = True
        return value

    def animating(self):
        return self.motion and self.moving

    # ------------------------------------------------------ drawing
    def draw(self):
        self.canvas.scr.erase()
        self.moving = False
        h, w = self.canvas.size()
        if h < 10 or w < 36:
            self.canvas.put(0, 0, "Nova Agents", "title")
            self.canvas.put(1, 0, "window too small (%dx%d)" % (w, h), "warn")
            self.canvas.put(2, 0, "q quit", "dim")
        else:
            if self.view == "models":
                screens.draw_models(self)
            elif self.view == "stats":
                screens.draw_stats(self)
            elif self.view == "help":
                screens.draw_help(self)
            elif self.view == "settings":
                settings.draw(self)
            elif self.inspect:
                board.draw_inspect(self)
            elif self.view == "board":
                board.draw(self)
            else:
                overview.draw(self)
            if self.modal:
                self.modal.draw(self)
        self.canvas.scr.refresh()

    # ------------------------------------------------------ keys
    def key(self, key):
        """key is a str for characters and an int for special keys."""
        self.now = self.clock()
        if key == curses.KEY_RESIZE:
            return
        if self.modal:
            modal = self.modal
            if modal.key(key) and self.modal is modal:
                self.modal = None
                self.sync()
            return
        if self.filtering:
            self.filter_key(key)
            return
        if key in ("q", "Q", "\x03"):
            self.quit = True
        elif key == "m":
            self.toggle_motion()
        elif key == "c":
            self.toggle_cards()
        elif key == "?":
            self.open("help")
        elif key == "M":
            self.open("models")
        elif key == "s":
            self.open("stats")
        elif key == "S":
            self.open("settings")
        elif self.view == "help":
            if key == ESC:
                self.close()
            elif key in UP:
                self.scroll = max(0, self.scroll - 1)
            elif key in DOWN:
                self.scroll += 1
        elif self.view == "stats":
            if key == ESC:
                self.close()
            elif key == "r":
                actions.load_stats(self)
        elif self.view == "models":
            self.models_key(key)
        elif self.view == "settings":
            settings.key(self, key)
        else:
            self.tasks_key(key)

    def toggle_motion(self):
        self.motion = not self.motion
        value = "on" if self.motion else "off"
        actions.save_choice(self, "dashboard.motion", value, "motion " + value)

    def toggle_cards(self):
        self.agent_view = "table" if self.agent_view == "cards" else "cards"
        self.announce_view = True
        actions.save_choice(self, "dashboard.agents", self.agent_view, "agents: " + self.agent_view)

    def open(self, view):
        if self.view == view:
            self.close()
            return
        if self.view in ("overview", "board"):
            self.back = self.view
        self.view, self.scroll = view, 0
        if view == "models":
            self.cursor = (0, 0)
            actions.load_models(self)
        elif view == "stats":
            actions.load_stats(self)
        elif view == "settings":
            settings.enter(self)

    def close(self):
        self.view, self.scroll = self.back, 0
        self.sync()

    def models_key(self, key):
        row, col = self.cursor
        lanes = self.lanes
        row = min(row, len(lanes))
        if key == ESC:
            self.close()
        elif key in UP:
            row = max(0, row - 1)
        elif key in DOWN:
            row = min(len(lanes), row + 1)
        elif key in LEFT:
            col = max(0, col - 1)
        elif key in RIGHT or key == "\t":
            col = min(len(screens.EFFORTS) - 1, col + 1)
        elif key == "r":
            actions.load_models(self)
        elif key in ENTER or key == "e":
            if row == 0:
                actions.edit_architect(self)
            else:
                actions.edit_cell(self, lanes[row - 1], screens.EFFORTS[col])
        elif key in ("d", curses.KEY_DC):
            if row == 0:
                actions.reset_models(self)
            else:
                actions.reset_models(self, lanes[row - 1], screens.EFFORTS[col])
        self.cursor = (row, col)

    def move(self, step):
        ids = [t["id"] for t in self.lists()[self.pane]]
        if not ids:
            return
        at = ids.index(self.sel_id) if self.sel_id in ids else 0
        self.follow = False
        self.sel_row = max(0, min(len(ids) - 1, at + step))
        self.sel_id = ids[self.sel_row]
        self.moved_at = 0.0

    def show_pane(self, index):
        self.follow = False
        self.pane = index
        ids = [t["id"] for t in self.lists()[index]]
        self.sel_row = min(self.sel_row, max(0, len(ids) - 1))
        self.sel_id = ids[self.sel_row] if ids else None
        self.moved_at = 0.0

    def filter_key(self, key):
        """Keys while the History filter is being typed."""
        query = self.query
        if key in ENTER:
            self.filtering = False
        elif key in (ESC, "\x03"):
            self.filtering, query = False, ""
        elif key == curses.KEY_UP:
            self.move(-1)
        elif key == curses.KEY_DOWN:
            self.move(1)
        elif key in BACKSPACE:
            query = query[:-1]
        elif key == "\x15":  # Ctrl-U
            query = ""
        elif isinstance(key, str) and key.isprintable():
            query = (query + key)[:MAX_QUERY]
        if query != self.query:
            self.set_query(query)

    def set_query(self, query):
        self.query, self.sel_row = query, 0
        self.sync()
        self.moved_at = 0.0  # the person moved it, so actions need not wait

    def tasks_key(self, key):
        panes = len(self.lists())
        if key in ENTER:
            if self.inspect:
                self.log_view = not self.log_view
                self.scroll = 0
            elif self.selected():
                self.inspect, self.log_view, self.scroll = True, False, 0
        elif key == ESC:
            if self.inspect:
                self.inspect = False
                self.sync()
            elif self.query and self.in_history():
                self.set_query("")
        elif key == "/" and not self.inspect:
            if self.in_history():
                self.filtering, self.follow = True, False
            else:
                self.say("/ filters History: press %s5 first" % ("b, then " if self.on_board else ""))
        elif self.inspect and key in (curses.KEY_HOME, curses.KEY_END):
            # the log is anchored at the bottom, the conversation at the top
            self.scroll = 0 if (key == curses.KEY_END) == self.log_view else 10 ** 6
        elif self.inspect and (key in UP or key in DOWN or key in (curses.KEY_PPAGE, curses.KEY_NPAGE)):
            step = 10 if key in (curses.KEY_PPAGE, curses.KEY_NPAGE) else 1
            older = key in UP or key == curses.KEY_PPAGE
            # the log is anchored at the bottom, the task text at the top
            self.scroll = max(0, self.scroll + (step if older == self.log_view else -step))
        elif key in UP:
            self.move(-1)
        elif key in DOWN:
            self.move(1)
        elif not self.inspect and (key in LEFT or key == curses.KEY_BTAB):
            self.show_pane((self.pane - 1) % panes)
        elif not self.inspect and (key in RIGHT or key == "\t"):
            self.show_pane((self.pane + 1) % panes)
        elif not self.inspect and not self.on_board and key in ("1", "2", "3", "4", "5"):
            self.show_pane(int(key) - 1)
        elif key == "0":
            self.follow, self.inspect = True, False
            self.sync()
        elif key == "b":
            self.view = "overview" if self.view == "board" else "board"
            self.inspect = False
            task = self.selected()
            if task and all(t["id"] != task["id"] for t in self.lists()[self.pane]):
                self.pane = (data.COLUMN_OF if self.on_board else data.TAB_OF)[task["status"]]
            self.sync()
        elif key == "f":
            self.messages_only = not self.messages_only
        elif key == "n":
            actions.new_task(self)
        elif key == "u":
            actions.undo(self)
        elif key in TASK_KEYS:
            self.act(key)

    def act(self, key):
        task = self.selected()
        if not task:
            self.say("no task selected")
            return
        if self.now - self.moved_at < SETTLE:
            self.say("selection just moved to %s, press again" % task["id"])
            return
        self.follow = False  # acting on a task pins the view to it
        if key in ("+", "="):
            actions.step_effort(self, task, 1)
        elif key == "-":
            actions.step_effort(self, task, -1)
        elif key == "r" and task["status"] == "review":
            actions.reject(self, task)
        else:
            {"e": actions.edit_task, "a": actions.approve, "R": actions.reject, "r": actions.requeue,
             "C": actions.follow_up, "x": actions.cancel, "D": actions.remove}[key](self, task)
