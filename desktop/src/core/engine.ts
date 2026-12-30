// Calls bin/orch and bin/team of one install. Every value from the user is bound
// to its option or checked first, so text can never be read as a flag.
import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { join, resolve } from "node:path";
import { CODE_BAD_INPUT, CODE_NOT_RUN } from "../shared/types.ts";
import type {
  Actions,
  ArchitectChoice,
  ConfigKey,
  ConfigValues,
  Effort,
  ModelChange,
  NewAgent,
  NewTask,
  Provider,
  Result,
  Retry,
  Status,
  TaskChanges,
} from "../shared/types.ts";
import { runProcess } from "./process.ts";

const TASK_ID = /^T-[0-9]+$/;
const AGENT_ID = /^[a-z][a-z0-9_-]{0,15}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;
const EFFORTS = ["low", "medium", "high"];
const RUN_EFFORTS = ["none", "low", "medium", "high", "xhigh", "max"];
const PROVIDERS = ["claude", "codex", "gemini"];
const STATUSES = ["queued", "running", "review", "blocked", "done", "failed", "cancelled"];
/** The states a task can be continued from. */
const CONTINUABLE = ["review", "done", "failed", "blocked", "cancelled"];
const LOCAL_AGENT_TYPES = ["ollama", "lmstudio"];
/** The same rule as the engine, so an id can never become an option or a path. */
export const CHAT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CONFIG_KEYS = ["dashboard.motion", "dashboard.agents", "worker.poll", "worker.timeout_min"];

export interface EngineOptions {
  /** The install folder, the one that holds bin/orch. */
  home: string;
  env?: NodeJS.ProcessEnv;
  /** PATH found by CLI discovery. Replaces the inherited one. */
  path?: string;
}

export interface CallOptions {
  stdin?: string;
  timeoutMs?: number;
}

class BadInput extends Error {}

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new BadInput(message);
}

const taskId = (id: string) => {
  check(typeof id === "string" && TASK_ID.test(id), `not a task id: ${id}`);
  return id;
};

const agentId = (id: string) => {
  check(typeof id === "string" && AGENT_ID.test(id), `not an agent id: ${id}`);
  return id;
};

const oneOf = (value: string, allowed: string[], what: string) => {
  check(allowed.includes(value), `not ${what}: ${value}`);
  return value;
};

const chatId = (id: string) => {
  check(typeof id === "string" && CHAT_ID.test(id), `not a chat id: ${id}`);
  return id;
};

const model = (value: string) => {
  check(value === "" || MODEL.test(value), `not a model name: ${value}`);
  return value;
};

/** The engine refuses the change when the task no longer has this status. */
const ifStatus = (expected: Status) => `--if-status=${oneOf(expected, STATUSES, "a status")}`;

const list = (values: string[], what: string) => {
  check(Array.isArray(values), `${what} must be a list`);
  for (const value of values) {
    check(typeof value === "string" && !value.includes(","), `${what} cannot contain a comma: ${value}`);
  }
  return values.join(",");
};

/** `--name=value` options for the task fields that are present. */
function taskOptions(task: TaskChanges): string[] {
  const out: string[] = [];
  const add = (name: string, value: string) => out.push(`--${name}=${value}`);
  if (task.title !== undefined) {
    check(task.title.trim() !== "", "a task needs a title");
    add("title", task.title);
  }
  if (task.to !== undefined) add("to", agentId(task.to));
  if (task.effort !== undefined) add("effort", oneOf(task.effort, EFFORTS, "an effort level"));
  if (task.priority !== undefined) add("priority", oneOf(String(task.priority), ["1", "2", "3"], "a priority"));
  if (task.deps !== undefined) add("deps", list(task.deps.map(taskId), "dependencies"));
  if (task.files !== undefined) add("files", list(task.files, "files"));
  if (task.cwd !== undefined) add("cwd", task.cwd);
  if (task.accept !== undefined) add("accept", task.accept);
  if (task.model !== undefined) add("model", model(task.model));
  return out;
}

function retryOptions(retry: Retry): string[] {
  const out: string[] = [];
  if (retry.to !== undefined) out.push(`--to=${agentId(retry.to)}`);
  if (retry.effort !== undefined) out.push(`--effort=${oneOf(retry.effort, EFFORTS, "an effort level")}`);
  if (retry.model !== undefined) out.push(`--model=${model(retry.model)}`);
  return out;
}

export class Engine implements Actions {
  readonly home: string;
  readonly env: NodeJS.ProcessEnv;

  constructor(options: EngineOptions) {
    this.home = resolve(options.home);
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(options.env ?? process.env)) {
      if (!key.startsWith("ORCH_")) env[key] = value;
    }
    env.ORCH_HOME = this.home;
    env.ORCH_AGENT = "user";
    if (options.path !== undefined) env.PATH = options.path;
    // An app started from the desktop has no locale; text must still be UTF-8.
    if (!env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = "en_US.UTF-8";
    this.env = env;
  }

  async run(args: readonly string[], options: CallOptions = {}): Promise<Result> {
    const done = await runProcess(join(this.home, "bin/orch"), args, {
      env: this.env,
      stdin: options.stdin,
      timeoutMs: options.timeoutMs ?? 10000,
    });
    if (done.code === 0 && !done.problem) return { ok: true, stdout: done.stdout };
    const said = (done.stderr.trim() || done.stdout.trim()).replace(/^orch: /gm, "");
    return {
      ok: false,
      code: done.code ?? CODE_NOT_RUN,
      message: done.problem ?? (said || `orch ended with status ${done.code}`),
    };
  }

  /** Start bin/team. The caller owns the process and must end its stdin. */
  spawnTeam(args: readonly string[]): ChildProcessWithoutNullStreams {
    return spawn(join(this.home, "bin/team"), args, { env: this.env, stdio: ["pipe", "pipe", "pipe"] });
  }

  private async action(build: () => { args: string[]; stdin?: string }): Promise<Result> {
    let call;
    try {
      call = build();
      check(!call.args.some((arg) => arg.includes("\0")), "text cannot contain a null character");
    } catch (error) {
      return { ok: false, code: CODE_BAD_INPUT, message: (error as Error).message };
    }
    return this.run(call.args, { stdin: call.stdin });
  }

  add(task: NewTask): Promise<Result> {
    return this.action(() => {
      check(typeof task.title === "string", "a task needs a title");
      check(typeof task.to === "string", "a task needs an agent");
      const { model: override, ...rest } = task;
      // An empty override is the same as none for a new task.
      const args = ["add", ...taskOptions(override ? task : rest)];
      if (task.body === undefined) return { args };
      return { args: [...args, "--body=-"], stdin: task.body };
    });
  }

  edit(id: string, changes: TaskChanges): Promise<Result> {
    return this.action(() => {
      const args = ["edit", taskId(id), ...taskOptions(changes)];
      if (changes.body === undefined) return { args };
      return { args: [...args, "--body=-"], stdin: changes.body };
    });
  }

  approve(id: string, expected: Status, note?: string): Promise<Result> {
    return this.action(() => ({
      args: ["approve", taskId(id), ifStatus(expected), ...(note ? [`--note=${note}`] : [])],
    }));
  }

  sendBack(id: string, expected: Status, note: string, retry: Retry = {}): Promise<Result> {
    return this.action(() => {
      check(typeof note === "string" && note.trim() !== "", "say what should change");
      return { args: ["reject", taskId(id), ifStatus(expected), `--note=${note}`, ...retryOptions(retry)] };
    });
  }

  async continueTask(id: string, expected: Status, note: string, retry: Retry = {}): Promise<Result> {
    let options: string[] = [];
    const result = await this.action(() => {
      check(typeof note === "string" && note.trim() !== "", "say what should happen next");
      check(CONTINUABLE.includes(expected), `a ${expected} task cannot be continued`);
      options = [taskId(id), ifStatus(expected), `--note=${note}`, ...retryOptions(retry)];
      return { args: ["continue", ...options] };
    });
    // A project with an older engine has no `continue`. `reject` queues the task with the same note.
    const unknown = !result.ok && result.code === 2 && /invalid choice: '?continue\b/.test(result.message);
    return unknown ? this.run(["reject", ...options]) : result;
  }

  requeue(id: string, expected: Status, retry: Retry = {}): Promise<Result> {
    return this.action(() => ({ args: ["requeue", taskId(id), ifStatus(expected), ...retryOptions(retry)] }));
  }

  cancel(id: string, expected: Status, reason?: string): Promise<Result> {
    return this.action(() => ({
      args: ["cancel", taskId(id), ifStatus(expected), ...(reason ? [`--reason=${reason}`] : [])],
    }));
  }

  remove(id: string, options: { force?: boolean } = {}): Promise<Result> {
    return this.action(() => ({ args: ["rm", taskId(id), ...(options.force ? ["--force"] : [])] }));
  }

  restore(id: string): Promise<Result> {
    return this.action(() => ({ args: ["restore", taskId(id)] }));
  }

  setModel(agent: string, effort: Effort, change: ModelChange): Promise<Result> {
    return this.action(() => {
      const args = ["model", agentId(agent), oneOf(effort, EFFORTS, "an effort level")];
      if ("reset" in change) return { args: [...args, "--reset"] };
      check(change.model !== undefined || change.effort !== undefined, "nothing to change");
      if (change.model !== undefined) {
        check(MODEL.test(change.model), `not a model name: ${change.model}`);
        args.push(change.model);
      }
      if (change.effort !== undefined) args.push(`--effort=${oneOf(change.effort, RUN_EFFORTS, "a run effort")}`);
      return { args };
    });
  }

  setAgentEnabled(agent: string, enabled: boolean): Promise<Result> {
    return this.action(() => ({ args: ["agent", enabled ? "enable" : "disable", agentId(agent)] }));
  }

  setConfig<K extends ConfigKey>(key: K, value: ConfigValues[K] | null): Promise<Result> {
    return this.action(() => {
      const args = ["config", oneOf(key, CONFIG_KEYS, "a setting")];
      if (value === null) return { args: [...args, "--reset"] };
      const text = typeof value === "boolean" ? (value ? "on" : "off") : String(value);
      check(/^[a-z0-9]+$/.test(text), `not a value for ${key}: ${text}`);
      return { args: [...args, text] };
    });
  }

  setArchitect(choice: ArchitectChoice): Promise<Result> {
    return this.action(() => {
      if ("reset" in choice) return { args: ["architect", "--reset"] };
      const args = ["architect", oneOf(choice.provider, PROVIDERS, "a provider")];
      if (choice.model !== undefined) args.push(`--model=${model(choice.model)}`);
      if (choice.effort !== undefined) args.push(`--effort=${oneOf(choice.effort, RUN_EFFORTS, "a run effort")}`);
      return { args };
    });
  }

  move(id: string, place: { before: string } | { after: string }): Promise<Result> {
    return this.action(() => {
      const src = taskId(id);
      check(typeof place === "object" && place !== null, "choose a task to place next to");
      const hasBefore = "before" in place && place.before !== undefined;
      const hasAfter = "after" in place && place.after !== undefined;
      check(hasBefore !== hasAfter, "choose either before or after");
      const target = taskId(hasBefore ? (place as { before: string }).before : (place as { after: string }).after);
      return { args: ["move", src, hasBefore ? `--before=${target}` : `--after=${target}`] };
    });
  }

  addAgent(agent: NewAgent): Promise<Result> {
    return this.action(() => {
      check(typeof agent === "object" && agent !== null, "an agent is required");
      const id = agentId(agent.id);
      const type = oneOf(agent.type, LOCAL_AGENT_TYPES, "a local agent type");
      check(typeof agent.model === "string" && MODEL.test(agent.model), `not a model name: ${agent.model}`);
      return { args: ["agent", "add", id, `--type=${type}`, `--model=${agent.model}`] };
    });
  }

  removeAgent(agent: string): Promise<Result> {
    return this.action(() => ({ args: ["agent", "rm", agentId(agent)] }));
  }

  /** Removes a chat from our list only. */
  forgetChat(id: string): Promise<Result> {
    return this.action(() => ({ args: ["architect-chat", "forget", chatId(id)] }));
  }

  /** Gives a saved chat that has no title this one. The engine never replaces a title. */
  titleChat(provider: Provider, id: string, title: string): Promise<Result> {
    return this.action(() => ({
      args: [
        "architect-chat", "save", `--provider=${oneOf(provider, PROVIDERS, "a provider")}`,
        `--id=${chatId(id)}`, `--title=${title}`,
      ],
    }));
  }
}
