"""One bordered card per agent. Motion only ever means that something is happening."""
import curses
import math
import zlib

from . import data, panels, ui

MIN_W = 20
HEIGHTS = (7, 6, 5)   # full, without the progress bar, without the model line as well
QUIET_AFTER = 60      # seconds without output before the wave goes flat
WAVE = "▁▂▃▄▅▆▇"
WAVE_MAX = 14
STILL_WAVE = "▂▄▆▄" * 4  # output is arriving, motion is off
DIM_STATES = ("offline", "stale", "off")
MARKS = {"offline": ("✖", "err"), "stale": ("✖", "err"), "off": ("○", "dim")}


def plan(count, w, room):
    """(cards per row, rows, card height) that fits in w by room cells, or None."""
    rows = 1 if count * MIN_W <= w else 2
    per_row = -(-count // rows)
    if per_row * MIN_W > w:
        return None
    for height in HEIGHTS:
        if rows * height <= room:
            return per_row, rows, height
    return None


def phase(name):
    """A fixed offset per agent, so that the cards do not move in step."""
    return zlib.crc32(name.encode()) % 628 / 100.0


def wave(name, now, size):
    offset, out = phase(name), ""
    for k in range(size):
        v = 0.5 + 0.32 * math.sin(k * 0.9 - now * 5 + offset) + 0.18 * math.sin(k * 0.37 + now * 3.1)
        out += WAVE[max(0, min(len(WAVE) - 1, int(v * len(WAVE))))]
    return out


def quiet_for(seconds):
    if seconds < 3600:
        return "quiet %dm" % (seconds // 60)
    return "quiet %dh" % (seconds // 3600)


def state_line(app, y, x, inner, row):
    canvas = app.canvas
    state = row["state"]
    if row["live"] and app.motion:
        mark, mark_style = ui.SPIN[int(app.now * 10) % len(ui.SPIN)], "ok"
        app.moving = True
    elif state in data.ACTIVE:
        mark, mark_style = "●", "ok"
    else:
        mark, mark_style = MARKS.get(state, ("●", "warn"))
    label = ui.clip(ui.one_line(state.upper()), inner - 2)
    canvas.put(y, x, mark, mark_style)
    canvas.put(y, x + 2, label, "dim" if state in DIM_STATES else mark_style)
    if row["beat"] and state != "off":
        beat = "hb " + data.duration(app.now - row["beat"])
        if ui.width(label) + 3 + len(beat) <= inner:
            canvas.put(y, x + inner - len(beat), beat, "dim")


def task_line(app, y, x, inner, row, changed):
    task = row["task"]
    style = "dim" if row["state"] in DIM_STATES else 0
    blink = app.blink(changed["id"]) if changed and row["state"] not in DIM_STATES else None
    if blink is not None:
        task = changed
        text = "%s %s · %s" % (task["id"], task["status"], task["title"])
        style = panels.flash_style(app, panels.who(row["name"])) if blink else panels.who(row["name"])
    elif task:
        text = "%s %s" % (task["id"], task["title"])
    else:
        text = "switched off" if row["state"] == "off" else row["note"] or "-"
        style = "dim"
    app.canvas.put(y, x, ui.clip(ui.one_line(text), inner), style)


def step_line(app, y, x, inner, row, step):
    """The bar and step of the running task. The text gives way before the bar does."""
    bar, text = panels.step_parts(step, inner)
    style = "dim" if row["state"] in DIM_STATES else panels.who(row["name"])
    app.canvas.put(y, x, bar, style)
    app.canvas.put(y, x + len(bar) + 1, text, "dim" if row["state"] in DIM_STATES else 0, inner - len(bar) - 1)


def activity_line(app, y, x, inner, row, step=None):
    """Elapsed time, then the wave: moving with output, flat when the task is quiet."""
    canvas = app.canvas
    task = row["task"]
    running = task and task["status"] == "running"
    elapsed = row["elapsed"] if running and row["elapsed"] != "-" else ""
    shape, tail, tail_style = None, "", "dim"
    if row["live"]:
        shape = "wave"
        if row["name"] != data.ARCHITECT:  # the architect has no log to watch
            last = app.output.get(task["id"], 0)
            if last < task["started"] - 2:  # left over from an earlier run
                last = 0
            silent = int(max(0, app.now - (last or task["started"] or app.now)))
            if silent >= QUIET_AFTER:
                shape, tail, tail_style = "flat", quiet_for(silent), "warn"
            elif last:
                tail = "out " + data.duration(silent)
            else:
                shape, tail = "flat", "no output"
    if elapsed and len(elapsed) + 1 + len(tail) > inner:
        elapsed = ""
    if step and elapsed and inner - len(elapsed) - len(tail) < 9:
        elapsed = ""  # the bar comes before the elapsed time
    used = 0
    if elapsed:
        canvas.put(y, x, elapsed, "dim")
        used = len(elapsed) + 1
    if not shape and not step:
        return
    space = inner - used - len(tail)
    gap = (2 if space >= 8 else 1) if tail else 0
    size = max(0, min(WAVE_MAX, space - gap))
    if step:  # a card with no line for a step shows it where the wave goes
        step_line(app, y, x + used, size, row, step)
    elif shape == "flat":
        canvas.put(y, x + used, WAVE[0] * size, tail_style)
    elif app.motion:
        canvas.put(y, x + used, wave(row["name"], app.now, size), panels.who(row["name"]))
        app.moving = True
    else:
        canvas.put(y, x + used, STILL_WAVE[:size], panels.who(row["name"]))
    canvas.put(y, x + used + size + (gap if size else 0), tail, tail_style, inner - used)


def model_line(app, y, x, inner, row):
    canvas = app.canvas
    dim = row["state"] in DIM_STATES
    model, effort = ui.one_line(row["model"]), ui.one_line(row["effort"])
    if model == "-":
        canvas.put(y, x, ui.clip("model not reported", inner), "dim")
        return
    style = "dim" if dim else panels.who(row["name"])
    if effort == "-":
        canvas.put(y, x, ui.clip(model, inner), style)
        return
    model = ui.clip(model, max(4, inner - len(effort) - 3))
    canvas.put(y, x, model, style, inner)
    at = ui.width(model)
    canvas.put(y, x + at, " · ", "dim", inner - at)
    canvas.put(y, x + at + 3, effort, "dim" if dim else panels.effort_style(effort), inner - at - 3)


def bar_line(app, y, x, inner, row):
    canvas = app.canvas
    name, done, total = row["name"], row["done"], row["total"]
    still = row["state"] in DIM_STATES
    count = "%d/%d" % (done, total)
    queue = "%s %d" % ("review" if name == data.ARCHITECT else "queue", row["queue"])
    size = inner - len(count) - len(queue) - 2
    if size < 3:
        queue, size = "", inner - len(count) - 1
    if size < 1:
        return
    full = int(round(app.ease(name, done / total if total else 0.0, still) * size))
    canvas.put(y, x, "■" * full, "dim" if still else panels.who(name))
    canvas.put(y, x + full, "·" * (size - full), "dim")
    if row["live"] and app.motion and full:
        at = int(app.now * 12) % (full + 10)  # the pause between two glints
        if at < full:
            canvas.put(y, x + at, "■", "glint")
    canvas.put(y, x + size + 1, count, "dim")
    if queue:
        canvas.put(y, x + inner - len(queue), queue, "warn" if row["queue"] and not still else "dim")


def card(app, y, x, h, w, row, changed=None):
    canvas = app.canvas
    name = row["name"]
    own = panels.who(name)
    style = "dim" if row["state"] in DIM_STATES else own
    border = style
    if row["live"] and app.motion and math.sin(app.now * 2.6 + phase(name)) <= -0.2:
        border = (canvas.theme.attr(own) & ~curses.A_BOLD) | curses.A_DIM  # the low half of the pulse
    role = row["role"] if row["enabled"] or row["state"] == "off" else "turning off"
    title = ui.one_line("%s · %s" % (name.upper(), role))
    if ui.width(title) > w - 6:  # a narrow card keeps the name
        title = ui.clip(ui.one_line(name.upper()), w - 6)
    canvas.box(y, x, h, w, title, border, style)
    left, inner = x + 2, w - 4
    state_line(app, y + 1, left, inner, row)
    task_line(app, y + 2, left, inner, row, changed)
    # a reported step takes the lowest line the card has: its task count, else the model
    step = data.task_step(row["task"])
    activity_line(app, y + 3, left, inner, row, step if h < 6 else None)
    if h >= 6:
        if step and h == 6:
            step_line(app, y + 4, left, inner, row, step)
        else:
            model_line(app, y + 4, left, inner, row)
    if h >= 7:
        if step:
            step_line(app, y + 5, left, inner, row, step)
        else:
            bar_line(app, y + 5, left, inner, row)


def just_changed(app):
    """The latest task to change status on each agent's card."""
    out = {}
    for tid, _ in sorted(app.changed.items(), key=lambda item: item[1]):
        task = app.by_id.get(tid)
        if task:
            out[task["to"]] = task
            if task["status"] == "review":
                out[data.ARCHITECT] = task
    return out


def draw(app, y, w, rows, layout):
    """Draw the cards as planned. Returns the first free line under them."""
    per_row, lines, height = layout
    each = w // per_row
    changed = just_changed(app)
    for i, row in enumerate(rows):
        line, col = divmod(i, per_row)
        size = each if col < per_row - 1 else w - col * each
        card(app, y + line * height, col * each, height, size, row, changed.get(row["name"]))
    return y + lines * height
