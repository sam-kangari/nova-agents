"""The History tab: finished tasks, newest first, under day headings."""
from . import data, panels, ui

OUTCOME_STYLE = {"done": "ok", "failed": "err", "cancelled": "dim"}


def lines(app, tasks):
    """(heading, None) and (None, task) rows. Only tasks can be selected."""
    out, last = [], None
    for task in tasks:
        day = data.day_label(data.ended_at(task), app.now)
        if day != last:
            out.append((day, None))
            last = day
        out.append((None, task))
    return out


def row_text(app, task, w):
    seconds, count = data.spent(task, app.now)
    wide = w >= 76
    spent = data.duration(seconds, spaced=wide) if count else "-"
    agent, outcome, time_w, runs_w = (9, 10, 7, 7) if wide else (6, 9, 6, 3) if w >= 50 else (6, 6, 6, 3)
    runs = ("%d runs" % count if wide else "x%d" % count) if count > 1 else ""
    lead = " %s%s" % (task["id"], "  " if wide else " ")
    tail = " ".join((ui.fit(task["to"], agent), ui.fit(task["status"], outcome),
                     spent.rjust(time_w), ui.fit(runs, runs_w)))
    room = max(1, w - ui.width(lead) - ui.width(tail) - 2)
    return lead + ui.fit(task["title"], room) + " " + tail + " "


def draw(app, y, h, w, rows):
    canvas = app.canvas
    if h <= 0:
        return
    listed = lines(app, rows)
    index = next((i for i, (_, t) in enumerate(listed) if t and t["id"] == app.sel_id), 0)
    start = max(0, index - h + 1)
    shown = listed[start:start + h]
    if h > 1 and shown and shown[0][1]:  # keep the day of the first row in view
        shown[0] = (data.day_label(data.ended_at(shown[0][1]), app.now), None)
    for line, (day, task) in enumerate(shown, y):
        if not task:
            canvas.put(line, 1, day, "title", w - 2)
            continue
        text = row_text(app, task, w)
        if task["id"] == app.sel_id:
            canvas.put(line, 0, text, "sel")
        elif app.blink(task["id"]):
            canvas.put(line, 0, text, panels.flash_style(app, panels.who(task["to"])))
        else:
            canvas.put(line, 0, text, OUTCOME_STYLE.get(task["status"], 0))


def heading(app, shown, total, w):
    """The rule label: how many, and the filter that is on."""
    if not (app.query or app.filtering):
        return "HISTORY  %d%s" % (total, "  ·  AUTO" if app.follow else "  ·  0 follow")
    base = "HISTORY  %d of %d" % (shown, total)
    text = ui.clean(app.query)
    cursor = "_" if app.filtering else ""
    lead = "  ·  filter: "
    if w - len(base) - len(lead) < 16:
        lead = "  /"
    room = max(1, w - len(base) - len(lead) - len(cursor) - 4)
    while ui.width(text) > room:  # the end of a long filter is what is being typed
        text = text[1:]
    return base + lead + text + cursor
