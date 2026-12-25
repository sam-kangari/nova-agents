"""Panels shared by the overview and the board: feed, detail, footer."""
import curses
import time
import zlib

from . import data, ui

AGENTS_STYLE = ("architect", "codex", "gemini", "sonnet", "user")
EVENT_STYLE = {"msg": "title", "fail": "err", "block": "err", "reject": "warn", "cancel": "warn",
               "approve": "ok", "submit": "ok", "done": "ok"}


def who(name):
    """The colour of a name. Added agents keep the same colour from run to run."""
    if name in AGENTS_STYLE:
        return name
    if name == "any" or not data.AGENT_ID.match(name):
        return "user"
    return "agent%d" % (zlib.crc32(name.encode()) % len(ui.AGENT_PALETTE))


def flash_style(app, style):
    return app.canvas.theme.attr(style) | curses.A_REVERSE | curses.A_BOLD


def effort_style(effort):
    if effort in ("high", "xhigh", "max"):
        return "warn"
    return "ok" if effort in ("low", "medium") else "dim"


def feed(app, y, x, h, w):
    canvas = app.canvas
    if h < 2 or w < 20:
        return
    title = "COMMS · " + ("messages" if app.messages_only else "all events") + "  [f]"
    canvas.box(y, x, h, w, title)
    events = [e for e in app.events if not app.messages_only or e.get("type") == "msg"]
    for row, e in enumerate(events[-(h - 2):] if h > 2 else [], y + 1):
        fresh = app.motion and app.now - e["ts"] < 3
        stamp = time.strftime("%H:%M", time.localtime(e["ts"]))
        canvas.put(row, x + 1, "▸" if fresh else " ", "ok")
        parts = [(stamp, "dim"), (ui.one_line(e["from"] or "?"), who(e["from"]))]
        if e["to"]:
            parts.append(("→ " + ui.one_line(e["to"]), who(e["to"])))
        kind = str(e.get("type") or "")
        parts.append((kind, EVENT_STYLE.get(kind, "dim")))
        if e.get("task"):
            parts.append((str(e["task"]), "dim"))
        parts.append((ui.one_line(e.get("text") or ""), "bold" if fresh else 0))
        col, end = x + 2, x + w - 1
        for text, style in parts:
            canvas.put(row, col, text, style, end - col)
            col += ui.width(ui.one_line(text)) + 1
            if col >= end:
                break


def detail_lines(app, task, inner):
    """(text, style) rows describing one task."""
    rows = [("%s  %s → %s" % (task["id"], task["status"].upper(), task["to"]), who(task["to"]))]
    rows += [(line, "bold") for line in ui.wrap(task["title"], inner)]
    meta = ["%s · %s effort · priority %s" % (task["model"] or "model set on start", task["effort"], task["priority"])]
    meta.append("Time  " + data.task_time(task, app.now))
    if task["model_override"]:
        meta.append("model override " + task["model_override"])
    if task["cwd"]:
        meta.append("cwd " + task["cwd"])
    if task["deps"]:
        meta.append("deps " + ", ".join(task["deps"]))
    if task["files"]:
        meta.append("files " + ", ".join(task["files"]))
    if task["accept"]:
        meta.append("accept " + task["accept"])
    meta.append(data.reason(task, app.by_id, app.agents, app.now, app.registry))
    for item in meta:
        rows += [(line, "dim") for line in ui.wrap(item, inner)]
    for label, key, style in (("result:", "result", "ok"), ("task:", "body", "title")):
        if task[key]:
            rows += [("", 0), (label, style)]
            rows += [(line, 0) for line in ui.wrap(task[key], inner)]
    if task["notes"]:
        rows.append(("", 0))
        for note in task["notes"][-5:]:
            text = "» %s: %s" % (data.ident(str(note.get("from") or "?")), note.get("text") or "")
            rows += [(line, "warn") for line in ui.wrap(text, inner)]
    return rows


def log_lines(app, task, inner, count):
    out = []
    for raw in data.tail_lines(app.store.log_path(task["id"]), count + app.scroll + 1):
        # a carriage return redraws the line, so only the last version matters
        out += ui.wrap(raw.rstrip("\r").split("\r")[-1], inner)
    while out and not out[-1]:
        out.pop()
    return [(line, 0) for line in out] or [("(no log yet for %s)" % task["id"], "dim")]


def detail(app, y, x, h, w, task, full=False):
    canvas = app.canvas
    if h < 2 or w < 20:
        return
    log = full and app.log_view
    canvas.box(y, x, h, w, ("LIVE LOG " + (task["id"] if task else "")) if log else "TASK")
    if not task:
        canvas.put(y + 1, x + 2, "no task selected", "dim", w - 4)
        return
    inner, room = w - 4, h - 2
    if room < 1:
        return
    if log:
        rows = log_lines(app, task, inner, room)
        app.scroll = min(app.scroll, max(0, len(rows) - room))  # counted from the bottom
        end = len(rows) - app.scroll
        rows = rows[max(0, end - room):end]
    else:
        rows = detail_lines(app, task, inner)
        if full:
            app.scroll = min(app.scroll, max(0, len(rows) - room))
            rows = rows[app.scroll:]
    for row, (text, style) in enumerate(rows[:room], y + 1):
        canvas.put(row, x + 2, text, style, inner)


def task_footer(app, *choices):
    status = (app.selected() or {}).get("status")
    if status == "review":
        prefix = " a approve  r send back"
    elif status in ("blocked", "failed", "cancelled"):
        prefix = " r queue again"
    else:
        prefix = ""
    footer(app, *choices, prefix=prefix)


def footer(app, *choices, prefix=""):
    """Show a recent message, else the longest key hint that fits."""
    canvas = app.canvas
    h, w = canvas.size()
    if app.flash and app.now - app.flash_at < 5:
        canvas.put(h - 1, 0, ui.clip(" " + ui.one_line(app.flash), w - 1), "err" if app.flash_error else "warn")
        return
    if prefix:
        choices = [prefix + " " + c for c in choices] + [prefix]
    hint = next((c for c in choices if ui.width(c) <= w - 1), choices[-1])
    canvas.put(h - 1, 0, hint, "dim")
