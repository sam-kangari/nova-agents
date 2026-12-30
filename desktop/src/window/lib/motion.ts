// What just changed, worked out from one board to the next, so that its icon
// moves once. The first read, a refresh that brings nothing new and a change of
// view move nothing.
import type { Task } from "../../shared/types.ts";
import { needsYou } from "./tasks.ts";

/** Longer than the longest one-time motion. After it nothing starts again. */
export const FRESH_MS = 700;

export type Arrival = "done" | "review";

/** The tasks that reached review or done between two reads of the board. */
export function arrivals(before: readonly Task[], after: readonly Task[]): Map<string, Arrival> {
  const was = new Map(before.map((task) => [task.id, task.status]));
  const found = new Map<string, Arrival>();
  for (const { id, status } of after) {
    const old = was.get(id);
    if (old !== undefined && old !== status && (status === "done" || status === "review")) found.set(id, status);
  }
  return found;
}

export interface MotionLog {
  /**
   * The board and the view being drawn now. A new view forgets what has not
   * moved yet: it must not play when a hidden screen is shown again.
   */
  see(tasks: readonly Task[], view: string): void;
  /** The state the task has just reached. */
  arrived(id: string): Arrival | undefined;
  /** Whether more tasks need the person than a moment ago. */
  badgeUp(): boolean;
  /** Something was sent just now, such as a goal. */
  sent(key: string): void;
  justSent(key: string): boolean;
}

export function createMotionLog(now: () => number = Date.now): MotionLog {
  let seen: readonly Task[] | null = null;
  let shown = "";
  let badge = -Infinity;
  const reached = new Map<string, { kind: Arrival; at: number }>();
  const messages = new Map<string, number>();
  const fresh = (at: number | undefined) => at !== undefined && now() - at < FRESH_MS;

  return {
    see(tasks, view) {
      if (view !== shown) {
        shown = view;
        badge = -Infinity;
        reached.clear();
        messages.clear();
      }
      if (tasks === seen) return;
      if (seen) {
        const at = now();
        const status = new Map(tasks.map((task) => [task.id, task.status]));
        // A task that has moved on since is not arriving any more.
        for (const [id, { kind }] of reached) if (status.get(id) !== kind) reached.delete(id);
        for (const [id, kind] of arrivals(seen, tasks)) reached.set(id, { kind, at });
        if (needsYou(tasks).length > needsYou(seen).length) badge = at;
      }
      seen = tasks;
    },
    arrived(id) {
      const found = reached.get(id);
      return found && fresh(found.at) ? found.kind : undefined;
    },
    badgeUp: () => fresh(badge),
    sent: (key) => void messages.set(key, now()),
    justSent: (key) => fresh(messages.get(key)),
  };
}
