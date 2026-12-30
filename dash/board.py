"""The kanban board and the full screen task detail."""
from . import cards, data, panels, ui

MIN_BELOW = 14  # lines the columns and feed keep under the cards


def agents_strip(app, y, w, rows):
    """One box per agent with what it runs right now."""
    canvas = app.canvas
    each = w // len(rows)
    for i, row in enumerate(rows):
        x = i * each
        size = each if i < len(rows) - 1 else w - x
        active = row["state"] in data.ACTIVE
        style = panels.who(row["name"])
        canvas.box(y, x, 5, size, "%s · %s" % (row["name"].upper(), row["role"]), style, style)
        spin = row["live"] and app.motion
        app.moving = app.moving or spin
        icon = ui.SPIN[int(app.now * 10) % len(ui.SPIN)] if spin else "●" if active else "○"
        task = row["task"]
        state = "%s %s%s" % (icon, row["state"], "  " + row["elapsed"] if row["elapsed"] != "-" else "")
        step = data.task_step(task)
        if step:
            state += "  %d/%d" % (step["step"], step["total"])
        canvas.put(y + 1, x + 2, state, "ok" if active else "dim", size - 4)
        canvas.put(y + 2, x + 2, ui.clip(ui.one_line("%s %s" % (task["id"], task["title"])) if task else "-", size - 4), 0 if task else "dim")
        canvas.put(y + 3, x + 2, ui.clip("%s · %s" % (row["model"], row["effort"]), size - 4), style)


def draw_columns(app, y, h, w, rows):
    canvas = app.canvas
    live = {r["task"]["id"] for r in rows if r["live"] and r["task"]}
    cols = data.columns(app.tasks)
    shown = range(len(cols)) if w >= 70 else [app.col]
    each = w // len(shown)
    for slot, i in enumerate(shown):
        x = slot * each
        size = each if slot < len(shown) - 1 else w - x
        active = i == app.col
        title = "%s %d" % (data.COLUMNS[i], len(cols[i]))
        if w < 70:
            title = "‹ %s ›" % title
        canvas.box(y, x, h, size, title, "title" if active else "border", "sel" if active else "title")
        lines = []  # (task, progress report): a task that reports steps takes two lines
        for t in cols[i]:
            lines.append((t, None))
            step = data.task_step(t)
            if step:
                lines.append((t, step))
        visible = max(0, h - 2)
        own = [n for n, (t, _) in enumerate(lines) if t["id"] == app.sel_id]
        start = max(0, min(own[0], own[-1] - visible + 1)) if own else 0
        for row, (t, step) in enumerate(lines[start:start + visible], y + 1):
            if step:
                text = " ".join(part for part in panels.step_parts(step, size - 5) if part)
                if t["id"] == app.sel_id:
                    canvas.put(row, x + 1, ui.fit("  " + text, size - 2), "sel")
                else:
                    canvas.put(row, x + 3, text, panels.who(t["to"]), size - 4)
                continue
            card_row(app, row, x, size, t, live)


def card_row(app, row, x, size, t, live):
    canvas = app.canvas
    mark = {"failed": "✖", "blocked": "!", "cancelled": "-", "done": "✔", "review": "◎"}.get(t["status"], " ")
    if t["status"] == "running":
        mark = "▶"
        if app.motion and t["id"] in live:
            mark, app.moving = ui.SPIN[int(app.now * 10) % len(ui.SPIN)], True
    effort = t["effort"][:1].upper()
    if t["id"] == app.sel_id:
        text = "%s%s %-6s %s %s" % (mark, t["id"][2:], t["to"][:6], effort, ui.one_line(t["title"]))
        canvas.put(row, x + 1, ui.fit(text, size - 2), "sel")
        return
    if app.blink(t["id"]):
        text = "%s%s %-6s %s %s" % (mark, t["id"][2:], t["to"][:6], effort, ui.one_line(t["title"]))
        canvas.put(row, x + 1, ui.fit(text, size - 2), panels.flash_style(app, panels.who(t["to"])))
        return
    bad = "err" if t["status"] in ("failed", "blocked") else 0
    canvas.put(row, x + 1, mark + t["id"][2:], bad, size - 2)
    canvas.put(row, x + 7, ui.clip(t["to"], 6), panels.who(t["to"]), size - 8)
    canvas.put(row, x + 14, effort, panels.effort_style(t["effort"]), size - 15)
    canvas.put(row, x + 16, ui.clip(ui.one_line(t["title"]), size - 17), bad)


def draw(app):
    canvas = app.canvas
    h, w = canvas.size()
    done, total = data.progress(app.tasks)
    canvas.put(0, 1, "NOVA AGENTS  board", "title")
    canvas.put(0, max(22, w - 14), "%d/%d done" % (done, total), "ok")
    y = 1
    rows = app.rows()
    layout = app.card_layout(len(rows), w, h - 2 - MIN_BELOW)
    if layout:
        y = cards.draw(app, y, w, rows, layout)
    elif h >= 30 and w >= 92:
        agents_strip(app, y, w, rows)
        y += 5
    rest = h - 1 - y
    low = rest // 2 if rest >= 14 else 0
    draw_columns(app, y, rest - low, w, rows)
    if low:
        top = y + rest - low
        split = int(w * 0.55) if w >= 78 else w
        panels.feed(app, top, 0, low, split)
        if split != w:
            panels.detail(app, top, split, low, w - split, app.selected())
    panels.task_footer(app,
                       " ←→ column  ↑↓ select  Enter inspect  n new  e edit  +/- effort  x cancel  b overview  S settings  ? keys  q quit",
                       " ←→↑↓  Enter  n new  e edit  b overview  S settings  ? keys  q quit",
                       " b overview  S settings  ? keys  q quit",
                       " b overview")


def draw_inspect(app):
    h, w = app.canvas.size()
    task = app.selected()
    panels.detail(app, 0, 0, h - 1, w, task, full=True)
    other = "task" if app.log_view else "live log"
    panels.task_footer(app,
                       " Enter %s  Esc back  ↑↓ scroll  e edit  x cancel  D remove  q quit" % other,
                       " Enter %s  Esc back  ↑↓ scroll  e edit  q quit" % other,
                       " Enter %s  Esc back" % other,
                       " Esc back")
