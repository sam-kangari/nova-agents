// Locks a task's buttons after a successful change until a newer snapshot arrives
// or two seconds pass, and guards alert replacement so the quit question stays on top.
import { createContext, useContext, useSyncExternalStore } from "react";
import { CODE_NOT_RUN } from "../../shared/types.ts";
import type { ArchitectState, Result } from "../../shared/types.ts";

export const LOCK_TIMEOUT_MS = 2000;
export const GOAL_RESTORE_MS = 15_000;
export const OFFLINE_MESSAGE = "Buttons are off while the connection is lost.";

export interface TaskLock {
  isLocked(id: string): boolean;
  begin(id: string): boolean;
  succeed(id: string): void;
  fail(id: string): void;
  onSnapshot(): void;
  subscribe(listener: () => void): () => void;
  version(): number;
  clear(): void;
}

export function createTaskLock(timeoutMs = LOCK_TIMEOUT_MS): TaskLock {
  const inflight = new Set<string>();
  const settled = new Map<string, ReturnType<typeof setTimeout>>();
  const listeners = new Set<() => void>();
  let rev = 0;

  const notify = () => {
    rev += 1;
    for (const listener of listeners) listener();
  };

  return {
    isLocked: (id) => inflight.has(id) || settled.has(id),
    begin(id) {
      if (inflight.has(id) || settled.has(id)) return false;
      inflight.add(id);
      notify();
      return true;
    },
    succeed(id) {
      inflight.delete(id);
      const old = settled.get(id);
      if (old) clearTimeout(old);
      const timer = setTimeout(() => {
        if (settled.get(id) !== timer) return;
        settled.delete(id);
        notify();
      }, timeoutMs);
      settled.set(id, timer);
      notify();
    },
    fail(id) {
      if (inflight.delete(id)) notify();
    },
    onSnapshot() {
      if (!settled.size) return;
      for (const timer of settled.values()) clearTimeout(timer);
      settled.clear();
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    version: () => rev,
    clear() {
      const had = inflight.size > 0 || settled.size > 0;
      inflight.clear();
      for (const timer of settled.values()) clearTimeout(timer);
      settled.clear();
      if (had) notify();
    },
  };
}

export type ActionOutcome =
  | { kind: "offline" }
  | { kind: "locked" }
  | { kind: "ok"; result: Result & { ok: true } }
  | { kind: "failed"; result: Result & { ok: false } };

/** Checks connection and per-task lock, runs a change, and updates the lock on completion. */
export async function runTaskAction(
  taskId: string,
  canWrite: boolean,
  lock: TaskLock,
  run: () => Promise<Result>,
): Promise<ActionOutcome> {
  if (!canWrite) return { kind: "offline" };
  if (!lock.begin(taskId)) return { kind: "locked" };
  let result: Result;
  try {
    result = await run();
  } catch (error) {
    result = { ok: false, code: CODE_NOT_RUN, message: error instanceof Error ? error.message : String(error) };
  }
  if (!result.ok) {
    lock.fail(taskId);
    return { kind: "failed", result };
  }
  lock.succeed(taskId);
  return { kind: "ok", result };
}

export interface LockableAlert {
  id: number;
  locked?: boolean;
  onCancel?: () => void;
}

/** Decides what happens when a new confirm dialog tries to replace the current one. */
export function replaceAlert<T extends LockableAlert>(
  current: T | null,
  next: T | null,
): { active: T | null; cancelled: T | null } {
  if (current?.locked) return { active: current, cancelled: next };
  return { active: next, cancelled: current };
}

export function clearSentGoal(current: string, sent: string): string {
  return current.trim() === sent ? "" : current;
}

export function isArchitectError(state: ArchitectState | null): boolean {
  return state?.status === "failed" || (state?.status === "ended" && state.code !== 0);
}

export function restoreLostGoal(
  current: string,
  pending: { text: string; at: number } | null,
  state: ArchitectState | null,
  now: number,
): string {
  if (!pending || current.trim() !== "") return current;
  if (!isArchitectError(state) || now - pending.at > GOAL_RESTORE_MS) return current;
  return pending.text;
}

const fallbackLock = createTaskLock();
export const TaskLockContext = createContext<TaskLock>(fallbackLock);
export const useTaskLock = (): TaskLock => useContext(TaskLockContext);

export function useTaskLocked(id: string): boolean {
  const lock = useTaskLock();
  useSyncExternalStore(lock.subscribe, lock.version);
  return lock.isLocked(id);
}
