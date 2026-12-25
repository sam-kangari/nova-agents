"""The settings screen: agents, motion and worker options. All writes go through bin/orch."""
import curses
import json
import threading

from . import actions, data, panels, screens, ui
from .forms import ENTER, ESC, Confirm, Field, Form

EFFORTS = data.TASK_EFFORTS
NEEDS_RESTART = "needs nova-agents restart"
NEEDS_MODEL = ("ollama", "lmstudio")
NUMBERS = {"poll": ("worker.poll", "Worker poll", "Seconds between checks for new tasks, 1 to 60"),
           "timeout": ("worker.timeout_min", "Task timeout", "Minutes a task may run, 0 to 1440, 0 is no limit")}
OPTIONS = {"motion": ("motion", "Spinners, waves and flashes. Also key m."),
           "view": ("agents view", "One card per agent, or a compact table. Also key c."),
           "poll": ("poll", "How often an idle worker looks for a task."),
           "timeout": ("timeout", "A task that runs longer is stopped.")}


# ---------------------------------------------------------------- state and keys

def enter(app):
    app.setting, app.setting_at, app.settings_top = None, 0, 0
    app.reload()
    actions.load_models(app)


def items(app):
    """The rows the cursor can stand on: ("agent", id) and ("option", name)."""
    return [("agent", name) for name in app.lanes] + [("option", name) for name in OPTIONS]


def current(app):
    """The selected row. It follows its agent when the list changes."""
    rows = items(app)
    if app.setting in rows:
        app.setting_at = rows.index(app.setting)
    else:
        app.setting_at = max(0, min(app.setting_at, len(rows) - 1))
        app.setting = rows[app.setting_at]
    return app.setting


def key(app, pressed):
    kind, name = current(app)
    rows = items(app)
    if pressed == ESC:
        app.close()
    elif pressed in (curses.KEY_UP, "k"):
        app.setting = rows[max(0, app.setting_at - 1)]
    elif pressed in (curses.KEY_DOWN, "j"):
        app.setting = rows[min(len(rows) - 1, app.setting_at + 1)]
    elif pressed == "r":
        app.stamp = None  # read everything again
        app.reload()
    elif pressed == "A":
        add_agent(app)
    elif pressed == " ":
        toggle(app, kind, name)
    elif pressed in ENTER:
        if kind == "agent":
            edit_agent(app, name)
        elif name in NUMBERS:
            edit_number(app, name)
        else:
            toggle(app, kind, name)
    elif pressed in ("t", "D", curses.KEY_DC):
        if kind != "agent":
            app.say("select an agent first")
        elif pressed == "t":
            start_test(app, name)
        else:
            remove(app, name)


def waits_for_pane(app, name):
    """Switched on, but no worker is running for it."""
    return app.registry[name]["enabled"] and not data.has_pane(
        app.agents.get(name, {}), app.now, app.config.get("worker.poll"))


def toggle(app, kind, name):
    if kind == "option":
        if name == "motion":
            app.toggle_motion()
        elif name == "view":
            app.toggle_cards()
        else:
            app.say("Enter changes the number")
        return
    on = not app.registry[name]["enabled"]
    done = "%s switched %s" % (name, "on" if on else "off")
    if actions.run(app, ["agent", "enable" if on else "disable", name], done):
        if name in app.registry and waits_for_pane(app, name):
            app.say("%s, %s" % (done, NEEDS_RESTART))


def remove(app, name):
    if app.registry[name]["builtin"]:
        app.say("%s is built in: Space switches it off" % name, error=True)
        return

    def yes():
        if actions.run(app, ["agent", "rm", name], name + " removed"):
            app.tests.pop(name, None)

    app.modal = Confirm("Remove " + name, ["Remove the agent %s?" % name,
                                           "Its saved models are removed too."], yes)


# ---------------------------------------------------------------- forms

def _command_field(value=""):
    return Field("command", "command", value, hint="{model} {effort} {prompt_file}, else the prompt goes last")


def _show_command(form, field, keep):
    """The command row is there for custom agents only."""
    if field.key != "type":
        return
    present = any(f.key == "command" for f in form.fields)
    if field.value == "custom" and not present:
        after = next(i for i, f in enumerate(form.fields) if f.key == keep)
        form.fields.insert(after + 1, form.command)
    elif field.value != "custom" and present:
        form.fields.remove(form.command)


def _check(kind, command, models):
    """What orch would refuse, said before anything is written."""
    for model in models:
        if actions._model_error(model):
            return actions._model_error(model)
    if kind == "custom" and not command:
        return "a custom agent needs a command"
    if not all(models) and (kind in NEEDS_MODEL or kind == "custom" and "{model}" in command):
        return "model is required for %s" % ("a command with {model}" if kind == "custom" else kind)
    return None


def add_agent(app):
    def submit(form):
        value = {f.key: f.value.strip() for f in form.fields}
        name, kind, model = value["id"], value["type"], value["model"]
        command = value.get("command", "")
        if not data.AGENT_ID.match(name):
            return "id: a letter a-z first, then a-z 0-9 _ - (max 16)"
        problem = _check(kind, command, [model])
        if problem:
            return problem
        args = ["agent", "add", name, "--type", kind]
        for flag, text in (("--model", model), ("--command", command), ("--role", value["role"])):
            if text:
                args += actions.opt(flag, text)
        ok, text = app.orch(args)
        if not ok:
            return text
        app.reload()
        app.setting = ("agent", name)
        app.say("%s added%s" % (name, ", " + NEEDS_RESTART if name in app.registry
                                and waits_for_pane(app, name) else ""))

    form = Form("Add agent", [
        Field("id", "id", hint="short name, a-z 0-9 _ -"),
        Field("type", "type", "ollama", "choice", data.ADDED_TYPES, hint="←→ changes the type"),
        Field("model", "model", hint="needed for ollama, lmstudio and {model}"),
        Field("role", "role", "builder"),
    ], submit, on_change=lambda form, field: _show_command(form, field, "model"))
    form.command = _command_field()
    app.modal = form


def _model_calls(app, name, form):
    """(calls that set models, calls that clear them) for the model rows that changed."""
    sets, resets = [], []
    for effort in EFFORTS:
        field = form[effort]
        if not field.changed:
            continue
        base, model = ["model", name, effort], field.value.strip()
        if model:
            sets.append(base + [model])
            continue
        resets.append(base + ["--reset"])
        run_effort = actions.saved_cell(app, name, effort).get("effort")
        if run_effort in actions.RUN_EFFORTS:  # clearing the model keeps the run effort
            resets.append(base + ["--effort", run_effort])
    return sets, resets


def edit_agent(app, name):
    agent = app.registry[name]
    builtin = agent["builtin"]
    cells = (app.models.get("lanes") or {}).get(name) or {}
    models = []
    for effort in EFFORTS:
        now = (cells.get(effort) or {}).get("model")
        models.append(Field(effort, effort + " model", actions.saved_cell(app, name, effort).get("model") or "",
                            hint="empty uses the default (now %s)" % (now or "default")))

    def submit(form):
        sets, resets = _model_calls(app, name, form)
        change = []
        if not builtin:
            kind, role = form["type"].value, form["role"].value.strip()
            command = form["command"].value.strip() if kind == "custom" else ""
            problem = _check(kind, command, [form[e].value.strip() for e in EFFORTS])
            if problem:
                return problem
            if not role:
                return "a role is required"
            if form["type"].changed:
                change += ["--type", kind]
            if form["role"].changed:
                change += actions.opt("--role", role)
            if kind == "custom" and (form["type"].changed or form["command"].changed):
                change += actions.opt("--command", command)
        else:
            for effort in EFFORTS:
                if actions._model_error(form[effort].value.strip()):
                    return actions._model_error(form[effort].value.strip())
        # orch checks a type against the saved models: set first, clear last
        calls = sets + ([["agent", "set", name] + change] if change else []) + resets
        if not calls:
            app.say(name + ": nothing changed")
            return None
        for args in calls:
            ok, text = app.orch(args)
            if not ok:
                app.reload()
                actions.load_models(app)
                return text
        app.tests.pop(name, None)
        app.reload()
        actions.load_models(app)
        app.say("saved %s, used by the next task" % name)

    if builtin:
        app.modal = Form("%s models" % name, models, submit)
        return
    fields = [Field("type", "type", agent["type"], "choice", data.ADDED_TYPES, hint="←→ changes the type"),
              Field("role", "role", agent["role"])]
    command = _command_field(agent["command"] if agent["type"] == "custom" else "")
    if agent["type"] == "custom":
        fields.append(command)
    form = Form("Edit %s" % name, fields + models, submit,
                on_change=lambda form, field: _show_command(form, field, "role"))
    form.command = command
    app.modal = form


def edit_number(app, name):
    key_, title, note = NUMBERS[name]

    def submit(form):
        value = form[name].value.strip()
        if not form[name].changed:
            app.say("nothing changed")
            return None
        if value and not (value.isascii() and value.isdigit()):
            return "a whole number, or empty for the default"
        ok, text = app.orch(["config", key_, value] if value else ["config", key_, "--reset"])
        if not ok:
            return text
        app.reload()
        app.say("saved %s %s" % (name, value or "back to the default"))

    app.modal = Form(title, [Field(name, name, str(app.config.get(key_, "")), hint=note)], submit,
                     note=note, quick=True)


# ---------------------------------------------------------------- agent test

def _run_test(orch, name, job):
    """Runs beside the screen. It only fills in its own job, "running" last."""
    code, out, err = orch.raw(["agent", "test", name, "--json"], timeout=30)
    try:
        value = json.loads(out)
        job["checks"] = [(bool(c.get("ok")), str(c.get("name")), str(c.get("text"))) for c in value["checks"]]
        job["ok"] = bool(value["ok"])
    except (ValueError, KeyError, TypeError, AttributeError):
        lines = [l for l in (err or out).split("\n") if l.strip()]
        job["error"] = lines[-1] if lines else "orch agent test failed (exit %s)" % code
    job["running"] = False


def start_test(app, name):
    job = app.tests.get(name)
    if not (job and job["running"]):
        job = {"running": True, "ok": False, "checks": [], "error": ""}
        job["thread"] = threading.Thread(target=_run_test, args=(app.orch, name, job), daemon=True)
        app.tests[name] = job
        job["thread"].start()
    app.modal = Report(app, name, job)


def test_word(job):
    if not job:
        return ""
    return "checking" if job["running"] else "test ok" if job["ok"] else "test failed"


class Report:
    """The checks of one agent test. It fills in when the answer arrives."""

    def __init__(self, app, name, job):
        self.app, self.name, self.job, self.scroll = app, name, job, 0

    def key(self, key):
        if key in (curses.KEY_UP, "k"):
            self.scroll = max(0, self.scroll - 1)
        elif key in (curses.KEY_DOWN, "j"):
            self.scroll += 1
        return key in (ESC, "q", "\x03") or key in ENTER

    def lines(self, app, inner):
        job = self.job
        if job["running"]:
            spin = ui.SPIN[int(app.now * 10) % len(ui.SPIN)] if app.motion else "●"
            app.moving = app.moving or app.motion
            return [(spin + " checking", "warn")]
        if job["error"]:
            return [(line, "err") for line in ui.wrap(job["error"], inner)]
        out = []
        for ok, name, text in job["checks"]:
            parts = ui.wrap("%s %s: %s" % ("✔" if ok else "✖", name, text), inner)
            out += [(line, "ok" if ok else "err") for line in parts]
        out.append(("all checks passed" if job["ok"] else "not ready", "title"))
        return out

    def draw(self, app):
        canvas = app.canvas
        h, w = canvas.size()
        box_w = w if w < 60 else min(w - 4, 84)
        rows = self.lines(app, box_w - 4)
        box_h = min(h - 1, len(rows) + 3)
        room = max(1, box_h - 3)
        self.scroll = min(self.scroll, max(0, len(rows) - room))
        x, y = (w - box_w) // 2, max(0, (h - box_h) // 2)
        canvas.fill(y, x, box_h, box_w)
        canvas.box(y, x, box_h, box_w, ui.clip("Test " + self.name, box_w - 6))
        for row, (text, style) in enumerate(rows[self.scroll:self.scroll + room], y + 1):
            canvas.put(row, x + 2, text, style, box_w - 4)
        hint = "Esc close  ↑↓ scroll" if len(rows) > room else "Esc close"
        canvas.put(y + box_h - 2, x + 2, hint, "dim", box_w - 4)


# ---------------------------------------------------------------- drawing

def model_names(app, name):
    """The different models an agent uses, from low to high effort."""
    cells = (app.models.get("lanes") or {}).get(name) or {}
    out = []
    for effort in EFFORTS:
        model = str((cells.get(effort) or {}).get("model") or "-")
        if model not in out:
            out.append(model)
    return ", ".join(out)


def columns(app, w):
    """(key, heading, cells) for the width at hand; models take what is left."""
    agents = app.registry.values()
    longest = max(map(len, app.lanes), default=0) + 2
    if w >= 60:
        fixed = [("state", "STATE", 6), ("id", "AGENT", max(8, longest)), ("type", "TYPE", 9)]
        if w >= 80:
            binary = max((len(a["bin"]) for a in agents), default=0) + 2
            fixed.append(("bin", "RUNS", max(6, min(14, binary))))
        note = len(NEEDS_RESTART) + 1 if w >= 90 else 14
    else:
        fixed = [("state", "ON", 4), ("id", "AGENT", min(11, max(8, longest))), ("type", "TYPE", 9)]
        note = 0
    rest = w - 3 - note - sum(c[2] for c in fixed)
    return fixed + [("models", "MODELS low to high", rest)] + ([("note", "", note)] if note else [])


def agent_cells(app, name, cols, w):
    agent = app.registry[name]
    job = app.tests.get(name)
    waiting = waits_for_pane(app, name)
    if job and job["running"]:
        note = "checking"
    elif waiting:
        note = NEEDS_RESTART if w >= 90 else "needs restart"
    else:
        note = test_word(job)
    mark = "●" if agent["enabled"] else "○"
    state = "on" if agent["enabled"] else "off"
    values = {"state": "%s %s" % (mark, state) if w >= 60 else state, "id": name, "type": agent["type"],
              "bin": agent["bin"] or "-", "models": model_names(app, name), "note": note}
    styles = {"state": "ok" if agent["enabled"] else "dim", "id": panels.who(name),
              "type": 0, "bin": "dim", "models": 0 if agent["enabled"] else "dim",
              "note": "warn" if waiting or note == "checking" else "ok" if note == "test ok" else "err"}
    return [(ui.fit(values[k], size - 1) + " ", styles[k]) for k, _, size in cols]


def option_value(app, name):
    if name == "motion":
        return "on" if app.motion else "off"
    if name == "view":
        return app.agent_view
    value = app.config.get(NUMBERS[name][0], "-")
    if name == "poll":
        return "%s s" % value
    return "no limit" if value == 0 else "%s min" % value


def about(app, row, w):
    """A line on the selected row."""
    kind, name = row
    if kind == "option":
        return OPTIONS[name][1], "dim"
    agent = app.registry[name]
    runs = "runs " + (agent["bin"] or "?")
    extra = test_word(app.tests.get(name))
    if waits_for_pane(app, name):
        text = "%s: %s" % (name, NEEDS_RESTART)
        return "%s · %s" % (text, extra or runs) if w >= 60 else text, "warn"
    if not agent["enabled"]:
        extra = "off, takes no new tasks"
    return "%s: %s · %s" % (name, runs, extra or "role " + agent["role"]), "title"


def draw(app):
    canvas = app.canvas
    h, w = canvas.size()
    screens.head(app, "settings", "Esc to return")
    selected = current(app)
    cols = columns(app, w)

    tail = "%d of %d on" % (sum(a["enabled"] for a in app.registry.values()), len(app.registry))
    if w < 60 and any(waits_for_pane(app, name) for name in app.lanes):
        # no room for a note on each row, so say it once above them
        tail = NEEDS_RESTART if w >= 40 else "needs restart"
    lines = [("rule", "AGENTS", tail)]
    if h >= 16:
        lines.append(("heading",))
    lines += [("agent", name) for name in app.lanes]
    for title, names in (("DASHBOARD", ("motion", "view")), ("WORKERS", ("poll", "timeout"))):
        if h >= 24:
            lines.append(("blank",))
        lines.append(("rule", title, "used from the next poll" if title == "WORKERS" else ""))
        lines += [("option", name) for name in names]

    room = h - 3  # title, message line, footer
    at = lines.index(selected)
    top = 0 if app.setting_at == 0 else min(app.settings_top, at - 1)
    top = max(top, at - room + 1)
    app.settings_top = top = max(0, min(top, len(lines) - room))

    for y, line in enumerate(lines[top:top + room], 1):
        kind = line[0]
        focus = line == selected
        if kind == "rule":
            canvas.rule(y, line[1], line[2])
        elif kind == "heading":
            x = 2
            for _, title, size in cols:
                canvas.put(y, x, ui.clip(title, size - 1), "dim")
                x += size
        elif kind == "agent":
            cells = agent_cells(app, line[1], cols, w)
            if focus:
                canvas.put(y, 0, ui.fit("› " + "".join(text for text, _ in cells), w - 1), "sel")
                continue
            x = 2
            for (text, style), (_, _, size) in zip(cells, cols):
                canvas.put(y, x, text, style, size)
                x += size
        elif kind == "option":
            label = "%-14s%s" % (OPTIONS[line[1]][0], option_value(app, line[1]))
            if focus:
                canvas.put(y, 0, ui.fit("› " + label, w - 1), "sel")
            else:
                canvas.put(y, 2, label, 0, w - 3)

    if app.registry_error:
        text, style = app.registry_error, "err"
    else:
        text, style = about(app, selected, w)
    canvas.put(h - 2, 1, ui.clip(ui.one_line(text), w - 2), style)
    panels.footer(app, " ↑↓ select  Space on/off  Enter edit  A add  t test  D remove  r reload  Esc back  q quit",
                  " ↑↓  Space on/off  Enter edit  A add  t test  D remove  Esc back",
                  " Space  Enter  A add  t test  D rm  Esc",
                  " Enter  A add  Esc back")
    error = ui.one_line(app.flash)
    if app.flash_error and app.now - app.flash_at < 5 and ui.width(error) > w - 2:
        # a long refusal from orch takes the message line as well
        for y, part in zip((h - 2, h - 1), ui.wrap(error, w - 2)):
            canvas.put(y, 0, " " * w)
            canvas.put(y, 1, part, "err", w - 2)
