"""Reads the file based board and turns it into rows. Nothing here draws or writes."""
import json
import os
import time
from pathlib import Path

ARCHITECT = "architect"
TABS = ("QUEUED", "RUNNING", "REVIEW", "ISSUES", "HISTORY")
TAB_OF = {"queued": 0, "running": 1, "review": 2, "blocked": 3, "failed": 3, "done": 4, "cancelled": 4}
COLUMNS = ("QUEUED", "RUNNING", "REVIEW", "DONE")
COLUMN_OF = {"queued": 0, "blocked": 0, "running": 1, "review": 2, "done": 3, "failed": 3, "cancelled": 3}
ACTIVE = ("working", "planning", "reviewing")
TASK_EFFORTS = ("low", "medium", "high")
PROVIDER_OF = {"codex": "codex", "gemini": "gemini", "sonnet": "claude"}


def workers():
    return (os.environ.get("ORCH_WORKERS") or "codex gemini sonnet").split()


def ident(name):
    """Old records call the team lead 'claude'; the board id is 'architect'."""
    return ARCHITECT if name == "claude" else name


def read_json(path, default=None):
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            value = json.load(fh)
    except (OSError, ValueError):
        return default
    return value if isinstance(value, dict) else default


def number(value, default=0):
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) else default


def normalise(task):
    """Give every field the dashboard reads a safe type."""
    t = dict(task)
    for key in ("id", "title", "body", "result", "cwd", "accept", "model", "model_override", "run_effort"):
        t[key] = str(t.get(key) or "")
    t["status"] = t.get("status") if t.get("status") in TAB_OF else "queued"
    t["to"] = ident(str(t.get("to") or "any"))
    t["from"] = ident(str(t.get("from") or "user"))
    t["effort"] = str(t.get("effort") or "medium")
    t["priority"] = number(t.get("priority"), 2)
    for key in ("created", "updated", "started", "finished"):
        t[key] = number(t.get(key))
    for key in ("deps", "files"):
        t[key] = [str(x) for x in t.get(key) or []] if isinstance(t.get(key), list) else []
    t["notes"] = [n for n in t.get("notes") or [] if isinstance(n, dict)] if isinstance(t.get("notes"), list) else []
    return t


class Store:
    """Direct, read only access to the state folder."""

    def __init__(self, home):
        self.home = Path(home)
        self.state = self.home / "state"
        self._cache = {}

    def tasks(self):
        cache, out = {}, []
        for path in sorted((self.state / "tasks").glob("T-*.json")):
            try:
                info = path.stat()
            except OSError:
                continue
            stamp = (info.st_mtime_ns, info.st_size, info.st_ino)
            old = self._cache.get(path.name)
            if old and old[0] == stamp:
                task = old[1]
            else:
                raw = read_json(path)
                if not raw or not raw.get("id"):
                    continue
                task = normalise(raw)
            cache[path.name] = (stamp, task)
            out.append(task)
        self._cache = cache
        return out

    def agents(self):
        folder = self.state / "agents"
        out = {name: read_json(folder / (name + ".json"), {}) for name in workers()}
        lead = read_json(folder / "architect.json") or read_json(folder / "claude.json", {})
        out[ARCHITECT] = lead
        return out

    def events(self, limit=300):
        try:
            with open(self.state / "events.jsonl", "rb") as fh:
                fh.seek(0, 2)
                size = fh.tell()
                fh.seek(max(0, size - 120000))
                lines = fh.read().decode("utf-8", "replace").split("\n")
        except OSError:
            return []
        out = []
        for line in lines[-limit:]:
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if isinstance(event, dict):
                for key in ("from", "to"):
                    event[key] = ident(str(event.get(key) or ""))
                event["ts"] = number(event.get("ts"))
                out.append(event)
        return out

    def settings(self):
        return read_json(self.home / "settings.json", {})

    def log_path(self, tid):
        return self.state / "logs" / (tid + ".log")


def tail_lines(path, count, chunk=64000):
    try:
        with open(path, "rb") as fh:
            fh.seek(0, 2)
            size = fh.tell()
            fh.seek(max(0, size - chunk))
            data = fh.read().decode("utf-8", "replace")
    except OSError:
        return []
    return data.split("\n")[-count:]


_transcript = {}


def claude_model(session):
    """(model, effort) of Claude's latest reply, from its session transcript."""
    if not session or not str(session).replace("-", "").isalnum():
        return None, None
    if _transcript.get("missing") == session and time.time() < _transcript["until"]:
        return None, None
    try:
        path = _transcript.get("path")
        if not path or path.stem != session:
            path = next((Path.home() / ".claude" / "projects").glob("*/%s.jsonl" % session))
            _transcript.update(path=path, size=None, val=(None, None))
        size = path.stat().st_size
        if size != _transcript["size"]:
            _transcript["size"] = size
            for line in reversed(tail_lines(path, 2000, 400000)):
                if '"assistant"' not in line:
                    continue
                try:
                    record = json.loads(line)
                except ValueError:
                    continue
                model = (record.get("message") or {}).get("model") or ""
                if record.get("type") == "assistant" and not record.get("isSidechain") and model.startswith("claude"):
                    _transcript["val"] = (model, record.get("effort"))
                    break
        return _transcript["val"]
    except (OSError, StopIteration):
        # searching every project folder on every frame would be wasteful
        _transcript.update(missing=session, until=time.time() + 5)
        return None, None


def duration(seconds):
    s = max(0, int(seconds))
    if s < 60:
        return "%ds" % s
    if s < 3600:
        return "%dm%02ds" % (s // 60, s % 60)
    if s < 86400:
        return "%dh%02dm" % (s // 3600, s % 3600 // 60)
    return "%dd%02dh" % (s // 86400, s % 86400 // 3600)


def _order(t):
    if t["status"] == "queued":
        return (0, t["priority"], t["created"], t["id"])
    return (1, 0, -(t["finished"] if t["status"] in ("done", "cancelled") and t["finished"] else t["updated"]), t["id"])


def groups(tasks):
    """The five overview tabs."""
    out = [[] for _ in TABS]
    for t in tasks:
        out[TAB_OF[t["status"]]].append(t)
    for bucket in out:
        bucket.sort(key=_order)
    return out


def columns(tasks):
    """The four kanban columns."""
    out = [[] for _ in COLUMNS]
    for t in tasks:
        out[COLUMN_OF[t["status"]]].append(t)
    for bucket in out:
        bucket.sort(key=_order)
    return out


def agent_state(name, record, now):
    state = str(record.get("status") or "offline")
    beat = number(record.get("heartbeat"))
    if state == "offline" or not beat:
        return state
    if name == ARCHITECT:
        return "idle" if now - beat > 900 else state
    return "stale" if now - beat > 90 else state


def first_line(result):
    """The most telling line of a result: the summary if there is one."""
    lines = [l.strip() for l in (result or "").split("\n") if l.strip()]
    for i, line in enumerate(lines):
        if line.lower().startswith("summary:"):
            rest = line.split(":", 1)[1].strip()
            return rest or (lines[i + 1] if i + 1 < len(lines) else "")
    for line in lines:
        if not line.startswith("#") and not line.lower().startswith("status:"):
            return line
    return ""


def blocked_reason(task):
    for note in reversed(task["notes"]):
        text = str(note.get("text") or "")
        if text.startswith("BLOCKED:"):
            return text[8:].strip()
    return first_line(task["result"])


def reason(task, by_id, agents, now):
    """Why a task is where it is, in a few words."""
    status = task["status"]
    if status == "queued":
        waiting = []
        for dep in task["deps"]:
            other = by_id.get(dep.upper())
            if not other:
                waiting.append(dep + " (removed)")
            elif other["status"] in ("failed", "cancelled", "blocked"):
                waiting.append("%s (%s)" % (dep, other["status"]))
            elif other["status"] != "done":
                waiting.append(dep)
        if waiting:
            return "waits for " + ", ".join(waiting)
        lane = task["to"]
        if lane == ARCHITECT:
            return "for the architect"
        lanes = workers() if lane == "any" else [lane]
        if lane != "any" and lane not in workers():
            return "no such lane"
        states = [agent_state(n, agents.get(n, {}), now) for n in lanes]
        if all(s == "offline" for s in states):
            return "lane offline"
        if all(s in ("offline", "stale") for s in states):
            return "lane stale"
        return "ready"
    if status == "running":
        return "running " + duration(now - task["started"]) if task["started"] else "running"
    if status == "review":
        return "needs your review"
    if status == "failed":
        line = first_line(task["result"])
        return "failed: " + line if line else "failed"
    if status == "blocked":
        line = blocked_reason(task)
        return "blocked: " + line if line else "blocked"
    if status == "done":
        return "done %s ago" % duration(now - task["finished"]) if task["finished"] else "done"
    return "cancelled"


def agent_rows(tasks, agents, now, model_of=claude_model):
    by_id = {t["id"]: t for t in tasks}
    rows = []
    for name in [ARCHITECT] + workers():
        record = agents.get(name, {})
        state = agent_state(name, record, now)
        running = [t for t in tasks if t["to"] == name and t["status"] == "running"]
        current = by_id.get(record.get("task")) or (running[0] if running else None)
        if current and state in ("offline", "idle") and current["status"] != "running":
            current = None
        if name == ARCHITECT:
            provider = str(record.get("provider") or "claude")
            model, effort = model_of(record.get("session")) if provider == "claude" else (None, None)
            model = model or record.get("model")
            effort = effort or record.get("effort")
            queue = sum(t["status"] == "review" for t in tasks)
        else:
            provider = PROVIDER_OF.get(name, name)
            live = current if current and current["status"] == "running" else None
            model = (live and live["model"]) or record.get("model")
            effort = (live["run_effort"] or live["effort"]) if live else None
            queue = sum(t["status"] == "queued" and t["to"] in (name, "any") for t in tasks)
        model = str(model or "")
        if model.startswith("claude-"):
            model = model[7:]
        activity = state
        if current and state in ACTIVE:
            activity = "%s %s" % (state, current["id"])
        rows.append({
            "name": name, "provider": provider, "role": "lead" if name == ARCHITECT else "builder",
            "model": model or "-", "state": state, "activity": activity, "effort": str(effort or "-"),
            "queue": queue, "task": current,
            "elapsed": duration(now - current["started"]) if current and current["started"]
            and current["status"] == "running" else "-",
        })
    return rows


def team_state(rows, tasks):
    if any(t["status"] == "running" for t in tasks) or any(r["state"] in ACTIVE for r in rows):
        return "working"
    if all(r["state"] == "offline" for r in rows):
        return "offline"
    return "idle"


def progress(tasks):
    return (sum(t["status"] == "done" for t in tasks),
            sum(t["status"] != "cancelled" for t in tasks))


def per_minute(tasks, now, minutes=30):
    """Tasks finished (approved) in each of the last minutes, oldest first."""
    bins = [0] * minutes
    for t in tasks:
        if t["status"] == "done" and t["finished"]:
            back = int(now // 60 - t["finished"] // 60)
            if 0 <= back < minutes:
                bins[minutes - 1 - back] += 1
    return bins


def spark(bins):
    peak = max(bins, default=0) or 1
    return "".join("▁▂▃▄▅▆▇█"[max(1, 7 * v // peak)] if v else "·" for v in bins)


def age(ts, now=None):
    return duration((now or time.time()) - ts) if ts else "-"
