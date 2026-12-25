import type { Agent, Snapshot, Task } from "../../src/shared/types.ts";

export function task(id: string, fields: Partial<Task> = {}): Task {
  return {
    id, title: id, body: "", to: "codex", from: "architect", status: "queued", priority: 2, effort: "medium",
    model: null, model_override: null, deps: [], files: [], cwd: "", accept: "", created: Number(id.slice(2)),
    updated: 0, started: null, finished: null, attempts: 0, result: "", notes: [], runs: [], ...fields,
  };
}

export function agent(id: string, fields: Partial<Agent> = {}): Agent {
  const cell = { model: `${id}-model`, effort: "medium" as const, source: "config" as const };
  return {
    id, type: "ollama", role: "builder", enabled: true, builtin: ["codex", "gemini", "sonnet"].includes(id),
    command: "", bin: "codex", heartbeat: null, models: { low: cell, medium: cell, high: cell }, ...fields,
  };
}

export const snapshotWith = (agents: Agent[], tasks: Task[]) => ({ agents, tasks }) as Snapshot;
