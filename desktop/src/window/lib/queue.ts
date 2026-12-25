// The queue's order and where a move puts a task. The engine decides the real
// order; this mirrors it: priority, then `order` or `created`, then id.
import type { Task } from "../../shared/types.ts";

export type Place = { before: string } | { after: string };

/** The engine sends `order` only for tasks that were moved by hand. */
type Ordered = Task & { order?: number };

const position = (task: Task): number => (task as Ordered).order ?? task.created;

export function byQueueOrder(a: Task, b: Task): number {
  return a.priority - b.priority || position(a) - position(b) || a.id.localeCompare(b.id, "en", { numeric: true });
}

export function queued(tasks: readonly Task[]): Task[] {
  return tasks.filter((task) => task.status === "queued").sort(byQueueOrder);
}

/** The ids as they will be after the move. */
export function applyPlace(ids: readonly string[], id: string, place: Place): string[] {
  const rest = ids.filter((other) => other !== id);
  const anchor = "before" in place ? place.before : place.after;
  const at = rest.indexOf(anchor);
  if (at < 0) return [...ids];
  rest.splice("before" in place ? at : at + 1, 0, id);
  return rest;
}

function ifItMoves(ids: readonly string[], id: string, place: Place): Place | null {
  return applyPlace(ids, id, place).join() === ids.join() ? null : place;
}

/**
 * A drop in the Queued column. `slot` is the card it was dropped above, or null
 * for the end of the list, where `last` is the lowest card shown (the list may
 * be filtered). Null when nothing would change.
 */
export function placeForDrop(
  ids: readonly string[],
  id: string,
  slot: string | null,
  last: string | null,
): Place | null {
  if (!ids.includes(id) || slot === id) return null;
  if (slot) return ifItMoves(ids, id, { before: slot });
  if (!last || last === id) return null;
  return ifItMoves(ids, id, { after: last });
}

export function placeForStep(ids: readonly string[], id: string, direction: -1 | 1): Place | null {
  const at = ids.indexOf(id);
  const other = ids[at + direction];
  if (at < 0 || other === undefined) return null;
  return direction < 0 ? { before: other } : { after: other };
}

export function placeForTop(ids: readonly string[], id: string): Place | null {
  return ids.indexOf(id) > 0 ? { before: ids[0]! } : null;
}
