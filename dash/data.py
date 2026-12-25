"""Reads the file based board and turns it into rows. Nothing here draws or writes."""
import json
import math
import os
import re
import time
from pathlib import Path

ARCHITECT = "architect"
TABS = ("QUEUED", "RUNNING", "REVIEW", "ISSUES", "HISTORY")
TAB_OF = {"queued": 0, "running": 1, "review": 2, "blocked": 3, "failed": 3, "done": 4, "cancelled": 4}
COLUMNS = ("QUEUED", "RUNNING", "REVIEW", "DONE")
COLUMN_OF = {"queued": 0, "blocked": 0, "running": 1, "review": 2, "done": 3, "failed": 3, "cancelled": 3}
ACTIVE = ("working", "planning", "reviewing")
TASK_EFFORTS = ("low", "medium", "high")
BUILTINS = {"codex": "codex", "gemini": "gemini", "sonnet": "claude"}  # lane: type
ADDED_TYPES = ("claude", "codex", "gemini", "ollama", "lmstudio", "custom")
AGENT_ID = re.compile(r"[a-z][a-z0-9_-]{0,15}\Z")
RESERVED = ("architect", "claude", "user", "any", "all")
MAX_AGENTS = 8
STALE_AFTER, LEAD_STALE_AFTER = 90, 900  # seconds without a heartbeat


def workers():
    return (os.environ.get("ORCH_WORKERS") or "codex gemini sonnet").split()


def ident(name):
    """Old records call the team lead 'claude'; the board id is 'architect'."""
    return ARCHITECT if name == "claude" else name


def roster(settings=None):
    """Every worker agent as {id: {type, role, enabled, ...}}: built-in lanes, then added ones.
    "orch agent --json" is the authority; this stands in only when orch cannot answer."""
    saved = (settings or {}).get("agents")
    saved = saved if isinstance(saved, dict) else {}
    lanes = workers()
    added = [n for n, entry in saved.items()
             if n not in BUILTINS and n not in RESERVED and AGENT_ID.match(n)
             and isinstance(entry, dict) and entry.get("type") in ADDED_TYPES]
    out = {}
    for name in list(BUILTINS) + added[:MAX_AGENTS - len(BUILTINS)]:
        entry = saved.get(name) if isinstance(saved.get(name), dict) else {}
        enabled = entry.get("enabled")
        if not isinstance(enabled, bool):
            enabled = name in lanes or name not in BUILTINS
        role = entry.get("role") if name not in BUILTINS else None
        out[name] = {"type": BUILTINS.get(name) or entry["type"], "enabled": enabled,
                     "role": role if isinstance(role, str) and role else "builder",
                     "builtin": name in BUILTINS, "command": "", "bin": ""}
    return out


def from_listing(listing):
    """The answer of "orch agent --json", by agent id and in the same order."""
    out = {}
    for item in listing if isinstance(listing, list) else []:
        if not isinstance(item, dict) or not AGENT_ID.match(str(item.get("id") or "")):
            continue
        out[item["id"]] = {"type": str(item.get("type") or "custom"), "role": str(item.get("role") or "builder"),
                           "enabled": item.get("enabled") is True, "builtin": item.get("builtin") is True,
                           "command": str(item.get("command") or ""), "bin": str(item.get("bin") or "")}
    return out


def local_config(settings):
    """The dashboard and worker options without orch: saved values, else the environment."""
    def section(name):
        value = (settings or {}).get(name)
        return value if isinstance(value, dict) else {}

    def whole(key, variable, fallback):
        value = section("worker").get(key)
        if isinstance(value, int) and not isinstance(value, bool):
            return value
        text = os.environ.get(variable) or ""
        return int(text) if text.isdigit() else fallback

    motion = section("dashboard").get("motion")
    if not isinstance(motion, bool):
        motion = os.environ.get("ORCH_DASH_MOTION", "1") not in ("0", "off")
    return {"dashboard.motion": motion,
            "dashboard.agents": "table" if section("dashboard").get("agents") == "table" else "cards",
            "worker.poll": whole("poll", "ORCH_POLL", 4),
            "worker.timeout_min": whole("timeout_min", "ORCH_TASK_TIMEOUT_MIN", 45)}


def has_pane(record, now, poll):
    """A worker heartbeats from its pane every few polls, and says offline when it stops."""
    beat = number(record.get("heartbeat"))
    return bool(beat) and record.get("status") != "offline" and now - beat <= max(STALE_AFTER, 6 * number(poll, 4))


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
    runs = t.get("runs")
    if not runs and t.get("started") is not None:
        runs = [{"started": t["started"], "finished": t.get("finished")}]
    t["runs"] = [run for run in runs if isinstance(run, dict)] if isinstance(runs, list) else []
    for key in ("created", "updated", "started", "finished"):
        t[key] = number(t.get(key))
    if "order" in t:
        order = t["order"]
        if not (isinstance(order, (int, float)) and not isinstance(order, bool) and math.isfinite(order)):
            t.pop("order", None)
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

    def stamp(self):
        """Changes whenever a file that decides the agents and options does."""
        out = []
        for name in ("settings.json", "config.sh"):
            try:
                info = (self.home / name).stat()
                out.append((info.st_mtime_ns, info.st_size, info.st_ino))
            except OSError:
                out.append(None)
        return tuple(out)

    def agents(self, names):
        folder = self.state / "agents"
        out = {name: read_json(folder / (name + ".json"), {}) for name in names}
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

    def log_mtime(self, tid):
        """When the task last printed something, or 0 without a log."""
        try:
            return self.log_path(tid).stat().st_mtime
        except (OSError, ValueError):
            return 0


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


def task_time(task, now):
    seconds = count = 0
    for run in task["runs"]:
        start = number(run.get("started"), None)
        end = number(run.get("finished"), None)
        if start is None or (end is None and task["status"] != "running"):
            continue
        seconds += max(0, (now if end is None else end) - start)
        count += 1
    return "%s in %d %s" % (duration(seconds, spaced=True), count, "run" if count == 1 else "runs")


def duration(seconds, spaced=False):
    s = max(0, int(seconds))
    if s < 60:
        return "%ds" % s
    gap = " " if spaced else ""
    if s < 3600:
        return ("%dm" + gap + "%02ds") % (s // 60, s % 60)
    if s < 86400:
        return ("%dh" + gap + "%02dm") % (s // 3600, s % 3600 // 60)
    return ("%dd %dh" if spaced else "%dd%02dh") % (s // 86400, s % 86400 // 3600)


def _queue_order(t):
    value = t.get("order")
    if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
        return value
    return t["created"]


def _order(t):
    if t["status"] == "queued":
        return (0, t["priority"], _queue_order(t), t["id"])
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
        return "idle" if now - beat > LEAD_STALE_AFTER else state
    return "stale" if now - beat > STALE_AFTER else state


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


def reason(task, by_id, agents, now, lanes=None):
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
        known = lanes if lanes is not None else {n: {"enabled": True} for n in agents if n != ARCHITECT}
        if lane != "any" and lane not in known:
            return "no such lane"
        able = [n for n in (known if lane == "any" else [lane]) if known[n]["enabled"]]
        if not able:
            return "lane off"
        states = [agent_state(n, agents.get(n, {}), now) for n in able]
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


def agent_rows(tasks, agents, now, model_of=claude_model, lanes=None):
    by_id = {t["id"]: t for t in tasks}
    lanes = roster() if lanes is None else lanes
    rows = []
    for name in [ARCHITECT] + list(lanes):
        lead = name == ARCHITECT
        lane = {} if lead else lanes[name]
        record = agents.get(name, {})
        state = agent_state(name, record, now)
        running = [t for t in tasks if t["to"] == name and t["status"] == "running"]
        current = by_id.get(record.get("task"))
        if running and (not current or current["status"] != "running"):
            current = running[0]
        if current and state in ("offline", "idle") and current["status"] != "running":
            current = None
        enabled = lead or lane["enabled"]
        if not enabled and not running:  # a disabled agent still finishes its task
            state, current = "off", None
        beat = number(record.get("heartbeat"))
        # "live" is the only thing that may animate: a fresh heartbeat and real work
        live = bool(state in ACTIVE and beat and now - beat <= (LEAD_STALE_AFTER if lead else STALE_AFTER)
                    and (lead or (current and current["status"] == "running")))
        if lead:
            provider = str(record.get("provider") or "claude")
            model, effort = model_of(record.get("session")) if provider == "claude" else (None, None)
            model = model or record.get("model")
            effort = effort or record.get("effort")
            queue = sum(t["status"] == "review" for t in tasks)
            done, total = progress(tasks)
        else:
            provider = lane["type"]
            doing = current if current and current["status"] == "running" else None
            model = (doing and doing["model"]) or record.get("model")
            effort = (doing["run_effort"] or doing["effort"]) if doing else None
            queue = sum(t["status"] == "queued" and t["to"] in ((name, "any") if enabled else (name,))
                        for t in tasks)
            mine = [t for t in tasks if t["to"] == name and t["status"] != "cancelled"]
            done, total = sum(t["status"] in ("done", "review") for t in mine), len(mine)
        model = str(model or "")
        if model.startswith("claude-"):
            model = model[7:]
        activity = state
        if current and state in ACTIVE:
            activity = "%s %s" % (state, current["id"])
        rows.append({
            "name": name, "provider": provider, "role": "lead" if lead else lane["role"],
            "model": model or "-", "state": state, "activity": activity, "effort": str(effort or "-"),
            "queue": queue, "task": current, "enabled": enabled, "live": live, "beat": beat,
            "note": str(record.get("note") or ""), "done": done, "total": total,
            "elapsed": duration(now - current["started"]) if current and current["started"]
            and current["status"] == "running" else "-",
        })
    return rows


def team_state(rows, tasks):
    if any(t["status"] == "running" for t in tasks) or any(r["state"] in ACTIVE for r in rows):
        return "working"
    if all(r["state"] in ("offline", "off") for r in rows):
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
