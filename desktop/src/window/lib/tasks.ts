// Which tasks go where, and the plain sentence about each.
import type { Status, Task } from "../../shared/types.ts";
import { byQueueOrder } from "./queue.ts";

export interface Stage {
  id: "queued" | "running" | "review" | "help" | "done";
  label: string;
  statuses: Status[];
  /** True when tasks here wait for the user. */
  you?: boolean;
  empty: string;
}

export const STAGES: readonly Stage[] = [
  { id: "queued", label: "Queued", statuses: ["queued"], empty: "Nothing waiting" },
  { id: "running", label: "Running", statuses: ["running"], empty: "No one is working" },
  { id: "review", label: "Review", statuses: ["review"], you: true, empty: "Nothing to check" },
  { id: "help", label: "Needs help", statuses: ["blocked", "failed"], you: true, empty: "No problems" },
  { id: "done", label: "Done", statuses: ["done"], empty: "Nothing done yet" },
];

export const STATUS_WORDS: Record<Status, string> = {
  queued: "Queued",
  running: "Running",
  review: "Review",
  blocked: "Blocked",
  failed: "Failed",
  done: "Done",
  cancelled: "Cancelled",
};

const newest = (task: Task) => task.finished ?? task.updated;

/** The tasks of one column, in the order they are shown. */
export function inStage(tasks: readonly Task[], statuses: readonly Status[]): Task[] {
  const list = tasks.filter((task) => statuses.includes(task.status));
  if (statuses.includes("queued")) return list.sort(byQueueOrder);
  if (statuses.includes("done") || statuses.includes("cancelled")) return list.sort((a, b) => newest(b) - newest(a));
  return list.sort((a, b) => a.priority - b.priority || a.created - b.created);
}

export function needsYou(tasks: readonly Task[]): Task[] {
  const rank: Partial<Record<Status, number>> = { review: 0, blocked: 1, failed: 2 };
  return tasks
    .filter((task) => rank[task.status] !== undefined)
    .sort((a, b) => rank[a.status]! - rank[b.status]! || a.priority - b.priority || a.created - b.created);
}

/** Dependencies that are not done yet. */
export function waitingOn(task: Task, tasks: readonly Task[]): Task[] {
  return task.deps
    .map((id) => tasks.find((other) => other.id === id))
    .filter((other): other is Task => other !== undefined && other.status !== "done");
}

export function matches(task: Task, agent: string, search: string): boolean {
  if (agent !== "all" && task.to !== agent) return false;
  const query = search.trim().toLocaleLowerCase();
  if (!query) return true;
  return `${task.id} ${task.title} ${task.body} ${task.to}`.toLocaleLowerCase().includes(query);
}
