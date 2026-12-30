// Runtime checks for every IPC argument and stack-free error formatting.
import { CHAT_ID } from "../core/engine.ts";
import type {
  ArchitectChoice,
  ConfigKey,
  ConfigValues,
  Effort,
  ModelChange,
  NewAgent,
  NewTask,
  Provider,
  QuitChoice,
  Retry,
  RunEffort,
  Status,
  TaskChanges,
} from "../shared/types.ts";

const TASK_ID = /^T-[0-9]+$/;
const AGENT_ID = /^[a-z][a-z0-9_-]{0,15}$/;
const EFFORTS = new Set<string>(["low", "medium", "high"]);
const RUN_EFFORTS = new Set<string>(["none", "low", "medium", "high", "xhigh", "max"]);
const PROVIDERS = new Set<string>(["claude", "codex", "gemini"]);
const LOCAL_TYPES = new Set<string>(["ollama", "lmstudio"]);
const QUIT_CHOICES = new Set<string>(["keep", "stop", "cancel"]);
const STATUSES = new Set<string>(["queued", "running", "review", "blocked", "done", "failed", "cancelled"]);
const MAX_TEXT = 1 << 20; // 1 MB
export const MAX_GOAL_CHARS = 64 * 1024;

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.stack = "";
  }
}

export function fail(message: string): never {
  throw new ValidationError(message);
}

/** Strips stacks and internal formatting so errors sent to the renderer carry only a message. */
export function safeMessage(error: unknown, fallback = "Something went wrong."): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const firstLine = raw.split(/\r?\n/)[0]?.trim() ?? "";
  if (!firstLine) return fallback;
  // Never leak stack-like lines.
  if (/^\s*at\s+/.test(firstLine)) return fallback;
  return firstLine.slice(0, 500);
}

/** Wraps an error without a stack trace for ipcMain.handle rejections. */
export function stripStack(error: unknown, fallback = "Request failed."): Error {
  const err = new Error(safeMessage(error, fallback));
  err.stack = "";
  return err;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function expectString(value: unknown, what: string, maxLen = MAX_TEXT): string {
  if (typeof value !== "string") fail(`${what} must be text`);
  if (value.length > maxLen) fail(`${what} is too long`);
  return value;
}

export function expectOptionalString(value: unknown, what: string, maxLen = MAX_TEXT): string | undefined {
  if (value === undefined) return undefined;
  return expectString(value, what, maxLen);
}

export function expectGoal(value: unknown): string {
  if (typeof value !== "string") fail("The goal must be text.");
  if (value.length > MAX_GOAL_CHARS) {
    fail(`The goal is too long. Keep it under ${MAX_GOAL_CHARS.toLocaleString("en-US")} characters.`);
  }
  return value;
}

export function expectChatId(value: unknown): string {
  const id = expectString(value, "chat id", 128);
  if (!CHAT_ID.test(id)) fail("not a chat id");
  return id;
}

export function expectStatus(value: unknown): Status {
  const str = expectString(value, "status", 16);
  if (!STATUSES.has(str)) fail("not a status");
  return str as Status;
}

export function expectTaskId(value: unknown): string {
  const id = expectString(value, "task id", 32);
  if (!TASK_ID.test(id)) fail("not a task id");
  return id;
}

export function expectAgentId(value: unknown): string {
  const id = expectString(value, "agent id", 32);
  if (!AGENT_ID.test(id)) fail("not an agent id");
  return id;
}

export function expectEffort(value: unknown): Effort {
  const str = expectString(value, "effort", 16);
  if (!EFFORTS.has(str)) fail("not an effort level");
  return str as Effort;
}

export function expectRunEffort(value: unknown): RunEffort {
  const str = expectString(value, "run effort", 16);
  if (!RUN_EFFORTS.has(str)) fail("not a run effort");
  return str as RunEffort;
}

export function expectProvider(value: unknown): Provider {
  const str = expectString(value, "provider", 16);
  if (!PROVIDERS.has(str)) fail("not a provider");
  return str as Provider;
}

export function expectTermSize(value: unknown): { cols: number; rows: number } {
  if (!isRecord(value)) fail("terminal size must be an object");
  return { cols: expectTermDim(value.cols), rows: expectTermDim(value.rows) };
}

export function expectTermDim(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 1000) {
    fail("invalid terminal size");
  }
  return value;
}

export function expectPositiveInt(value: unknown, what: string, max = 64 * 1024 * 1024): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max) {
    fail(`invalid ${what}`);
  }
  return value;
}

export function expectQuitChoice(value: unknown): QuitChoice {
  const str = expectString(value, "quit choice", 16);
  if (!QUIT_CHOICES.has(str)) fail("invalid quit choice");
  return str as QuitChoice;
}

function expectStringArray(value: unknown, what: string, maxItems = 200): string[] {
  if (!Array.isArray(value)) fail(`${what} must be a list`);
  if (value.length > maxItems) fail(`${what} has too many items`);
  return value.map((item) => expectString(item, what, 4096));
}

export function expectNewTask(value: unknown): NewTask {
  if (!isRecord(value)) fail("task must be an object");
  const out: NewTask = {
    title: expectString(value.title, "title", 4096),
    to: expectString(value.to, "agent", 32),
  };
  if (value.body !== undefined) out.body = expectString(value.body, "body", MAX_TEXT);
  if (value.effort !== undefined) out.effort = expectEffort(value.effort);
  if (value.priority !== undefined) {
    if (value.priority !== 1 && value.priority !== 2 && value.priority !== 3) fail("priority must be 1, 2, or 3");
    out.priority = value.priority;
  }
  if (value.deps !== undefined) out.deps = expectStringArray(value.deps, "deps");
  if (value.files !== undefined) out.files = expectStringArray(value.files, "files");
  if (value.cwd !== undefined) out.cwd = expectString(value.cwd, "cwd", 4096);
  if (value.accept !== undefined) out.accept = expectString(value.accept, "accept", 4096);
  if (value.model !== undefined) out.model = expectString(value.model, "model", 128);
  return out;
}

export function expectTaskChanges(value: unknown): TaskChanges {
  if (!isRecord(value)) fail("changes must be an object");
  const out: TaskChanges = {};
  if (value.title !== undefined) out.title = expectString(value.title, "title", 4096);
  if (value.to !== undefined) out.to = expectString(value.to, "agent", 32);
  if (value.body !== undefined) out.body = expectString(value.body, "body", MAX_TEXT);
  if (value.effort !== undefined) out.effort = expectEffort(value.effort);
  if (value.priority !== undefined) {
    if (value.priority !== 1 && value.priority !== 2 && value.priority !== 3) fail("priority must be 1, 2, or 3");
    out.priority = value.priority;
  }
  if (value.deps !== undefined) out.deps = expectStringArray(value.deps, "deps");
  if (value.files !== undefined) out.files = expectStringArray(value.files, "files");
  if (value.cwd !== undefined) out.cwd = expectString(value.cwd, "cwd", 4096);
  if (value.accept !== undefined) out.accept = expectString(value.accept, "accept", 4096);
  if (value.model !== undefined) out.model = expectString(value.model, "model", 128);
  return out;
}

export function expectRetry(value: unknown): Retry | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) fail("retry must be an object");
  const out: Retry = {};
  if (value.to !== undefined) out.to = expectString(value.to, "agent", 32);
  if (value.effort !== undefined) out.effort = expectEffort(value.effort);
  if (value.model !== undefined) out.model = expectString(value.model, "model", 128);
  return out;
}

export function expectRemoveOptions(value: unknown): { force?: boolean } | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) fail("options must be an object");
  const out: { force?: boolean } = {};
  if (value.force !== undefined) {
    if (typeof value.force !== "boolean") fail("force must be a boolean");
    out.force = value.force;
  }
  return out;
}

export function expectModelChange(value: unknown): ModelChange {
  if (!isRecord(value)) fail("model change must be an object");
  if (value.reset === true) return { reset: true };
  const out: { model?: string; effort?: RunEffort } = {};
  if (value.model !== undefined) out.model = expectString(value.model, "model", 128);
  if (value.effort !== undefined) out.effort = expectRunEffort(value.effort);
  return out;
}

export function expectArchitectChoice(value: unknown): ArchitectChoice {
  if (!isRecord(value)) fail("architect choice must be an object");
  if (value.reset === true) return { reset: true };
  const out: { provider: Provider; model?: string; effort?: RunEffort } = {
    provider: expectProvider(value.provider),
  };
  if (value.model !== undefined) out.model = expectString(value.model, "model", 128);
  if (value.effort !== undefined) out.effort = expectRunEffort(value.effort);
  return out;
}

export type ConfigPair =
  | { key: "dashboard.motion"; value: ConfigValues["dashboard.motion"] | null }
  | { key: "dashboard.agents"; value: ConfigValues["dashboard.agents"] | null }
  | { key: "worker.poll"; value: ConfigValues["worker.poll"] | null }
  | { key: "worker.timeout_min"; value: ConfigValues["worker.timeout_min"] | null };

export function expectConfigPair(key: unknown, value: unknown): ConfigPair {
  const k = expectString(key, "config key", 64);
  if (k === "dashboard.motion") {
    if (value === null || typeof value === "boolean") return { key: k, value };
    fail("dashboard.motion must be boolean or null");
  }
  if (k === "dashboard.agents") {
    if (value === null || value === "cards" || value === "table") return { key: k, value };
    fail("dashboard.agents must be 'cards', 'table', or null");
  }
  if (k === "worker.poll") {
    if (value === null || (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 10000)) {
      return { key: k, value };
    }
    fail("worker.poll must be a non-negative integer or null");
  }
  if (k === "worker.timeout_min") {
    if (value === null || (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 10000)) {
      return { key: k, value };
    }
    fail("worker.timeout_min must be a non-negative integer or null");
  }
  fail("unknown config key");
}

export function expectMovePlace(value: unknown): { before: string } | { after: string } {
  if (!isRecord(value)) fail("place must be an object");
  const hasBefore = value.before !== undefined;
  const hasAfter = value.after !== undefined;
  if (hasBefore === hasAfter) fail("choose either before or after");
  return hasBefore ? { before: expectTaskId(value.before) } : { after: expectTaskId(value.after) };
}

export function expectNewAgent(value: unknown): NewAgent {
  if (!isRecord(value)) fail("agent must be an object");
  const id = expectAgentId(value.id);
  const type = expectString(value.type, "agent type", 16);
  if (!LOCAL_TYPES.has(type)) fail("not a local agent type");
  const model = expectString(value.model, "model", 128);
  return { id, type: type as NewAgent["type"], model };
}
