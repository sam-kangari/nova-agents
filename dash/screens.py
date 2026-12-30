"""Models, stats and help screens."""
from . import actions, data, panels, ui

EFFORTS = data.TASK_EFFORTS

HELP = [
    ("Look", None),
    ("1-5", "queued, running, review, issues, history"),
    ("↑↓ j k", "select a task"),
    ("←→ h l Tab", "next group (board: next column)"),
    ("0", "follow the busiest group automatically"),
    ("Enter", "conversation, again for the live log"),
    ("Home End", "first or latest there"),
    ("/", "filter History"),
    ("Esc", "back, or clear the filter"),
    ("b", "kanban board"),
    ("c", "agents as cards or a table"),
    ("f", "feed: all events or messages only"),
    ("m", "motion on or off"),
    ("Act", None),
    ("n", "new task"),
    ("e", "edit the selected task"),
    ("+ -", "raise or lower its effort"),
    ("a", "approve in review"),
    ("r in review", "send back with a note"),
    ("R", "send back with a note"),
    ("r elsewhere", "queue again"),
    ("C", "continue with a message"),
    ("x", "cancel"),
    ("D", "remove (u undoes it)"),
    ("Screens", None),
    ("M", "models: architect and lanes"),
    ("S", "agents, motion and workers"),
    ("s", "stats"),
    ("?", "this help"),
    ("q", "quit"),
    ("Queue column", None),
    ("architect", "tasks waiting for review"),
    ("lanes", "queued tasks the lane may take"),
]


def head(app, title, tail=""):
    _, w = app.canvas.size()
    app.canvas.put(0, 1, "NOVA AGENTS  " + title, "title", w - 2)
    if tail and ui.width(tail) + ui.width(title) + 18 < w:
        app.canvas.put(0, w - ui.width(tail) - 1, tail, "dim")


def draw_help(app):
    h, w = app.canvas.size()
    head(app, "keys", "Esc to return")
    room = h - 2
    app.scroll = min(app.scroll, max(0, len(HELP) - room))
    for row, (key, text) in enumerate(HELP[app.scroll:app.scroll + room], 1):
        if text is None:
            app.canvas.rule(row, key)
        else:
            app.canvas.put(row, 2, key, "title", w - 3)
            app.canvas.put(row, 16, text, 0, w - 17)
    panels.footer(app, " Esc back  ↑↓ scroll  q quit")


def _source(saved, key):
    return "settings" if saved.get(key) else "config"


def _cell(app, lane, effort):
    cell = ((app.models.get("lanes") or {}).get(lane) or {}).get(effort) or {}
    source = cell.get("source") or ("settings" if actions.saved_cell(app, lane, effort) else "config")
    return str(cell.get("model") or "default"), str(cell.get("effort") or "default"), str(source)


def draw_models(app):
    """Cursor row 0 is the architect; rows 1.. are lanes, columns are task efforts."""
    canvas = app.canvas
    h, w = canvas.size()
    head(app, "models", "Esc to return")
    models = app.models
    row, col = app.cursor
    lead = models.get("architect")
    saved = actions.saved_architect(app)
    canvas.rule(1, "ARCHITECT")
    if lead:
        parts = ["%s %s (%s)" % (key, lead.get(key) or "default", _source(saved, key))
                 for key in ("provider", "model", "effort")]
        if w >= 100:
            parts = ["   ".join(parts)]
        elif h < 16:
            parts = ["%s · %s · %s (%s)" % (lead.get("provider"), lead.get("model") or "default",
                                             lead.get("effort") or "default",
                                             "settings" if saved else "config")]
    else:
        parts = ["not available"]
    y = 2
    for part in parts:
        canvas.put(y, 1, ui.fit(part, w - 2), "sel" if row == 0 else "architect")
        y += 1
    canvas.put(y, 1, "Architect changes apply after \"nova-agents restart\"" if w >= 54
               else "Applies after: nova-agents restart", "warn", w - 2)
    y += 1
    lanes = app.lanes
    row = min(row, len(lanes))
    label = max(9, min(14, max(map(len, lanes), default=0) + 2))
    each = max(8, (w - label - 1) // len(EFFORTS))
    canvas.rule(y, "LANES by task effort", "used by the next claimed task")
    y += 1
    tall = h >= 16
    if tall:
        for i, effort in enumerate(EFFORTS):
            canvas.put(y, label + i * each, effort.upper(), "dim", each - 1)
        y += 1
    size = 2 if tall else 1
    room = max(1, (h - 2 - y) // size)
    start = max(0, row - room)
    for r, lane in enumerate(lanes[start:start + room], start + 1):
        canvas.put(y, 1, ui.clip(lane, label - 2), panels.who(lane))
        for i, effort in enumerate(EFFORTS):
            model, run_effort, source = _cell(app, lane, effort)
            x = label + i * each
            focus = (row, col) == (r, i)
            if not models.get("lanes"):
                model, run_effort, source = "-", "-", "-"
            if tall:
                canvas.put(y, x, ui.fit(model, each - 1), "sel" if focus else 0)
                canvas.put(y + 1, x, ui.clip("%s · %s" % (run_effort, source), each - 1),
                           "warn" if source == "settings" else "dim")
            else:
                mark = "*" if source == "settings" else ""
                canvas.put(y, x, ui.fit(mark + model, each - 1), "sel" if focus else 0)
        y += size
    if models.get("error"):
        canvas.put(h - 2, 1, ui.clip(ui.one_line(models["error"]), w - 2), "err")
    elif row and row <= len(lanes):
        model, run_effort, source = _cell(app, lanes[row - 1], EFFORTS[col])
        canvas.put(h - 2, 1, ui.clip("%s %s: %s, effort %s (%s)" % (
            lanes[row - 1], EFFORTS[col], model, run_effort, source), w - 2), "title")
    panels.footer(app, " ↑↓←→ select  Enter edit  d reset to default  r reload  Esc back  q quit",
                  " ↑↓←→  Enter edit  d reset  Esc back", " Enter edit  Esc back")


def _seconds(value):
    return data.duration(value, spaced=True) if isinstance(value, (int, float)) else "-"


def draw_stats(app):
    canvas = app.canvas
    h, w = canvas.size()
    head(app, "stats", "Esc to return")
    value = app.stats.get("value")
    if not value:
        canvas.put(2, 1, ui.clip(ui.one_line(app.stats.get("error") or "no stats yet"), w - 2), "err")
    else:
        columns = [("done", "DONE", 6), ("failed", "FAIL", 6), ("rework", "REDO", 6), ("avg_seconds", "AVG", 9)]
        if w >= 60:
            columns += [("review", "REVIEW", 8), ("queued", "QUEUED", 8), ("busy_seconds", "TIME", 9)]
        lanes = value.get("lanes") if isinstance(value.get("lanes"), dict) else {}
        longest = max((len(str(n)) for n in lanes), default=0) + 2
        label = min(max(11, longest), w - sum(c[2] for c in columns))
        canvas.put(1, 1, "LANE", "dim")
        x = label
        for _, title, size in columns:
            canvas.put(1, x, title, "dim", size - 1)
            x += size
        total = value.get("total") or {}
        rows = list(lanes.items())[:max(0, h - 5)] + [("total", total)]
        for y, (name, stats) in enumerate(rows, 2):
            stats = stats if isinstance(stats, dict) else {}
            canvas.put(y, 1, ui.clip(ui.one_line(name), label - 2), "title" if name == "total" else panels.who(name))
            x = label
            for key, _, size in columns:
                raw = stats.get(key)
                text = _seconds(raw) if key.endswith("seconds") else str(raw if raw is not None else "-")
                style = "err" if key == "failed" and raw else "warn" if key == "rework" and raw else 0
                canvas.put(y, x, text, style, size - 1)
                x += size
        canvas.put(2 + len(rows), 1, "Total agent time  " + _seconds(total.get("busy_seconds")), "title", w - 2)
        y = 3 + len(rows)
        hours = value.get("per_hour")
        if isinstance(hours, list) and y + 2 < h - 1:
            bins = [int(data.number(v)) for v in hours][-24:]
            canvas.rule(y, "TASKS DONE PER HOUR", "last 24 hours" if w >= 56 else "")
            canvas.put(y + 1, 1, data.spark(bins), "ok" if sum(bins) else "dim", w - 2)
            canvas.put(y + 2, 1, "%d done, peak %d in an hour" % (sum(bins), max(bins, default=0)), "dim", w - 2)
    panels.footer(app, " r reload  Esc back  q quit")
