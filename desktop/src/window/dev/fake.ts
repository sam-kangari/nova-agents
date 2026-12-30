// A stand-in for the main process: the sample board, changed in memory.
import "./board.js";
import { CODE_BAD_INPUT } from "../../shared/types.ts";
import type {
  Actions, Agent, ArchitectChat, ArchitectNudge, ArchitectState, BoardState, Bridge, Effort, OpenProject, ProjectStatus, RecentProject,
  Result, Snapshot, Status, Task, TeamEvent, TeamState,
} from "../../shared/types.ts";
import { isClaudeWorker } from "../lib/agents.ts";
import { applyPlace, queued } from "../lib/queue.ts";

export type FakeState = "normal" | "empty" | "lost" | "busy" | "quit" | "welcome";

interface Sample {
  BOARD: Snapshot;
  LOG: string[];
  DIFF: string;
}

export interface Fake {
  bridge: Bridge;
  /** Every call that changes something, oldest first. */
  calls: unknown[][];
  /** What the window reported as drawn. */
  drawn: number;
  sent: number;
  /** Makes the architect print, as the real CLI would. */
  print(text: string): void;
  /** Queues a message from an agent waiting for the person to send or dismiss. */
  nudge(from: string, text: string): void;
  quit(): void;
}

function listeners<T>() {
  const set = new Set<(value: T) => void>();
  return {
    on(listener: (value: T) => void) {
      set.add(listener);
      return () => void set.delete(listener);
    },
    emit(value: T) {
      for (const listener of set) listener(value);
    },
    get size() {
      return set.size;
    },
  };
}

/** The sample's times are fixed; move them so that they end now. */
function shifted(sample: Snapshot): Snapshot {
  const offset = Date.now() / 1000 - sample.now;
  return JSON.parse(JSON.stringify(sample), (_key, value) =>
    typeof value === "number" && value > 1.7e9 ? value + offset : value) as Snapshot;
}

const BANNER = [
  "\x1b[1;35m✻ Architect preview\x1b[0m  \x1b[2mharbor-shop\x1b[0m",
  "",
  "\x1b[2mYou lead the team. Plan the work, hand it out, check it.\x1b[0m",
  "",
  "\x1b[36m●\x1b[0m Read the board: 2 tasks running, 2 waiting for review.",
  "\x1b[36m●\x1b[0m \x1b[32morch result T-0011\x1b[0m",
  "  Checkout form: 48 tests pass. Waiting for your approval.",
  "",
  "\x1b[33m>\x1b[0m ",
].join("\r\n");

const RECENT: (RecentProject & { status: ProjectStatus })[] = [
  { path: "/Users/you/projects/harbor-shop", name: "harbor-shop", opened: Date.now(), missing: false, status: "ready" },
  { path: "/Users/you/projects/clients/2026/a-folder-with-a-rather-long-name/old-site", name: "old-site", opened: Date.now() - 1e8, missing: false, status: "oldEngine" },
  { path: "/Users/you/projects/notes app", name: "notes app", opened: Date.now() - 2e8, missing: false, status: "notInstalled" },
  { path: "/Users/you/projects/gone", name: "gone", opened: Date.now() - 3e8, missing: true, status: "notInstalled" },
];

/** The preview's chat that the CLI no longer has. */
export const GONE_CHAT = "preview-gone";

function sampleChats(now: number): ArchitectChat[] {
  const chat = (id: string, provider: ArchitectChat["provider"], title: string, age: number): ArchitectChat =>
    ({ id, provider, title, started: now - age - 900, last: now - age });
  return [
    chat("preview-checkout", "claude", "Add gift cards to checkout", 2 * 3600),
    chat("preview-untitled", "codex", "", 26 * 3600),
    chat("preview-search", "gemini", "Make the product search forgive typing mistakes and suggest close matches", 3 * 86400),
    chat(GONE_CHAT, "claude", "An old payment experiment (cannot be opened)", 12 * 86400),
  ];
}

export function createFake(state: FakeState, arch?: "off" | "running" | "ended" | "failed", saved?: "none" | "old"): Fake {
  const sample = window as unknown as Sample;
  const data = shifted(sample.BOARD);
  const stale = state === "lost";
  const archStart = arch ?? (state === "empty" || state === "busy" || state === "welcome" ? "off" : "running");

  if (state === "empty") {
    data.tasks = [];
    data.events = [];
    for (const agent of data.agents) {
      if (agent.heartbeat && agent.enabled) Object.assign(agent.heartbeat, { status: "idle", task: null, note: "waiting for tasks" });
    }
    if (data.architect.heartbeat) data.architect.heartbeat.note = "waiting for a goal";
  }
  if (state === "busy") data.team.owner = "tmux";
  if (saved !== "old") {
    data.architect.chats = saved === "none" || state === "empty" ? [] : sampleChats(Date.now() / 1000);
  }

  const board = listeners<BoardState>();
  const teamStates = listeners<TeamState>();
  const teamEvents = listeners<TeamEvent>();
  const output = listeners<string>();
  const archStates = listeners<ArchitectState>();
  const nudgeEvents = listeners<ArchitectNudge[]>();
  const opened = listeners<OpenProject | null>();
  const quitting = listeners<void>();

  let team: TeamState = state === "busy" ? { status: "busyElsewhere", owner: "tmux", run: "demo" }
    : state === "welcome" ? { status: "off" } : { status: "running" };
  let architect: ArchitectState =
    archStart === "running" ? { status: "running", provider: "claude" }
    : archStart === "ended" ? { status: "ended", code: 1 }
    : archStart === "failed" ? { status: "failed", message: "claude was not found. Install it, then start again." }
    : { status: "off" };
  let history = archStart === "running" || archStart === "ended" ? BANNER : "";
  let attached = false;
  let nudges: ArchitectNudge[] = [];
  let nextNudge = 1;
  let current: OpenProject | null = state === "welcome" ? null : { path: RECENT[0]!.path, name: "harbor-shop" };
  let logCount = Math.min(6, sample.LOG.length);
  const recent = RECENT.map((p) => ({ ...p }));
  const trash = new Map<string, Task>();

  const snapshot = (): Snapshot => {
    const copy = structuredClone(data);
    copy.now = Date.now() / 1000;
    for (const status of Object.keys(copy.counts) as Status[]) {
      copy.counts[status] = copy.tasks.filter((t) => t.status === status).length;
    }
    return copy;
  };
  const boardState = (): BoardState =>
    ({ snapshot: snapshot(), stale, error: stale ? "the engine did not answer" : null });
  const changed = () => setTimeout(() => board.emit(boardState()), 30);

  const fake: Fake = {
    bridge: undefined as unknown as Bridge,
    calls: [],
    drawn: 0,
    sent: 0,
    print(text) {
      history += text;
      if (attached) {
        fake.sent += text.length;
        output.emit(text);
      }
    },
    nudge(from, text) {
      nudges = [...nudges, { id: nextNudge++, from, text }];
      nudgeEvents.emit(nudges);
    },
    quit: () => quitting.emit(),
  };
  const note = (...call: unknown[]) => fake.calls.push(call);

  const ok = (stdout = ""): Result => ({ ok: true, stdout });
  const no = (message: string, code = 1): Result => ({ ok: false, code, message });
  const find = (id: string) => data.tasks.find((t) => t.id === id);
  const event = (type: string, task: Task | null, text: string, from = "user") => {
    data.events.push({ ts: Date.now() / 1000, type, from, to: task?.to ?? null, text, task: task?.id ?? null });
  };
  const release = (id: string) => {
    for (const agent of data.agents) {
      if (agent.heartbeat?.task === id) Object.assign(agent.heartbeat, { status: "idle", task: null, note: "waiting for tasks" });
    }
  };
  /** Runs a change on one task, the way the engine would refuse or record it. */
  const onTask = (id: string, run: (task: Task) => Result | void): Promise<Result> => {
    const task = find(id);
    if (!task) return Promise.resolve(no(`no such task: ${id}`));
    const result = run(task) ?? ok();
    if (result.ok) {
      task.updated = Date.now() / 1000;
      changed();
    }
    return Promise.resolve(result);
  };
  /** A run that was still open ends the way the task leaves it. */
  const finishRun = (task: Task, outcome: string) => {
    // Like the engine: a task from before runs were kept gets one before its times are cleared.
    if (!task.runs?.length && task.started) {
      const running = task.status === "running";
      task.runs = [{
        agent: task.to, model: task.model, effort: task.effort, started: task.started,
        finished: running ? null : task.finished, outcome: running ? null : task.status,
      }];
    }
    const run = task.runs?.findLast((r) => r.finished == null);
    if (task.status === "running" && run) Object.assign(run, { finished: Date.now() / 1000, outcome });
  };
  const setStatus = (task: Task, status: Status, type: string, text: string) => {
    release(task.id);
    finishRun(task, status === "queued" ? "requeued" : status);
    task.status = status;
    task.finished = status === "queued" ? null : Date.now() / 1000;
    if (status === "queued") task.started = null;
    delete (task as Task & { order?: number }).order;
    event(type, task, text);
  };
  const expectStatus = (task: Task, expected: Status): Result | null =>
    task.status === expected ? null : no(`${task.id} is now ${task.status}, so nothing was changed.`);
  const modelOf = (to: string, effort: Effort) => data.agents.find((a) => a.id === to)?.models[effort].model ?? null;

  const actions: Actions = {
    add(fields) {
      note("add", fields);
      const last = Math.max(19, ...data.tasks.map((t) => Number(t.id.slice(2))));
      const now = Date.now() / 1000;
      const task: Task = {
        id: `T-${String(last + 1).padStart(4, "0")}`, title: fields.title, body: fields.body ?? "", to: fields.to,
        from: "user", status: "queued", priority: fields.priority ?? 2, effort: fields.effort ?? "medium",
        model: null, model_override: fields.model || null, deps: fields.deps ?? [], files: fields.files ?? [],
        cwd: fields.cwd ?? "", accept: fields.accept ?? "", created: now, updated: now, started: null, finished: null,
        attempts: 0, result: "", notes: [], runs: [],
      };
      data.tasks.push(task);
      event("add", task, task.title);
      changed();
      return Promise.resolve(ok(`${task.id}\n`));
    },
    edit(id, changes) {
      note("edit", id, changes);
      return onTask(id, (task) => {
        if (task.status === "running") return no("task is running; cancel first before editing");
        const { model, ...rest } = changes;
        if (rest.priority !== undefined) delete (task as Task & { order?: number }).order;
        Object.assign(task, rest);
        if (model !== undefined) task.model_override = model || null;
        event("edit", task, "edited");
      });
    },
    approve(id, expected, noteText) {
      note("approve", id, expected, noteText);
      return onTask(id, (task) => {
        const mismatch = expectStatus(task, expected);
        if (mismatch) return mismatch;
        setStatus(task, "done", "approve", noteText || "approved");
      });
    },
    sendBack(id, expected, text, retry) {
      note("sendBack", id, expected, text, retry);
      return onTask(id, (task) => {
        const mismatch = expectStatus(task, expected);
        if (mismatch) return mismatch;
        setStatus(task, "queued", "reject", text);
        task.notes.push({ from: "user", ts: Date.now() / 1000, text: `CHANGES REQUESTED: ${text}` });
      });
    },
    continueTask(id, expected, text, retry) {
      note("continueTask", id, expected, text, retry);
      return onTask(id, (task) => {
        const mismatch = expectStatus(task, expected);
        if (mismatch) return mismatch;
        if (task.status === "queued" || task.status === "running") return no(`${id} is ${task.status}, so it cannot be continued.`);
        if (!text.trim()) return no("say what should happen next");
        setStatus(task, "queued", "continue", text);
        task.notes.push({ from: "user", ts: Date.now() / 1000, text: `FOLLOW UP: ${text}` });
        if (retry?.to) task.to = retry.to;
        if (retry?.effort) task.effort = retry.effort;
        if (retry?.model !== undefined) task.model_override = retry.model || null;
      });
    },
    requeue(id, expected, retry) {
      note("requeue", id, expected, retry);
      return onTask(id, (task) => {
        const mismatch = expectStatus(task, expected);
        if (mismatch) return mismatch;
        setStatus(task, "queued", "requeue", "requeued");
      });
    },
    cancel(id, expected, reason) {
      note("cancel", id, expected, reason);
      return onTask(id, (task) => {
        const mismatch = expectStatus(task, expected);
        if (mismatch) return mismatch;
        setStatus(task, "cancelled", "cancel", reason ? `cancelled: ${reason}` : "cancelled");
      });
    },
    remove(id, options) {
      note("remove", id, options);
      const task = find(id);
      if (!task) return Promise.resolve(no(`no such task: ${id}`));
      if (task.status === "running") return Promise.resolve(no("task is running; cancel first before removing"));
      const waiting = data.tasks.filter((t) => t.deps.includes(id) && !["done", "cancelled", "failed"].includes(t.status));
      if (waiting.length && !options?.force) {
        return Promise.resolve(no(`unfinished tasks depend on ${id}: ${waiting.map((t) => t.id).join(", ")}; use --force`));
      }
      for (const other of waiting) other.deps = other.deps.filter((d) => d !== id);
      trash.set(id, task);
      data.tasks = data.tasks.filter((t) => t !== task);
      release(id);
      changed();
      return Promise.resolve(ok());
    },
    restore(id) {
      note("restore", id);
      const task = trash.get(id);
      if (!task) return Promise.resolve(no(`no such task in trash: ${id}`));
      trash.delete(id);
      data.tasks.push(task);
      changed();
      return Promise.resolve(ok());
    },
    setModel(id, effort, change) {
      note("setModel", id, effort, change);
      const agent = data.agents.find((a) => a.id === id);
      if (!agent) return Promise.resolve(no(`no such agent: ${id}`));
      const cell = agent.models[effort];
      if ("reset" in change) {
        const original = sample.BOARD.agents.find((a) => a.id === id);
        agent.models[effort] = { ...(original ? original.models[effort] : cell), source: "config" };
      } else if (change.model !== undefined) {
        if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/.test(change.model)) {
          return Promise.resolve(no(`not a model name: ${change.model}`, CODE_BAD_INPUT));
        }
        agent.models[effort] = { ...cell, model: change.model, source: "settings" };
      }
      changed();
      return Promise.resolve(ok());
    },
    setAgentEnabled(id, enabled) {
      note("setAgentEnabled", id, enabled);
      const agent = data.agents.find((a) => a.id === id);
      if (!agent) return Promise.resolve(no(`no such agent: ${id}`));
      agent.enabled = enabled;
      if (agent.heartbeat && agent.heartbeat.status !== "working") {
        Object.assign(agent.heartbeat, { status: enabled ? "idle" : "off", note: enabled ? "waiting for tasks" : "turned off" });
      }
      changed();
      return Promise.resolve(ok());
    },
    setConfig: (key, value) => {
      note("setConfig", key, value);
      return Promise.resolve(ok());
    },
    setArchitect(choice) {
      note("setArchitect", choice);
      data.architect.provider = "reset" in choice ? "claude" : choice.provider;
      changed();
      return Promise.resolve(ok());
    },
    move(id, place) {
      note("move", id, place);
      return onTask(id, (task) => {
        const other = find("before" in place ? place.before : place.after);
        if (!other || other.status !== "queued" || task.status !== "queued") return no("both tasks must be queued");
        const order = applyPlace(queued(data.tasks).map((t) => t.id), id, place);
        task.priority = other.priority;
        const start = Math.min(...data.tasks.map((t) => t.created));
        order.forEach((each, at) => Object.assign(find(each)!, { order: start + at }));
        event("move", task, "moved");
      });
    },
    addAgent(agent) {
      note("addAgent", agent);
      if (data.agents.some((a) => a.id === agent.id)) return Promise.resolve(no(`agent already exists: ${agent.id}`));
      if (data.agents.length >= 8) return Promise.resolve(no("at most 8 agents are allowed"));
      const cell = { model: agent.model, source: "settings" as const };
      const added: Agent = {
        id: agent.id, type: agent.type, role: "builder", enabled: true, builtin: false, command: "", bin: "codex",
        heartbeat: null,
        models: { low: { ...cell, effort: "low" }, medium: { ...cell, effort: "medium" }, high: { ...cell, effort: "high" } },
      };
      data.agents.push(added);
      changed();
      return Promise.resolve(ok());
    },
    removeAgent(id) {
      note("removeAgent", id);
      if (data.tasks.some((t) => t.to === id && ["queued", "blocked", "running"].includes(t.status))) {
        return Promise.resolve(no("agent has queued, blocked, or running tasks"));
      }
      data.agents = data.agents.filter((a) => a.id !== id);
      changed();
      return Promise.resolve(ok());
    },
  };

  const setTeam = (next: TeamState) => {
    team = next;
    teamStates.emit(next);
  };
  const setArch = (next: ArchitectState) => {
    architect = next;
    archStates.emit(next);
  };
  const say = (text: string) => fake.print(text.replaceAll("\n", "\r\n"));
  let typed = "";

  // Free agents pick up ready tasks, and running ones print, so that it feels alive.
  setInterval(() => {
    if (team.status !== "running" || stale) return;
    let claimed = false;
    for (const agent of data.agents) {
      if (!agent.enabled || isClaudeWorker(agent) || data.tasks.some((t) => t.status === "running" && t.to === agent.id)) continue;
      const task = queued(data.tasks).find((q) => (q.to === agent.id || q.to === "any")
        && q.deps.every((id) => find(id)?.status === "done"));
      if (!task) continue;
      Object.assign(task, {
        status: "running", to: agent.id, started: Date.now() / 1000, updated: Date.now() / 1000,
        model: modelOf(agent.id, task.effort),
      });
      agent.heartbeat = { status: "working", task: task.id, note: "starting" };
      (task.runs ??= []).push({
        agent: agent.id, model: task.model, effort: task.effort, started: task.started!, finished: null, outcome: null,
      });
      event("claim", task, "started", agent.id);
      claimed = true;
    }
    if (claimed) changed();
  }, 2500);
  setInterval(() => {
    if (team.status !== "running" || stale || find("T-0014")?.status !== "running") return;
    if (logCount >= sample.LOG.length) return;
    logCount += 1;
    teamEvents.emit({ ts: Date.now() / 1000, run: "demo", type: "worker_output", agent: "codex", text: sample.LOG[logCount - 1]! });
  }, 4000);

  const LOG_ENDS: Record<string, string> = {
    review: "· Bash: npm test\n48 passed\n## RESULT\n",
    failed: "· Bash: npm test\nStill running after 45 minutes. Stopped.\n",
    blocked: "Looking for data/customers.csv\nThe file is not there.\n",
    done: "· Bash: npm test\n48 passed\n",
  };

  fake.bridge = {
    platform: "darwin",
    actions,
    board: { current: () => Promise.resolve(boardState()), onChange: board.on },
    team: {
      start() {
        note("team.start");
        setTeam({ status: "starting" });
        return new Promise((resolve) => setTimeout(() => {
          data.team = { ...data.team, live: true, owner: "app" };
          setTeam({ status: "running" });
          changed();
          resolve(team);
        }, 500));
      },
      stop() {
        note("team.stop");
        setTeam({ status: "stopping" });
        return new Promise((resolve) => setTimeout(() => {
          for (const task of data.tasks.filter((t) => t.status === "running")) setStatus(task, "queued", "requeue", "team stopped");
          data.team = { ...data.team, live: false, owner: null };
          setTeam({ status: "off" });
          changed();
          resolve(team);
        }, 500));
      },
      state: () => Promise.resolve(team),
      output: (agent) => Promise.resolve(agent === "codex" ? sample.LOG.slice(0, logCount) : []),
      onState: teamStates.on,
      onEvent: teamEvents.on,
    },
    architect: {
      state: () => Promise.resolve(architect),
      start(size, goal, chat) {
        note("architect.start", size, goal, chat);
        const found = data.architect.chats?.find((c) => c.id === chat);
        if (chat && !found) {
          const refused: ArchitectState = { status: "failed", message: "That chat is no longer in the list.", reopenFailed: true };
          if (architect.status !== "running") setArch(refused);
          return Promise.resolve(refused);
        }
        history = "";
        const run: ArchitectState = found
          ? { status: "running", provider: found.provider, chat: found.id }
          : { status: "running", provider: data.architect.provider };
        setArch(run);
        if (found) {
          found.last = Date.now() / 1000;
          changed();
        }
        setTimeout(() => {
          if (architect !== run) return;
          if (chat === GONE_CHAT) {
            say(`No conversation found with session ID: ${chat}\n`);
            setArch({ status: "ended", code: 1, reopenFailed: true });
            return;
          }
          say(BANNER);
          if (goal) say(`${goal}\n\n\x1b[36m●\x1b[0m I will split this into tasks.\n\x1b[33m>\x1b[0m `);
        }, 60);
        return Promise.resolve(architect);
      },
      forgetChat(id) {
        note("architect.forgetChat", id);
        if (data.architect.chats) data.architect.chats = data.architect.chats.filter((c) => c.id !== id);
        changed();
        return Promise.resolve(ok());
      },
      stop() {
        note("architect.stop");
        setArch({ status: "off" });
        return Promise.resolve(architect);
      },
      sendGoal(text) {
        note("architect.sendGoal", text);
        if (architect.status !== "running") return Promise.resolve(no("the architect is not running"));
        say(`${text}\n\n\x1b[36m●\x1b[0m I will split this into tasks.\n\x1b[33m>\x1b[0m `);
        return Promise.resolve(ok());
      },
      openPhone() {
        note("architect.openPhone");
        return Promise.resolve(ok());
      },
      history() {
        attached = true;
        return Promise.resolve(history);
      },
      write(text) {
        note("architect.write", text);
        for (const key of text) {
          if (key === "\r") {
            say(`\n\x1b[2mThe preview has no real CLI. You typed: ${typed}\x1b[0m\n\x1b[33m>\x1b[0m `);
            typed = "";
          } else if (key === "\x7f") {
            if (typed) say("\b \b");
            typed = typed.slice(0, -1);
          } else if (key >= " ") {
            typed += key;
            say(key);
          }
        }
      },
      resize: (cols, rows) => void note("architect.resize", cols, rows),
      drawn: (characters) => void (fake.drawn += characters),
      onData(listener) {
        const off = output.on(listener);
        return () => {
          off();
          if (!output.size) attached = false;
        };
      },
      onState: archStates.on,
      nudges: () => Promise.resolve(nudges),
      onNudges: nudgeEvents.on,
      answerNudge(id, send) {
        note("architect.answerNudge", id, send);
        const found = nudges.find((n) => n.id === id);
        if (!found) return Promise.resolve(no("That message is no longer waiting."));
        if (send) {
          if (architect.status !== "running") return Promise.resolve(no("the architect is not running"));
          say(`[message from ${found.from}] ${found.text}\n\x1b[33m>\x1b[0m `);
        }
        nudges = nudges.filter((n) => n.id !== id);
        nudgeEvents.emit(nudges);
        return Promise.resolve(ok());
      },
    },
    task: {
      log(id) {
        note("task.log", id);
        const task = find(id);
        if (!task) return Promise.resolve({ text: "", truncated: false });
        const text = task.status === "running" && id === "T-0014" ? sample.LOG.slice(0, logCount).join("\n")
          : task.status === "running" ? "Reading the task\n· Bash: npm test\n"
          : LOG_ENDS[task.status] ?? "";
        return Promise.resolve({ text, truncated: false });
      },
      changes(id) {
        note("task.changes", id);
        return Promise.resolve({ diff: id === "T-0011" ? sample.DIFF : "", truncated: false, problem: null });
      },
    },
    projects: {
      list: () => Promise.resolve(recent.map(({ status: _status, ...rest }) => rest)),
      current: () => Promise.resolve(current),
      choose() {
        note("projects.choose");
        return Promise.resolve({ path: "/Users/you/projects/sam's new idea", status: "notInstalled" });
      },
      inspect: (folder) => Promise.resolve(recent.find((p) => p.path === folder)?.status ?? "ready"),
      open(folder) {
        note("projects.open", folder);
        current = { path: folder, name: folder.slice(folder.lastIndexOf("/") + 1) };
        data.project = { name: current.name, root: folder };
        setTimeout(() => opened.emit(current), 30);
        return Promise.resolve({ ok: true });
      },
      close() {
        note("projects.close");
        if (team.status === "running") return Promise.resolve({ ok: false, message: "Stop the team first, then change project." });
        current = null;
        setTimeout(() => opened.emit(null), 30);
        return Promise.resolve({ ok: true });
      },
      remove(folder) {
        note("projects.remove", folder);
        recent.splice(recent.findIndex((p) => p.path === folder), 1);
        return Promise.resolve();
      },
      onOpen: opened.on,
    },
    tools: {
      discover: () => Promise.resolve({
        path: "/opt/homebrew/bin:/usr/bin",
        fromShell: true,
        clis: {
          claude: "/opt/homebrew/bin/claude", codex: "/opt/homebrew/bin/codex", agy: null,
          ollama: "/usr/local/bin/ollama", python3: "/usr/bin/python3", node: "/opt/homebrew/bin/node", git: "/usr/bin/git",
        },
      }),
      localModels: () => Promise.resolve(["qwen2.5-coder:14b", "llama3.3:8b", "gpt-oss:20b"]),
      matchLocal: () => Promise.resolve({
        machine: {
          chip: "Apple M1 Pro", arch: "arm64", memoryGb: 16,
          gpu: { kind: "apple", name: "Apple M1 Pro", memoryGb: 16 }, freeDiskGb: 120,
        },
        usableGb: 10.7, contextTokens: 64000, ollama: "ready", best: "qwen3.5:9b", listDate: "2026-12-31",
        models: [
          { model: "qwen3.5:9b", name: "Qwen 3.5 9B", about: "Small all-round model that can use tools.", downloadGb: 7.6, needGb: 10.6, fit: "tight", installed: false, diskOk: true },
          { model: "gpt-oss:20b", name: "gpt-oss 20B", about: "Open model from OpenAI for reasoning and tools.", downloadGb: 14, needGb: 17, fit: "no", installed: true, diskOk: true },
        ],
      }),
    },
    app: {
      copy(text) {
        note("app.copy", text);
        // The pretend user runs the steps: every folder is ready afterwards.
        for (const project of recent) if (!project.missing) project.status = "ready";
        return navigator.clipboard?.writeText(text).catch(() => {}) ?? Promise.resolve();
      },
      onQuitRequest(listener) {
        const off = quitting.on(listener);
        return off;
      },
      answerQuit: (choice) => void note("app.answerQuit", choice),
    },
  };
  if (state === "quit") setTimeout(fake.quit, 600);
  return fake;
}
