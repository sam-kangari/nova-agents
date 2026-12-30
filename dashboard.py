#!/usr/bin/env python3
"""
Nova Agents dashboard: a terminal view of the agent board that you can act from.

The overview shows progress, task groups, a card for each agent, throughput, tasks
with the reason they are where they are, the event feed and the selected task. History
(5) lists finished tasks by day, Enter shows a task as a conversation, and C continues
one with a message. Press
c to swap the cards for a table, b for the kanban board, S for the settings (agents,
motion, worker options) and ? for all keys. State is read directly; every change goes
through bin/orch.

Motion and the agent view start from settings.json ("dashboard"). Without a saved
value, ORCH_DASH_MOTION=0 starts without animation.

Stdlib only (curses). Run: python3 dashboard.py
"""
import curses
import locale
import os
import shlex
import signal
import subprocess
import tempfile
from pathlib import Path

from dash.app import App
from dash.ui import Canvas, Theme

HOME = Path(os.environ.get("ORCH_HOME") or Path(__file__).resolve().parent)
FPS = 12  # while something is moving; otherwise the screen is redrawn twice a second


def open_editor(scr, text):
    """Edit text in $VISUAL or $EDITOR. Returns the new text, or None if it failed."""
    editor = os.environ.get("VISUAL") or os.environ.get("EDITOR") or "vi"
    handle, path = tempfile.mkstemp(prefix="nova-task-", suffix=".md")
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as fh:
            fh.write(text)
        curses.def_prog_mode()
        curses.endwin()
        # Ctrl-C belongs to the editor while it has the terminal
        previous = signal.signal(signal.SIGINT, signal.SIG_IGN)
        try:
            code = subprocess.call(shlex.split(editor) + [path],
                                   preexec_fn=lambda: signal.signal(signal.SIGINT, signal.SIG_DFL))
        except (OSError, ValueError):
            code = 1
        finally:
            signal.signal(signal.SIGINT, previous)
            curses.reset_prog_mode()
            scr.clearok(True)
            scr.refresh()
        if code:
            return None
        with open(path, encoding="utf-8", errors="replace") as fh:
            return fh.read()
    finally:
        os.unlink(path)


def read_key(scr):
    try:
        return scr.get_wch()
    except curses.error:  # timed out
        return None


def run(scr):
    curses.raw()  # so Ctrl-S reaches us instead of pausing the terminal
    try:
        curses.curs_set(0)
    except curses.error:
        pass
    app = App(Canvas(scr, Theme(colors=curses.has_colors())), HOME,
              edit_text=lambda text: open_editor(scr, text))
    while not app.quit:
        app.tick()
        app.draw()
        scr.timeout(1000 // FPS if app.animating() else 500)
        key = read_key(scr)
        if key is None:
            continue
        app.key(key)
        # take a burst of typing or a paste into a form or filter in one go
        scr.timeout(0)
        while (app.modal or app.filtering) and not app.quit:
            key = read_key(scr)
            if key is None:
                break
            app.key(key)


def main():
    try:
        locale.setlocale(locale.LC_ALL, "")
    except locale.Error:
        pass
    env = dict(os.environ, ORCH_HOME=str(HOME))
    try:
        subprocess.run([str(HOME / "bin" / "orch"), "init"], capture_output=True, env=env, timeout=15)
    except (OSError, subprocess.SubprocessError):
        pass  # the screen still works read only, and actions will report the problem
    os.environ.setdefault("ESCDELAY", "25")
    try:
        curses.wrapper(run)
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
