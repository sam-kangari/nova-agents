// Past tasks: filtering, sorting newest first, grouping by local day, and one-line summaries.
import type { Task } from "../../shared/types.ts";
import { stuckReason, summaryOf } from "./result.ts";
import { matches } from "./tasks.ts";
import { agentTime } from "./time.ts";

export type PastOutcome = "done" | "failed" | "cancelled";
export type OutcomeFilter = "all" | PastOutcome;

export interface PastFilter {
  search: string;
  agent: string;
  outcome: OutcomeFilter;
}

export interface PastItem {
  task: Task;
  /** When the task finished, in epoch seconds. */
  ended: number;
  /** One-line summary of the result, or why it failed or stopped. */
  summary: string;
  /** Total agent time across runs, in seconds. */
  seconds: number;
  /** Number of recorded runs. */
  runs: number;
}

export interface DayGroup {
  /** Local YYYY-MM-DD key. */
  key: string;
  /** "Today", "Yesterday", or a short local date. */
  label: string;
  items: PastItem[];
}

export function isPast(task: Task): boolean {
  return task.status === "done" || task.status === "failed" || task.status === "cancelled";
}

export function endedAt(task: Task): number {
  return task.finished ?? (task.updated || task.created);
}

/** One-line summary of a past task's result, or why it failed or stopped. */
export function summaryOfPast(task: Task): string {
  const raw = task.status === "failed"
    ? stuckReason(task)
    : summaryOf(task.result) || summaryOf(lastRunResult(task));
  return raw.replace(/\s+/g, " ").trim();
}

function lastRunResult(task: Task): string {
  if (!task.runs?.length) return "";
  for (let i = task.runs.length - 1; i >= 0; i--) {
    const text = task.runs[i]!.result;
    if (text) return text;
  }
  return "";
}

/** Local YYYY-MM-DD key for a timestamp in epoch seconds. */
export function localDayKey(ts: number): string {
  const date = new Date(ts * 1000);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatDayLabel(date: Date, todayKey: string, yesterdayKey: string, todayYear: number): string {
  const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  if (key === todayKey) return "Today";
  if (key === yesterdayKey) return "Yesterday";
  return date.toLocaleDateString(
    "en-US",
    date.getFullYear() === todayYear
      ? { weekday: "short", month: "short", day: "numeric" }
      : { month: "short", day: "numeric", year: "numeric" },
  );
}

export function matchesPast(task: Task, filter: PastFilter, summary?: string): boolean {
  if (!isPast(task)) return false;
  if (filter.outcome !== "all" && task.status !== filter.outcome) return false;
  if (filter.agent !== "all" && task.to !== filter.agent) return false;
  const query = filter.search.trim().toLocaleLowerCase();
  if (!query) return true;
  if (matches(task, filter.agent, query)) return true;
  return (summary ?? summaryOfPast(task)).toLocaleLowerCase().includes(query);
}

/**
 * Past tasks that match `filter`, sorted newest first and grouped by local day.
 */
export function pastGroups(tasks: readonly Task[], filter: PastFilter, now: number): DayGroup[] {
  const items: PastItem[] = [];
  for (const task of tasks) {
    if (!isPast(task)) continue;
    if (filter.outcome !== "all" && task.status !== filter.outcome) continue;
    if (filter.agent !== "all" && task.to !== filter.agent) continue;
    const summary = summaryOfPast(task);
    if (!matchesPast(task, filter, summary)) continue;
    const { seconds, runs } = agentTime([task], now);
    items.push({ task, ended: endedAt(task), summary, seconds, runs });
  }

  items.sort((a, b) => b.ended - a.ended || b.task.created - a.task.created || b.task.id.localeCompare(a.task.id));

  const todayDate = new Date(now * 1000);
  const todayStart = new Date(todayDate.getFullYear(), todayDate.getMonth(), todayDate.getDate());
  const yesterdayStart = new Date(todayStart.getFullYear(), todayStart.getMonth(), todayStart.getDate() - 1);
  const todayYear = todayStart.getFullYear();
  const todayKey = localDayKey(todayStart.getTime() / 1000);
  const yesterdayKey = localDayKey(yesterdayStart.getTime() / 1000);

  const byDay = new Map<string, DayGroup>();
  for (const item of items) {
    const date = new Date(item.ended * 1000);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    let group = byDay.get(key);
    if (!group) {
      group = { key, label: formatDayLabel(date, todayKey, yesterdayKey, todayYear), items: [] };
      byDay.set(key, group);
    }
    group.items.push(item);
  }
  return [...byDay.values()];
}
