// Progress for the current batch on the board and for one running task.
import type { RunProgress, Status, Task } from "../../shared/types.ts";

const OPEN: readonly Status[] = ["queued", "running", "review", "blocked"];

export interface BoardProgress {
  done: number;
  review: number;
  running: number;
  /** Queued, blocked or failed tasks in the current batch. */
  rest: number;
  total: number;
  label: string;
}

export type TaskProgressState =
  | {
      determinate: true;
      step: number;
      total: number;
      /** Completed parts: step N of M means step N is under way, so N - 1 are done. */
      done: number;
      /** Strictly less than 1 while the task is running. */
      fraction: number;
      text: string;
      label: string;
    }
  | {
      determinate: false;
    };

/**
 * Progress for the current batch: every open task plus tasks finished (done or
 * failed, never cancelled) since the oldest open task was created.
 * Returns null when nothing is open.
 */
export function boardProgress(tasks: readonly Task[]): BoardProgress | null {
  const open = tasks.filter((task) => OPEN.includes(task.status));
  if (!open.length) return null;

  let oldest = Infinity;
  for (const task of open) {
    if (task.created < oldest) oldest = task.created;
  }

  let done = 0;
  let review = 0;
  let running = 0;
  let rest = 0;

  for (const task of tasks) {
    if (task.status === "cancelled") continue;
    if (OPEN.includes(task.status)) {
      if (task.status === "review") review += 1;
      else if (task.status === "running") running += 1;
      else rest += 1;
    } else {
      const ended = task.finished ?? task.updated;
      if (ended >= oldest) {
        if (task.status === "done") done += 1;
        else rest += 1;
      }
    }
  }

  const total = done + review + running + rest;
  const parts = [`${done} of ${total} done`];
  if (review > 0) parts.push(`${review} to review`);
  else if (running > 0) parts.push(`${running} running`);

  return { done, review, running, rest, total, label: parts.join(", ") };
}

/** The last progress report on the open run, if valid. */
export function openRunProgress(task: Task): RunProgress | null {
  if (task.status !== "running") return null;
  const open = task.runs?.findLast((run) => run.finished == null);
  const report = open?.progress;
  if (!report) return null;
  if (!Number.isFinite(report.step) || !Number.isFinite(report.total)) return null;
  const total = Math.floor(report.total);
  const step = Math.floor(report.step);
  if (total < 1 || step < 0) return null;
  return { ...report, step: Math.min(step, total), total, text: (report.text ?? "").trim() };
}

/**
 * Progress for a running task. Returns null when the task is not running.
 * Step N of M means step N is being worked on, so N - 1 of M parts are filled
 * and the bar is never full while the task is running.
 */
export function taskProgress(task: Task): TaskProgressState | null {
  if (task.status !== "running") return null;
  const report = openRunProgress(task);
  if (!report) return { determinate: false };
  const done = Math.max(0, Math.min(report.step - 1, report.total - 1));
  const fraction = done / report.total;
  const base = `Step ${report.step} of ${report.total}`;
  const label = report.text ? `${base}: ${report.text}` : base;
  return {
    determinate: true,
    step: report.step,
    total: report.total,
    done,
    fraction,
    text: report.text,
    label,
  };
}
