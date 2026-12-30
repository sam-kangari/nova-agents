"""Everything that changes the board. All writes go through bin/orch."""
import json
import os
import re
import subprocess
import tempfile

from . import data, ui
from .forms import Confirm, Field, Form

MODEL_NAME = re.compile(r"[A-Za-z0-9._:/][A-Za-z0-9._:/-]{0,79}\Z")
RUN_EFFORTS = ("none", "low", "medium", "high", "xhigh", "max")
PROVIDERS = ("claude", "codex", "gemini")
DEFAULT = "default"
RESTART = "Applies after: nova-agents restart"


class Orch:
    def __init__(self, home):
        self.home = str(home)
        self.path = os.path.join(self.home, "bin", "orch")

    def raw(self, args, timeout=15):
        """(exit code, stdout, stderr). Argument list only, never a shell."""
        env = dict(os.environ, ORCH_HOME=self.home, ORCH_AGENT="user")
        try:
            r = subprocess.run([self.path] + args, capture_output=True, encoding="utf-8", errors="replace",
                               env=env, timeout=timeout, stdin=subprocess.DEVNULL)
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            return None, "", "orch: %s" % error
        return r.returncode, r.stdout, r.stderr

    def __call__(self, args):
        """(ok, text)."""
        code, out, err = self.raw(args)
        if code != 0:
            lines = [l for l in (err or out).split("\n") if l.strip()]
            return False, lines[-1] if lines else "orch failed (exit %s)" % code
        return True, out.strip()


def opt(flag, value):
    """A value starting with '-' must be joined, or it reads as another option."""
    return ["%s=%s" % (flag, value)] if value.startswith("-") else [flag, value]


def run(app, args, done=""):
    ok, text = app.orch(args)
    app.say((done or text.split("\n")[0]) if ok else text, error=not ok)
    app.reload()
    return ok


def running_note(task):
    return "%s is running: cancel it first (x), then edit" % task["id"]


def _lanes(app):
    return app.lanes + [data.ARCHITECT, "any"]


def _model_error(value):
    if value and not MODEL_NAME.match(value):
        return "model: letters, digits and . _ : / - only (max 80)"
    return None


def _with_body(args, body, call):
    """Long text travels in a temporary file that is removed afterwards."""
    handle, path = tempfile.mkstemp(prefix="nova-body-", suffix=".md")
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as fh:
            fh.write(body)
        return call(args + ["--body-file", path])
    finally:
        os.unlink(path)


def _task_fields(app, task):
    efforts = list(data.TASK_EFFORTS)
    first = next((n for n, a in app.registry.items() if a["enabled"]), data.ARCHITECT)
    return [
        Field("title", "title", task.get("title", "")),
        Field("to", "lane", task.get("to") or first, "choice", _lanes(app)),
        Field("priority", "priority", str(task.get("priority", 2)), "choice", ["1", "2", "3"],
              "1 high, 2 normal, 3 low"),
        Field("effort", "effort", task.get("effort", "medium"), "choice", efforts),
        Field("model", "model", task.get("model_override", ""), hint="empty uses the lane default"),
        Field("deps", "deps", ",".join(task.get("deps", [])), hint="task ids, comma separated"),
        Field("files", "files", ",".join(task.get("files", [])), hint="paths this task owns, comma separated"),
        Field("cwd", "cwd", task.get("cwd", ""), hint="folder under the project root"),
        Field("accept", "accept", task.get("accept", ""), hint="how to verify the work"),
        Field("body", "body", task.get("body", ""), "body"),
    ]


def new_task(app):
    def submit(form):
        value = {f.key: f.value.strip() for f in form.fields}
        if not value["title"]:
            return "a title is required"
        bad = _model_error(value["model"])
        if bad:
            return bad
        args = ["add"] + opt("--to", value["to"]) + opt("--title", value["title"])
        args += ["--priority", value["priority"], "--effort", value["effort"]]
        for key in ("model", "deps", "files", "cwd", "accept"):
            if value[key]:
                args += opt("--" + key, value[key])
        body = form["body"].value
        ok, text = _with_body(args, body, app.orch) if body.strip() else app.orch(args)
        if not ok:
            return text
        app.say("created " + text)
        app.reload()
        if text in app.by_id:
            app.select(text)

    app.modal = Form("New task", _task_fields(app, {}), submit, edit_text=app.edit_text)


def edit_task(app, task):
    if task["status"] == "running":
        app.say(running_note(task), error=True)
        return
    tid = task["id"]

    def submit(form):
        changed = [f for f in form.fields if f.changed]
        if not changed:
            app.say(tid + ": nothing changed")
            return None
        args, body = ["edit", tid], None
        for f in changed:
            if f.key == "body":
                body = f.value
                continue
            value = f.value.strip()
            if f.key == "title" and not value:
                return "a title is required"
            if f.key == "model" and _model_error(value):
                return _model_error(value)
            args += opt("--" + f.key, value)
        ok, text = app.orch(args) if body is None else _with_body(args, body, app.orch)
        if not ok:
            app.reload()
            return text
        app.say("saved " + tid)
        app.reload()

    app.modal = Form("Edit %s (%s)" % (tid, task["status"]), _task_fields(app, task), submit, edit_text=app.edit_text)


def step_effort(app, task, step):
    if task["status"] == "running":
        app.say(running_note(task), error=True)
        return
    levels = data.TASK_EFFORTS
    at = levels.index(task["effort"]) if task["effort"] in levels else 1
    to = max(0, min(len(levels) - 1, at + step))
    if to == at and task["effort"] in levels:
        app.say("%s is already %s effort" % (task["id"], levels[at]))
        return
    run(app, ["edit", task["id"], "--effort", levels[to]], "%s effort: %s" % (task["id"], levels[to]))


def _moved(app, args, done):
    """An action that moves the task elsewhere: stay on this list, take the next row."""
    ok = run(app, args, done)
    if ok:
        app.release()
    return ok


def approve(app, task):
    if task["status"] != "review":
        app.say("only tasks in review can be approved", error=True)
        return
    _moved(app, ["approve", task["id"], "--note", "approved from dashboard"], task["id"] + " approved")


def reject(app, task):
    if task["status"] in ("queued", "running"):
        app.say("%s is %s: there is no work to reject yet" % (task["id"], task["status"]), error=True)
        return
    tid = task["id"]

    def submit(form):
        note = form["note"].value.strip()
        if not note:
            return "say what should change"
        ok, text = app.orch(["reject", tid] + opt("--note", note))
        if not ok:
            return text
        app.say(tid + " sent back for rework")
        app.reload()
        app.release()

    app.modal = Form("Reject " + tid, [Field("note", "note")], submit, quick=True,
                     note=ui.one_line(task["title"]))


def follow_up(app, task):
    """Continue a finished or stopped task with a message."""
    tid, seen = task["id"], task["status"]
    if seen == "queued":
        app.say("%s is already queued: press e to change it" % tid, error=True)
        return
    if seen not in data.CONTINUABLE:
        app.say("%s is running: wait for it to finish, or cancel it first (x)" % tid, error=True)
        return

    def submit(form):
        note = form["message"].value.strip()
        if not note:
            return "write what should happen next"
        args = ["continue", tid, "--from", "user", "--if-status", seen] + opt("--note", note)
        for key, flag in (("agent", "--to"), ("effort", "--effort")):
            if form[key].changed:
                args += opt(flag, form[key].value)
        ok, text = app.orch(args)
        if not ok:
            app.reload()
            return text
        app.say(tid + " queued again with your message")
        app.step_off(tid)
        app.reload()

    app.modal = Form("Continue %s (%s)" % (tid, seen), [
        Field("message", "message", "", "message",
              hint="Ctrl-S send  Enter new line  Ctrl-E editor  Tab next  Esc cancel"),
        Field("agent", "agent", task["to"], "choice", _lanes(app)),
        Field("effort", "effort", task["effort"], "choice", data.TASK_EFFORTS),
    ], submit, note=ui.one_line(task["title"]), edit_text=app.edit_text, action="Send")


def requeue(app, task):
    tid = task["id"]
    if task["status"] == "queued":
        app.say(tid + " is already queued")
    elif task["status"] == "running":
        app.modal = Confirm("Requeue " + tid, ["%s is running. Requeue it and stop this run?" % tid],
                            lambda: _moved(app, ["requeue", tid], tid + " queued"))
    else:
        _moved(app, ["requeue", tid], tid + " queued")


def cancel(app, task):
    tid = task["id"]
    if task["status"] in ("done", "cancelled", "failed"):
        app.say("%s is already %s" % (tid, task["status"]), error=True)
        return
    lines = ["Cancel %s: %s" % (tid, ui.one_line(task["title"]))]
    if task["status"] == "running":
        lines.append("It is running. The worker will stop it.")
    app.modal = Confirm("Cancel " + tid, lines, lambda: _moved(app, ["cancel", tid], tid + " cancelled"))


def remove(app, task):
    tid = task["id"]
    if task["status"] == "running":
        app.say("%s is running: cancel it first (x), then remove" % tid, error=True)
        return
    needs = [t["id"] for t in app.tasks
             if tid in [d.upper() for d in t["deps"]] and t["status"] not in ("done", "failed", "cancelled")]
    lines = ["Remove %s: %s" % (tid, ui.one_line(task["title"])), "You can restore it with u."]
    args = ["rm", tid]
    if needs:
        lines.insert(1, "%s depends on it. The dependency will be dropped." % ", ".join(needs))
        args.append("--force")

    def yes():
        if _moved(app, args, "removed %s, u restores it" % tid):
            app.removed.append(tid)

    app.modal = Confirm("Remove " + tid, lines, yes)


def undo(app):
    if not app.removed:
        app.say("nothing removed in this session")
        return
    tid = app.removed[-1]
    if run(app, ["restore", tid], "restored " + tid):
        app.removed.pop()
        if tid in app.by_id:
            app.select(tid)


# ---------------------------------------------------------------- agents and options

def _query(app, args, kind=dict):
    ok, text = app.orch(args)
    if ok:
        try:
            value = json.loads(text)
        except ValueError:
            return None, "orch %s: unreadable reply" % args[0]
        if isinstance(value, kind):
            return value, ""
        return None, "orch %s: unexpected reply" % args[0]
    return None, text


def refresh(app):
    """Ask orch for the agents and options, only when the files behind them change."""
    stamp = app.store.stamp()
    changed = stamp != app.stamp
    if not changed and not (app.registry_error and app.now - app.asked_at >= 5):
        return
    app.stamp, app.asked_at = stamp, app.now
    listing, error = _query(app, ["agent", "--json"], list)
    agents = data.from_listing(listing)
    app.registry = agents or data.roster(app.settings)
    app.registry_error = "" if agents else error or "orch agent: no agents listed"
    config, _ = _query(app, ["config", "--json"])
    values = data.local_config(app.settings)
    for key in values:
        cell = (config or {}).get(key)
        if isinstance(cell, dict) and "value" in cell:
            values[key] = cell["value"]
    apply_config(app, values)
    if changed and app.view in ("models", "settings"):
        load_models(app)


def apply_config(app, values):
    """Take over options that changed. A choice that could not be saved stays on screen."""
    for name, key in (("motion", "dashboard.motion"), ("agent_view", "dashboard.agents")):
        if values[key] != app.config.get(key):
            setattr(app, name, values[key])
    app.config = values


def save_choice(app, key, value, done):
    ok, text = app.orch(["config", key, value])
    app.say(done if ok else "%s, not saved: %s" % (done, text), error=not ok)
    app.reload()


# ---------------------------------------------------------------- models


def load_models(app):
    lead, first = _query(app, ["architect", "--json"])
    lanes, second = _query(app, ["model", "--json"])
    app.models = {"architect": lead, "lanes": lanes, "error": first or second}


def load_stats(app):
    value, error = _query(app, ["stats", "--json"])
    app.stats = {"value": value, "error": error}
    app.stats_at = app.now


def saved_architect(app):
    """What settings.json itself says for the architect (empty means config default)."""
    value = app.store.settings().get("architect")
    return value if isinstance(value, dict) else {}


def saved_cell(app, lane, effort):
    value = app.store.settings().get("lanes")
    for key in (lane, effort):
        value = value.get(key) if isinstance(value, dict) else None
    return value if isinstance(value, dict) else {}


def _apply(app, calls, done):
    for args in calls:
        ok, text = app.orch(args)
        if not ok:
            load_models(app)
            return text
    app.say(done)
    load_models(app)
    return None


def edit_architect(app):
    saved = saved_architect(app)
    shown = app.models.get("architect") or {}
    provider = saved.get("provider") or shown.get("provider") or "claude"

    def on_change(form, field):
        if field.key != "provider":
            return
        same = field.value == field.initial
        form["model"].set(form["model"].initial if same else "")
        effort = form["effort"]
        effort.value = effort.initial if same else DEFAULT

    def submit(form):
        who, model, effort = form["provider"], form["model"].value.strip(), form["effort"].value
        if _model_error(model):
            return _model_error(model)
        flags = (["--model", model] if model else []) + (["--effort", effort] if effort != DEFAULT else [])
        if who.changed:
            calls = [["architect", who.value] + flags]
        else:
            m, e = form["model"], form["effort"]
            if not m.changed and not e.changed:
                app.say("nothing changed")
                return None
            if (m.changed and not model) or (e.changed and effort == DEFAULT):
                # orch cannot clear one field, so start over and keep the rest
                calls = [["architect", "--reset"], ["architect", who.value] + flags]
            else:
                calls = [["architect", who.value] + (["--model", model] if m.changed else [])
                         + (["--effort", effort] if e.changed else [])]
        return _apply(app, calls, "saved. " + RESTART)

    app.modal = Form("Architect", [
        Field("provider", "provider", provider, "choice", PROVIDERS),
        Field("model", "model", saved.get("model") or "", hint="empty uses the CLI or config default"),
        Field("effort", "effort", saved.get("effort") or DEFAULT, "choice", (DEFAULT,) + RUN_EFFORTS),
    ], submit, note=RESTART, on_change=on_change)


def edit_cell(app, lane, effort):
    saved = saved_cell(app, lane, effort)
    shown = ((app.models.get("lanes") or {}).get(lane) or {}).get(effort) or {}

    def submit(form):
        m, e = form["model"], form["effort"]
        model, run_effort = m.value.strip(), e.value
        if _model_error(model):
            return _model_error(model)
        if not m.changed and not e.changed:
            app.say("nothing changed")
            return None
        base = ["model", lane, effort]
        if (m.changed and not model) or (e.changed and run_effort == DEFAULT):
            calls = [base + ["--reset"]]
            keep = ([model] if model else []) + (["--effort", run_effort] if run_effort != DEFAULT else [])
            if keep:
                calls.append(base + keep)
        else:
            calls = [base + ([model] if m.changed else []) + (["--effort", run_effort] if e.changed else [])]
        return _apply(app, calls, "saved %s %s, used by the next task" % (lane, effort))

    app.modal = Form("%s, %s effort tasks" % (lane, effort), [
        Field("model", "model", saved.get("model") or "",
              hint="empty uses the default (now %s)" % (shown.get("model") or DEFAULT)),
        Field("effort", "run effort", saved.get("effort") or DEFAULT, "choice", (DEFAULT,) + RUN_EFFORTS),
    ], submit)


def reset_models(app, lane=None, effort=None):
    args = ["architect", "--reset"] if lane is None else ["model", lane, effort, "--reset"]
    what = "the architect" if lane is None else "%s %s" % (lane, effort)

    def yes():
        error = _apply(app, [args], "%s back to defaults" % what)
        if error:
            app.say(error, error=True)

    app.modal = Confirm("Reset", ["Reset %s to the config default?" % what], yes)
