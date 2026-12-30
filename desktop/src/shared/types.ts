// Shapes shared by the core and the window. Data from the engine keeps the
// engine's field names. Only types and plain constants live here.

export type Status = "queued" | "running" | "review" | "blocked" | "done" | "failed" | "cancelled";
export type Effort = "low" | "medium" | "high";
export type RunEffort = "none" | "low" | "medium" | "high" | "xhigh" | "max";
export type Provider = "claude" | "codex" | "gemini";
export type AgentType = "claude" | "codex" | "gemini" | "ollama" | "lmstudio" | "custom";
export type Owner = "tmux" | "app" | "headless";

export interface Note {
  from: string;
  ts: number;
  text: string;
}

/** The last progress an agent reported in one run. */
export interface RunProgress {
  step: number;
  total: number;
  text: string;
  ts: number;
}

export interface TaskRun {
  agent: string;
  model: string | null;
  effort: string;
  started: number;
  finished: number | null;
  outcome: string | null;
  /** What this run handed in. Missing on older boards and engines. */
  result?: string;
  progress?: RunProgress | null;
}

export interface Task {
  id: string;
  title: string;
  body: string;
  to: string;
  from: string;
  status: Status;
  priority: number;
  /** Set once the task was moved. The queue runs by priority, then order or created, then id. */
  order?: number;
  effort: Effort;
  model: string | null;
  model_override: string | null;
  run_effort?: RunEffort;
  deps: string[];
  files: string[];
  cwd: string;
  accept: string;
  created: number;
  updated: number;
  started: number | null;
  finished: number | null;
  attempts: number;
  result: string;
  notes: Note[];
  runs: TaskRun[];
}

export interface Heartbeat {
  name?: string;
  status?: string;
  task?: string | null;
  note?: string;
  heartbeat?: number;
  pid?: number | null;
  model?: string | null;
  effort?: string | null;
  provider?: string | null;
  session?: string | null;
}

export interface ModelCell {
  model: string | null;
  effort: RunEffort;
  source: "settings" | "config";
}

export interface Agent {
  id: string;
  type: AgentType;
  role: string;
  enabled: boolean;
  builtin: boolean;
  command: string;
  bin: string;
  heartbeat: Heartbeat | null;
  models: Record<Effort, ModelCell>;
}

export interface Architect {
  provider: Provider;
  model: string | null;
  effort: RunEffort | null;
  heartbeat: Heartbeat | null;
  /** Chats that can be reopened, newest first. Missing on older engines. */
  chats?: ArchitectChat[];
}

/** One saved chat with the architect. What was said stays with the CLI. */
export interface ArchitectChat {
  id: string;
  provider: Provider;
  /** The first goal on one line, or empty. */
  title: string;
  started: number;
  /** When it was last used. */
  last: number;
}

export interface TeamRecord {
  live: boolean;
  owner: Owner | null;
  run: string | null;
  pid: number | null;
  started: number | null;
}

export interface ConfigValues {
  "dashboard.motion": boolean;
  "dashboard.agents": "cards" | "table";
  "worker.poll": number;
  "worker.timeout_min": number;
}

export type ConfigKey = keyof ConfigValues;

export type Config = {
  [K in ConfigKey]: { value: ConfigValues[K]; source: "settings" | "config" };
};

export interface BoardEvent {
  ts: number;
  type: string;
  from: string | null;
  to: string | null;
  text: string;
  task: string | null;
}

export interface Snapshot {
  schema: 1;
  now: number;
  project: { name: string; root: string };
  team: TeamRecord;
  architect: Architect;
  agents: Agent[];
  tasks: Task[];
  counts: Record<Status, number>;
  config: Config;
  events: BoardEvent[];
}

/** One JSON line from `bin/team run`. */
export type TeamEvent = { ts: number; run: string } & (
  | { type: "started" }
  | { type: "worker_started"; agent: string; pid: number }
  | { type: "worker_output"; agent: string; text: string }
  | { type: "worker_exited"; agent: string; code: number }
  | { type: "stopping" }
  | { type: "stopped" }
);

/** Result of one engine call. `code` is the exit status, or one of the codes below. */
export type Result = { ok: true; stdout: string } | { ok: false; code: number; message: string };

/** The program did not run to the end: not found, timed out, or killed. */
export const CODE_NOT_RUN = -1;
/** The values were refused before anything ran. */
export const CODE_BAD_INPUT = 2;

export interface NewTask {
  title: string;
  to: string;
  body?: string;
  effort?: Effort;
  priority?: 1 | 2 | 3;
  deps?: string[];
  files?: string[];
  cwd?: string;
  accept?: string;
  /** Empty or missing means the model for the effort level. */
  model?: string;
}

/** Only the fields that are present change. An empty string or list clears one. */
export type TaskChanges = Partial<NewTask>;

export interface Retry {
  to?: string;
  effort?: Effort;
  /** Empty string clears a per-task model. */
  model?: string;
}

export interface NewAgent {
  id: string;
  type: "ollama" | "lmstudio";
  model: string;
}

export type ModelChange = { reset: true } | { model?: string; effort?: RunEffort };

export type ArchitectChoice =
  | { reset: true }
  /** An empty model means the CLI's own default. */
  | { provider: Provider; model?: string; effort?: RunEffort };

/**
 * The changes the window may ask for. The engine client has one method per
 * entry; the bridge between window and main process carries the same names.
 */
export interface Actions {
  add(task: NewTask): Promise<Result>;
  edit(id: string, changes: TaskChanges): Promise<Result>;
  /**
   * `expected` is the status the person saw. If the task has another one by now,
   * nothing changes and the result says so.
   */
  approve(id: string, expected: Status, note?: string): Promise<Result>;
  sendBack(id: string, expected: Status, note: string, retry?: Retry): Promise<Result>;
  requeue(id: string, expected: Status, retry?: Retry): Promise<Result>;
  /** Queues a task again with what should happen next. Not for queued or running tasks. */
  continueTask(id: string, expected: Status, note: string, retry?: Retry): Promise<Result>;
  cancel(id: string, expected: Status, reason?: string): Promise<Result>;
  remove(id: string, options?: { force?: boolean }): Promise<Result>;
  restore(id: string): Promise<Result>;
  setModel(agent: string, effort: Effort, change: ModelChange): Promise<Result>;
  setAgentEnabled(agent: string, enabled: boolean): Promise<Result>;
  /** `null` goes back to the value from config.sh. */
  setConfig<K extends ConfigKey>(key: K, value: ConfigValues[K] | null): Promise<Result>;
  setArchitect(choice: ArchitectChoice): Promise<Result>;
  /** Puts a queued task next to another queued one and gives it the same priority. */
  move(id: string, place: { before: string } | { after: string }): Promise<Result>;
  /** Adds a local model as an agent. */
  addAgent(agent: NewAgent): Promise<Result>;
  removeAgent(agent: string): Promise<Result>;
}

export interface BoardState {
  /** The last good snapshot, or null before the first one. */
  snapshot: Snapshot | null;
  /** True when the latest read failed, so `snapshot` may be out of date. */
  stale: boolean;
  error: string | null;
}

export type TeamState =
  | { status: "off" }
  | { status: "starting" }
  | { status: "running" }
  | { status: "stopping" }
  | { status: "busyElsewhere"; owner: Owner | null; run: string | null }
  | { status: "failed"; message: string };

export interface RecentProject {
  path: string;
  name: string;
  /** Milliseconds since 1970. */
  opened: number;
  missing: boolean;
}

export type ProjectStatus = "ready" | "oldEngine" | "notInstalled";

export interface Discovery {
  /** PATH to give the engine and every CLI it starts. */
  path: string;
  /** False when the login shell failed or hung and only known folders were used. */
  fromShell: boolean;
  /** Absolute path of each CLI, or null when it was not found. */
  clis: Record<string, string | null>;
}

/** What this computer has for running a model. Sizes are in GB (1024^3 bytes). */
export interface Machine {
  /** Such as "Apple M1 Pro". Empty when the system does not say. */
  chip: string;
  arch: "arm64" | "x64";
  memoryGb: number;
  /** `apple` shares the memory with the CPU, so its `memoryGb` is the whole memory. */
  gpu: { kind: "apple" | "nvidia"; name: string; memoryGb: number } | null;
  /** Free space where Ollama keeps its models, or null when unknown. */
  freeDiskGb: number | null;
}

/** `good` leaves room to spare, `tight` just fits, `slow` runs without a graphics chip, `no` does not fit. */
export type Fit = "good" | "tight" | "slow" | "no";

export interface ModelMatch {
  /** The Ollama tag, such as "qwen3.5:9b". */
  model: string;
  name: string;
  /** One plain sentence on what it is good at. */
  about: string;
  downloadGb: number;
  /** Estimated memory with the context a coding agent needs. */
  needGb: number;
  fit: Fit;
  /** True when the model is in Ollama already. */
  installed: boolean;
  /** False when the download is bigger than the free disk space. */
  diskOk: boolean;
}

export interface LocalMatch {
  machine: Machine;
  /** Estimated memory a model may use on this computer. */
  usableGb: number;
  /** The context size the estimates assume, in tokens. */
  contextTokens: number;
  /** `off`: installed but not answering. */
  ollama: "missing" | "off" | "ready";
  /** The tag to suggest first, or null when nothing fits. */
  best: string | null;
  /** The best first, those that do not fit last. */
  models: ModelMatch[];
  /** When the model list was last checked, as YYYY-MM-DD. */
  listDate: string;
}

/** The architect's own command line, running in the terminal panel. */
export type ArchitectState =
  | { status: "off" }
  /** `chat` is set when this run reopened a saved chat. */
  | { status: "running"; provider: Provider; chat?: string }
  /** `reopenFailed` is set when a saved chat could not be opened. */
  | { status: "ended"; code: number; reopenFailed?: boolean }
  | { status: "failed"; message: string; reopenFailed?: boolean };

/** Something an agent or a script wants to tell the architect. It waits for the person to send it. */
export interface ArchitectNudge {
  id: number;
  /** Who says it wrote this. Not proven. */
  from: string;
  text: string;
}

export interface TaskChangesView {
  /** A best guess: the uncommitted git changes inside the task's files. */
  diff: string;
  truncated: boolean;
  /** Set when there is nothing to show, for example when the folder has no git. */
  problem: string | null;
}

export interface OpenProject {
  path: string;
  name: string;
}

export type QuitChoice = "keep" | "stop" | "cancel";

/** Every `on...` returns a function that stops listening. */
type Listen<T> = (listener: (value: T) => void) => () => void;

/**
 * What the window can call and listen to, as `window.nova`. The main process
 * checks every value again.
 */
export interface Bridge {
  readonly platform: "darwin" | "linux";
  actions: Actions;
  board: {
    current(): Promise<BoardState>;
    onChange: Listen<BoardState>;
  };
  team: {
    start(): Promise<TeamState>;
    stop(): Promise<TeamState>;
    state(): Promise<TeamState>;
    output(agent: string): Promise<string[]>;
    onState: Listen<TeamState>;
    onEvent: Listen<TeamEvent>;
  };
  architect: {
    state(): Promise<ArchitectState>;
    /**
     * Starts the chosen CLI, with a first goal if there is one. With `chat` it
     * reopens that saved chat in the CLI it belongs to. The CLI can end at once,
     * so `onState` is what counts and not the answer.
     */
    start(size: { cols: number; rows: number }, goal?: string, chat?: string): Promise<ArchitectState>;
    stop(): Promise<ArchitectState>;
    /** Removes a chat from our list. It stays in the CLI's own history. */
    forgetChat(id: string): Promise<Result>;
    /** Pastes the text into the running CLI and presses Enter. */
    sendGoal(text: string): Promise<Result>;
    /** Types Claude's Remote Control command, so the chat can go on in the phone app. Claude only. */
    openPhone(): Promise<Result>;
    /**
     * What the terminal printed so far. `onData` is silent until this is called,
     * and then brings exactly what comes after the returned text.
     */
    history(): Promise<string>;
    write(data: string): void;
    resize(cols: number, rows: number): void;
    /** Tells main how many characters are drawn, so it can slow a flood down. */
    drawn(characters: number): void;
    onData: Listen<string>;
    onState: Listen<ArchitectState>;
    /** Messages waiting for the person, oldest first. Never typed into the CLI on their own. */
    nudges(): Promise<ArchitectNudge[]>;
    onNudges: Listen<ArchitectNudge[]>;
    /** Sends one to the CLI, or drops it. It stays in the list when sending fails. */
    answerNudge(id: number, send: boolean): Promise<Result>;
  };
  task: {
    /** The newest part of the task's log. */
    log(id: string): Promise<{ text: string; truncated: boolean }>;
    changes(id: string): Promise<TaskChangesView>;
  };
  projects: {
    list(): Promise<RecentProject[]>;
    /** Null while the welcome screen is shown. */
    current(): Promise<OpenProject | null>;
    /** Shows the system folder dialog. Null when it was closed. */
    choose(): Promise<{ path: string; status: ProjectStatus } | null>;
    inspect(folder: string): Promise<ProjectStatus>;
    /** Only a folder from `choose` or `list` can be opened. */
    open(folder: string): Promise<{ ok: true } | { ok: false; message: string }>;
    /** Goes back to the welcome screen. Refused while the team runs. */
    close(): Promise<{ ok: true } | { ok: false; message: string }>;
    remove(folder: string): Promise<void>;
    onOpen: Listen<OpenProject | null>;
  };
  tools: {
    discover(): Promise<Discovery>;
    /** Models installed in Ollama. Empty when it is missing or not running. */
    localModels(): Promise<string[]>;
    /** Reads this computer's specification and ranks local models for it. Downloads nothing. */
    matchLocal(): Promise<LocalMatch>;
  };
  app: {
    copy(text: string): Promise<void>;
    /** The user wants to quit while agents work. Answer with `answerQuit`. */
    onQuitRequest: Listen<void>;
    answerQuit(choice: QuitChoice): void;
  };
}
