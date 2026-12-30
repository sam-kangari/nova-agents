"""The default view: progress, tabs, agents, throughput, task table, feed and detail."""
import time

from . import cards, data, history, panels, ui

NARROW_TABS = ("WAIT", "RUN", "REV", "ERR", "PAST")
TAB_STYLE = ("warn", "title", "architect", "err", "ok")


def title_bar(app, w, rows):
    canvas = app.canvas
    lead = rows[0]
    state = data.team_state(rows, app.tasks)
    clock = time.strftime("%H:%M:%S", time.localtime(app.now))
    canvas.put(0, 1, "NOVA AGENTS", "title")
    right = "● " + (state.upper() if w >= 60 else state[:4].upper())
    tail = right + ("  " + clock if w >= 56 else "")
    x = w - ui.width(tail) - 1
    label = "architect " + lead["provider"] if w >= 60 else lead["provider"]
    canvas.put(0, 14, label, "architect", x - 15)
    used = 14 + ui.width(label) + 2
    if app.project and w >= 80:
        canvas.put(0, used, app.project, "bold", x - used - 1)
    canvas.put(0, x, right, {"working": "ok", "idle": "warn", "offline": "err"}[state])
    if w >= 56:
        canvas.put(0, x + ui.width(right) + 2, clock, "dim")


def progress_bar(app, y, w):
    done, total = data.progress(app.tasks)
    left = " %d/%d done " % (done, total) if total else " No tasks "
    right = " %d%% " % (100 * done // total) if total else " -- "
    size = max(3, w - len(left) - len(right))
    app.canvas.put(y, 0, left, "ok" if done else 0)
    app.canvas.bar(y, len(left), size, done / total if total else 0)
    app.canvas.put(y, len(left) + size, right, "title")


def tabs(app, y, w, buckets):
    names = NARROW_TABS if w < 66 else data.TABS
    for i, bucket in enumerate(buckets):
        start, end = w * i // 5, w * (i + 1) // 5
        label = "%d %s %d" % (i + 1, names[i], len(bucket))
        room = end - start - 1
        if ui.width(label) > room:
            label = "%d%s %d" % (i + 1, names[i], len(bucket))
        app.canvas.put(y, start, ui.clip(label, room).center(room), "sel" if i == app.tab else TAB_STYLE[i])


def tip(app, y, w, buckets):
    queued, _, review, issues, past = buckets
    if issues:
        text = "%d need attention   ·   4 to inspect" % len(issues)
    elif review:
        text = "%d waiting for review   ·   3 to inspect" % len(review)
    elif not app.tasks:
        text = "Press n to create the first task"
    else:
        text = "%d approved   %d cancelled" % tuple(
            sum(t["status"] == status for t in past) for status in ("done", "cancelled"))
    app.canvas.put(y, 1, text, "warn" if issues or review else "dim", w - 2)
    if w >= 80 and queued:
        tail = "Oldest queued " + data.duration(app.now - min(t["created"] for t in queued))
        if len(text) + len(tail) + 4 < w:
            app.canvas.put(y, w - len(tail) - 1, tail, "warn")


def agent_columns(w):
    """(key, heading, cells) for the width at hand; model takes what is left."""
    if w >= 92:
        cols = [("name", "AGENT", 11), ("provider", "PROVIDER", 10), ("role", "ROLE", 9), ("model", "MODEL", 0),
                ("activity", "ACTIVITY", 18), ("effort", "EFFORT", 8), ("queue", "QUEUE", 6), ("elapsed", "ELAPSED", 8)]
    elif w >= 68:
        cols = [("name", "AGENT", 10), ("provider", "PROVIDER", 9), ("model", "MODEL", 0),
                ("activity", "ACTIVITY", 16), ("effort", "EFFORT", 7), ("queue", "Q", 3), ("elapsed", "ELAPSED", 8)]
    else:
        cols = [("name", "AGENT", 10), ("model", "MODEL", 0), ("activity", "ACTIVITY", 12),
                ("effort", "EFF", 7), ("queue", "Q", 3)]
    rest = w - 2 - sum(c[2] for c in cols)
    return [(key, head, size or rest) for key, head, size in cols]


def agent_row(app, y, cols, row):
    canvas = app.canvas
    active = row["state"] in data.ACTIVE
    x = 1
    for key, _, size in cols:
        value, style = str(row[key]), 0
        if key == "name":
            style = panels.who(row["name"])
        elif key == "activity":
            spin = row["live"] and app.motion
            app.moving = app.moving or spin
            icon = ui.SPIN[int(app.now * 10) % len(ui.SPIN)] if spin else "●" if active else "○"
            value = icon + " " + value
            if ui.width(value) > size - 1:
                value = icon + " " + row["state"]
            style = ("err" if row["state"] in ("stale", "offline") else "ok" if active
                     else "dim" if row["state"] == "off" else "warn")
        elif key == "model":
            style = "glint" if active else "dim"
        elif key == "effort":
            style = panels.effort_style(value)
        elif key == "queue":
            style = "warn" if row["queue"] else "dim"
        elif key == "elapsed":
            style = "title" if value != "-" else "dim"
        canvas.put(y, x, ui.fit(value, size - 1), style)
        x += size


def table(app, y, h, w, rows):
    canvas = app.canvas
    index = next((i for i, t in enumerate(rows) if t["id"] == app.sel_id), 0)
    visible = max(0, h)
    start = max(0, index - visible + 1)
    for line, task in enumerate(rows[start:start + visible], y):
        lead = " %s  %s " % (task["id"], ui.fit(task["to"], 9 if w >= 60 else 6))
        if w >= 76:
            lead += ui.fit(task["effort"], 7) + " "
        limit = max(13, min(34, w * 2 // 5 - 4))
        step = data.task_step(task)
        if step:
            why = " ".join(part for part in panels.step_parts(step, limit) if part)
        else:
            why = ui.clip(ui.one_line(data.reason(task, app.by_id, app.agents, app.now, app.registry)), limit)
        room = max(1, w - ui.width(lead) - ui.width(why) - 3)
        text = lead + ui.fit(task["title"], room) + "  " + why + " "
        if task["id"] == app.sel_id:
            canvas.put(line, 0, text, "sel")
        elif app.blink(task["id"]):
            canvas.put(line, 0, text, panels.flash_style(app, panels.who(task["to"])))
        else:
            canvas.put(line, 0, text, TAB_STYLE[data.TAB_OF[task["status"]]])


def agent_table(app, y, w, rows, roomy):
    """The compact view of the agents. Returns the first free line under it."""
    canvas = app.canvas
    h, _ = canvas.size()
    cols = agent_columns(w)
    if roomy:
        busy = sum(r["state"] in data.ACTIVE for r in rows)
        canvas.rule(y, "AGENTS  %d active / %d" % (busy, len(rows)))
        x = 1
        for _, head, size in cols:
            canvas.put(y + 1, x, ui.fit(head, size - 1), "dim")
            x += size
        y += 2
    cap = max(1, h - 8)
    shown = rows if len(rows) <= cap else rows[:cap - 1]
    for row in shown:
        agent_row(app, y, cols, row)
        y += 1
    if len(shown) < len(rows):
        canvas.put(y, 1, "+ %d more agents" % (len(rows) - len(shown)), "dim", w - 2)
        y += 1
    return y


def draw(app):
    canvas = app.canvas
    h, w = canvas.size()
    buckets = data.groups(app.tasks)
    rows = app.rows()
    title_bar(app, w, rows)
    progress_bar(app, 1, w)
    tabs(app, 2, w, buckets)
    roomy = h >= 16
    y = 3
    if roomy:
        tip(app, y, w, buckets)
        y += 1
    # cards must leave room for the footer, the task heading and a few tasks
    layout = app.card_layout(len(rows), w, h - y - 2 - (4 if roomy else 2))
    if layout:
        y = cards.draw(app, y, w, rows, layout)
        throughput = h - y >= 14 and w >= 66  # only while the feed still fits below
    else:
        y = agent_table(app, y, w, rows, roomy)
        throughput = h >= 22 and w >= 66
    if throughput:
        bins = data.per_minute(app.tasks, app.now)
        canvas.rule(y, "THROUGHPUT", "approved per minute, last 30 min")
        canvas.put(y + 1, 1, data.spark(bins), "ok" if sum(bins) else "dim")
        canvas.put(y + 1, 34, "%d approved   %d failed overall" % (
            sum(bins), sum(t["status"] == "failed" for t in app.tasks)), "dim", w - 35)
        y += 2
    current = app.lists()[app.tab]
    past = app.tab == data.HISTORY
    if past:
        label = history.heading(app, len(current), len(buckets[app.tab]), w)
    else:
        label = "%s  %d%s" % (data.TABS[app.tab], len(current), "  ·  AUTO" if app.follow else "  ·  0 follow")
    tail = "Enter inspect  ↑↓ select"
    if past:
        tail = "Enter keep  Esc clear" if app.filtering else "/ filter  " + tail
    canvas.rule(y, label, tail)
    height = h - y - 2  # rows between the rule and the footer
    show_feed = height >= 10
    listed = len(history.lines(app, current)) if past else len(current)
    share = height - 6 if past else height // 2  # day headings take lines too
    table_h = min(height - 6, max(4, min(listed + 1, share))) if show_feed else height
    if current and past:
        history.draw(app, y + 1, table_h, w, current)
    elif current:
        table(app, y + 1, table_h, w, current)
        hint = "Enter to read the result. Use a to approve or r to send back with a note."
        if current[0]["status"] == "review" and len(current) < table_h and len(hint) <= w - 2:
            canvas.put(y + 1 + len(current), 1, hint, "dim")
    elif height > 0:
        empty = "No tasks here. 1-5 switches groups, n adds a task."
        if past and app.query:
            empty = "Nothing matches. Esc clears the filter."
        canvas.put(y + 1, 1, empty, "dim", w - 2)
    if show_feed:
        top, low = y + 1 + table_h, height - table_h
        split = w // 2 if w >= 78 else w
        panels.feed(app, top, 0, low, split)
        if split != w:
            panels.detail(app, top, split, low, w - split, app.selected())
    if app.filtering:
        panels.footer(app, " type to filter  ↑↓ select  Enter keep  Esc clear", " Enter keep  Esc clear")
        return
    panels.task_footer(app,
                       " 1-5 groups  ↑↓ task  Enter inspect  n new  e edit  b board  c cards  M models  s stats  S settings  ? keys  q quit",
                       " 1-5  ↑↓  Enter  n new  e edit  b board  c cards  M models  S settings  ? keys  q quit",
                       " 1-5  ↑↓  Enter  n new  e edit  b board  S settings  ? keys  q quit",
                       " n new  e edit  b board  S settings  ? keys  q quit",
                       " n new  S settings  ? keys  q quit",
                       " S settings  ? keys  q quit")
