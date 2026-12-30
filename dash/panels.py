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


def step_bar(step, size):
    full = min(size - 1, round(data.step_fraction(step) * size))  # never full while it runs
    return "■" * full + "·" * (size - full)


def step_parts(step, room, longest=6):
    """(bar, text) for room cells. The text is shortened, then dropped, before the bar."""
    if room < 3:
        return "", ""
    size = max(3, min(longest, room // 3))
    space = room - size - 1
    count = "%d/%d" % (step["step"], step["total"])
    short, full = "step " + count, ui.one_line(data.step_label(step))
    if ui.width(full) <= space:
        text = full
    elif space >= len(short) + 4 and full != short:
        text = ui.clip(full, space)
    elif space >= len(short):
        text = short
    elif space >= len(count):
        text = count
    else:
        return step_bar(step, min(room, longest)), ""
    return step_bar(step, size), text


def step_lines(step, inner):
    """The bar and the whole step text, wrapped."""
    size = max(3, min(20, inner // 3))
    return ui.wrap(step_bar(step, size) + " " + ui.one_line(data.step_label(step)), inner)


def meta_lines(app, task, inner):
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
    return [(line, "dim") for item in meta for line in ui.wrap(item, inner)]


def head_lines(task, inner):
    rows = [("%s  %s → %s" % (task["id"], task["status"].upper(), task["to"]), who(task["to"]))]
    return rows + [(line, "bold") for line in ui.wrap(task["title"], inner)]


def person(name):
    return "You" if name in ("user", "you") else name or "someone"


def entry_head(app, entry):
    """(heading, style) of one part of a conversation."""
    kind = entry["kind"]
    at = data.stamp(entry["ts"], app.now) if kind != "run" or not entry["live"] else ""
    if kind == "brief":
        parts, style = ["Brief", "from " + person(entry["from"]), at], "title"
    elif kind == "result":
        parts, style = ["Result", at], "ok"
    elif kind == "note":
        parts, style = [entry["label"], person(entry["from"]), at], "warn"
    else:
        outcome = entry["outcome"] if entry["outcome"] in ("failed", "blocked", "cancelled", "requeued") else ""
        spent = "" if entry["seconds"] is None else data.duration(entry["seconds"], spaced=True)
        parts = ["Run %d" % entry["number"], entry["agent"],
                 ", ".join(x for x in (entry["model"], entry["effort"]) if x),
                 spent, "working" if entry["live"] else outcome, at]
        style = who(entry["agent"] or "user")
    return ui.one_line(" · ".join(p for p in parts if p)), style


def conversation_lines(app, task, inner):
    """(text, style) rows of the full view: facts, then everything said, then where it stands."""
    rows = head_lines(task, inner) + meta_lines(app, task, inner)

    def part(head, style, text, text_style=0):
        rows.append(("", 0))
        rows.extend((line, style) for line in ui.wrap(head, inner))
        rows.extend(("  " + line, text_style) for line in ui.wrap(text.strip("\n"), inner - 2))

    for entry in data.conversation(task, app.events, app.now):
        head, style = entry_head(app, entry)
        text, text_style = entry["text"], 0
        if not text.strip():
            empty = {"brief": "(no brief)", "run": "(no saved result)"}.get(entry["kind"], "(empty)")
            text, text_style = "no result yet" if entry.get("live") else empty, "dim"
        part(head, style, text, text_style)
    reason = data.stop_reason(task, app.events)
    state = data.reason(task, app.by_id, app.agents, app.now, app.registry)
    if reason:
        state = "cancelled: " + reason
    elif task["status"] == "queued":
        state = "queued, " + state
    part("Now", "title", state, "err" if task["status"] in ("failed", "blocked") else 0)
    step = data.task_step(task)
    if step:
        rows.extend(("  " + line, "title") for line in step_lines(step, inner - 2))
    return rows


def detail_lines(app, task, inner):
    """(text, style) rows describing one task."""
    rows = head_lines(task, inner)
    step = data.task_step(task)
    if step:
        rows += [(line, "title") for line in step_lines(step, inner)]
    rows += meta_lines(app, task, inner)
    rows += [(line, "dim") for line in ui.wrap(data.reason(task, app.by_id, app.agents, app.now, app.registry), inner)]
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
        rows = (conversation_lines if full else detail_lines)(app, task, inner)
        if full:
            app.scroll = min(app.scroll, max(0, len(rows) - room))
            rows = rows[app.scroll:]
    for row, (text, style) in enumerate(rows[:room], y + 1):
        canvas.put(row, x + 2, text, style, inner)


def task_footer(app, *choices):
    status = (app.selected() or {}).get("status")
    keys = []
    if status == "review":
        keys.append("a approve  r send back")
    elif status in ("blocked", "failed", "cancelled"):
        keys.append("r queue again")
    if status in data.CONTINUABLE:
        keys.append("C continue")
    if app.in_history() and not app.inspect:
        keys.append("Esc clear filter" if app.query else "/ filter")
    footer(app, *choices, prefix=" " + "  ".join(keys) if keys else "")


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
