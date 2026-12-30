// Pure calculations for the Insights screen. Timestamps are epoch seconds.
import type { Agent, Task, TaskRun } from "../../shared/types.ts";
import { endedAt } from "./past.ts";

export type InsightsRange = "today" | "7d" | "30d" | "all";

export interface InsightsFilter {
  range: InsightsRange;
  agent: string;
}

export interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export interface TimeBucket {
  key: string;
  label: string;
  shortLabel: string;
  total: number;
  byAgent: Record<string, number>;
}

export interface AgentTimeRow {
  agent: string;
  seconds: number;
  runs: number;
}

export interface AgentOutcomeRow {
  agent: string;
  done: number;
  failed: number;
  cancelled: number;
  total: number;
}

export interface ModelRunRow {
  model: string;
  recorded: boolean;
  runs: number;
  seconds: number;
  agent: string;
}

export interface InsightsSummary {
  boardTasks: number;
  doneCount: number;
  firstTimeCount: number;
  firstTimeRate: number | null;
  avgTaskSeconds: number | null;
  totalAgentSeconds: number;
  totalRuns: number;
  hourly: boolean;
  bucketAgents: string[];
  buckets: TimeBucket[];
  timeByAgent: AgentTimeRow[];
  outcomesByAgent: AgentOutcomeRow[];
  runsByModel: ModelRunRow[];
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = formatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    formatterCache.set(timeZone, fmt);
  }
  return fmt;
}

export function localParts(ts: number, timeZone?: string): LocalParts {
  if (!timeZone) {
    const d = new Date(ts * 1000);
    return {
      year: d.getFullYear(),
      month: d.getMonth() + 1,
      day: d.getDate(),
      hour: d.getHours(),
      minute: d.getMinutes(),
      second: d.getSeconds(),
    };
  }
  const parts = partsFormatter(timeZone).formatToParts(new Date(ts * 1000));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour") % 24,
    minute: get("minute"),
    second: get("second"),
  };
}

export function localMidnight(year: number, month: number, day: number, timeZone?: string): number {
  if (!timeZone) return new Date(year, month - 1, day, 0, 0, 0).getTime() / 1000;
  const targetUtc = Date.UTC(year, month - 1, day, 0, 0, 0) / 1000;
  const p1 = localParts(targetUtc, timeZone);
  const shown1 = Date.UTC(p1.year, p1.month - 1, p1.day, p1.hour, p1.minute, p1.second) / 1000;
  const candidate = targetUtc - (shown1 - targetUtc);
  const p2 = localParts(candidate, timeZone);
  const shown2 = Date.UTC(p2.year, p2.month - 1, p2.day, p2.hour, p2.minute, p2.second) / 1000;
  return candidate - (shown2 - targetUtc);
}

function shiftCalendarDay(year: number, month: number, day: number, delta: number) {
  const d = new Date(Date.UTC(year, month - 1, day + delta));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

export function dayKey(ts: number, timeZone?: string): string {
  const p = localParts(ts, timeZone);
  return dayKeyFromParts(p.year, p.month, p.day);
}

function dayKeyFromParts(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function formatDayLabel(year: number, month: number, day: number, todayYear: number, todayKey: string): string {
  const key = dayKeyFromParts(year, month, day);
  if (key === todayKey) return "Today";
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    ...(year !== todayYear ? { year: "numeric" } : {}),
  });
}

function formatShortDay(year: number, month: number, day: number, todayKey: string): string {
  if (dayKeyFromParts(year, month, day) === todayKey) return "Today";
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
  });
}

export function rangeBounds(range: InsightsRange, now: number, timeZone?: string): { start: number | null; end: number } {
  if (range === "all") return { start: null, end: now };
  const today = localParts(now, timeZone);
  const daysBack = range === "today" ? 0 : range === "7d" ? 6 : 29;
  const first = shiftCalendarDay(today.year, today.month, today.day, -daysBack);
  return { start: localMidnight(first.year, first.month, first.day, timeZone), end: now };
}

function inRange(ts: number, start: number | null, end: number): boolean {
  if (start === null) return true;
  return ts >= start && ts <= end;
}

function taskRuns(task: Task): readonly TaskRun[] {
  if (task.runs?.length) return task.runs;
  if (task.started == null) return [];
  return [{
    agent: task.to,
    model: task.model,
    effort: task.effort,
    started: task.started,
    finished: task.finished,
    outcome: task.status === "running" ? null : task.status,
  }];
}

function runOverlap(run: TaskRun, task: Task, start: number | null, end: number): { overlap: number; inWindow: boolean } {
  if (run.started == null) return { overlap: 0, inWindow: false };
  if (run.finished == null && task.status !== "running") return { overlap: 0, inWindow: false };
  const runStart = run.started;
  const runEnd = run.finished ?? end;
  if (runEnd < runStart) return { overlap: 0, inWindow: false };
  const from = start === null ? runStart : Math.max(runStart, start);
  const to = start === null ? runEnd : Math.min(runEnd, end);
  if (runEnd === runStart) {
    const inside = start === null || (runStart >= start && runStart <= end);
    return { overlap: 0, inWindow: inside };
  }
  const overlap = Math.max(0, to - from);
  return { overlap, inWindow: overlap > 0 };
}

function totalTaskSeconds(task: Task, now: number): number {
  let seconds = 0;
  for (const run of taskRuns(task)) {
    if (run.started == null || (run.finished == null && task.status !== "running")) continue;
    seconds += Math.max(0, (run.finished ?? now) - run.started);
  }
  return Math.floor(seconds);
}

function taskRunCount(task: Task): number {
  if (task.runs?.length) return task.runs.length;
  return task.started != null ? 1 : 0;
}

function orderedAgents(seen: Iterable<string>, agents: readonly Agent[]): string[] {
  const rank = new Map(agents.map((a, index) => [a.id, index]));
  return [...new Set(seen)].sort((a, b) => {
    const ra = rank.get(a);
    const rb = rank.get(b);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return a.localeCompare(b);
  });
}

function buildDayList(
  range: InsightsRange,
  doneDates: LocalParts[],
  today: LocalParts,
): { year: number; month: number; day: number }[] {
  if (range === "7d" || range === "30d") {
    const span = range === "7d" ? 6 : 29;
    const days: { year: number; month: number; day: number }[] = [];
    for (let offset = -span; offset <= 0; offset++) {
      days.push(shiftCalendarDay(today.year, today.month, today.day, offset));
    }
    return days;
  }
  if (doneDates.length === 0) return [];
  const sorted = [...doneDates].sort(
    (a, b) => Date.UTC(a.year, a.month - 1, a.day) - Date.UTC(b.year, b.month - 1, b.day),
  );
  const first = sorted[0]!;
  const lastDone = sorted[sorted.length - 1]!;
  const firstUtc = Date.UTC(first.year, first.month - 1, first.day);
  const todayUtc = Date.UTC(today.year, today.month - 1, today.day);
  const lastUtc = Math.max(todayUtc, Date.UTC(lastDone.year, lastDone.month - 1, lastDone.day));
  const spanDays = Math.round((lastUtc - firstUtc) / 86400000);
  if (spanDays > 180) {
    const seen = new Map<string, { year: number; month: number; day: number }>();
    for (const d of sorted) seen.set(dayKeyFromParts(d.year, d.month, d.day), { year: d.year, month: d.month, day: d.day });
    seen.set(dayKeyFromParts(today.year, today.month, today.day), { year: today.year, month: today.month, day: today.day });
    return [...seen.values()].sort(
      (a, b) => Date.UTC(a.year, a.month - 1, a.day) - Date.UTC(b.year, b.month - 1, b.day),
    );
  }
  const days: { year: number; month: number; day: number }[] = [];
  for (let i = 0; i <= spanDays; i++) {
    days.push(shiftCalendarDay(first.year, first.month, first.day, i));
  }
  return days;
}

/** Agents to show in the filter chips, preserving board order then past/run agents. */
export function insightsAgents(agents: readonly Agent[], tasks: readonly Task[]): string[] {
  const active = new Set<string>();
  for (const task of tasks) {
    if (task.status === "done" || task.status === "failed" || task.status === "cancelled") {
      if (task.to) active.add(task.to);
    }
    for (const run of task.runs ?? []) if (run.agent) active.add(run.agent);
  }
  const list: string[] = [];
  const seen = new Set<string>();
  for (const agent of agents) {
    if (agent.enabled || active.has(agent.id)) {
      seen.add(agent.id);
      list.push(agent.id);
    }
  }
  for (const id of [...active].sort()) {
    if (!seen.has(id)) {
      seen.add(id);
      list.push(id);
    }
  }
  return list;
}

export function computeInsights(
  tasks: readonly Task[],
  agents: readonly Agent[],
  filter: InsightsFilter,
  now: number,
  timeZone?: string,
): InsightsSummary {
  const { start, end } = rangeBounds(filter.range, now, timeZone);
  const today = localParts(now, timeZone);
  const todayKey = dayKeyFromParts(today.year, today.month, today.day);
  const hourly = filter.range === "today";

  const doneInRange: { task: Task; finishedAt: number; parts: LocalParts }[] = [];
  const outcomeMap = new Map<string, AgentOutcomeRow>();
  let firstTimeCount = 0;
  let finishedTaskTimeSum = 0;

  for (const task of tasks) {
    if (filter.agent !== "all" && task.to !== filter.agent) continue;
    if (task.status !== "done" && task.status !== "failed" && task.status !== "cancelled") continue;
    const finishedAt = endedAt(task);
    if (!inRange(finishedAt, start, end)) continue;

    let outcome = outcomeMap.get(task.to);
    if (!outcome) {
      outcome = { agent: task.to, done: 0, failed: 0, cancelled: 0, total: 0 };
      outcomeMap.set(task.to, outcome);
    }
    outcome[task.status] += 1;
    outcome.total += 1;

    if (task.status === "done") {
      doneInRange.push({ task, finishedAt, parts: localParts(finishedAt, timeZone) });
      if (taskRunCount(task) === 1) firstTimeCount += 1;
      finishedTaskTimeSum += totalTaskSeconds(task, now);
    }
  }

  const timeMap = new Map<string, { seconds: number; runs: number }>();
  const modelMap = new Map<string, { recorded: boolean; runs: number; seconds: number; agents: Map<string, number> }>();
  let totalRawSeconds = 0;
  let totalRuns = 0;

  for (const task of tasks) {
    for (const run of taskRuns(task)) {
      const runAgent = run.agent || task.to;
      if (filter.agent !== "all" && runAgent !== filter.agent) continue;
      const { overlap, inWindow } = runOverlap(run, task, start, end);
      if (!inWindow) continue;

      totalRawSeconds += overlap;
      totalRuns += 1;

      const agentEntry = timeMap.get(runAgent) ?? { seconds: 0, runs: 0 };
      agentEntry.seconds += overlap;
      agentEntry.runs += 1;
      timeMap.set(runAgent, agentEntry);

      const rawModel = run.model?.trim() ?? "";
      const modelKey = rawModel ? `m:${rawModel}` : "u:";
      let modelEntry = modelMap.get(modelKey);
      if (!modelEntry) {
        modelEntry = { recorded: Boolean(rawModel), runs: 0, seconds: 0, agents: new Map() };
        modelMap.set(modelKey, modelEntry);
      }
      modelEntry.runs += 1;
      modelEntry.seconds += overlap;
      modelEntry.agents.set(runAgent, (modelEntry.agents.get(runAgent) ?? 0) + 1);
    }
  }

  const bucketAgents = orderedAgents(doneInRange.map((d) => d.task.to), agents);
  const buckets: TimeBucket[] = [];

  if (hourly) {
    const byHour = Array.from({ length: 24 }, (_, hour) => {
      const label = `${String(hour).padStart(2, "0")}:00`;
      const shortLabel = String(hour).padStart(2, "0");
      return { key: shortLabel, label, shortLabel, total: 0, byAgent: {} as Record<string, number> };
    });
    for (const { task, parts } of doneInRange) {
      const bucket = byHour[parts.hour]!;
      bucket.total += 1;
      bucket.byAgent[task.to] = (bucket.byAgent[task.to] ?? 0) + 1;
    }
    buckets.push(...byHour);
  } else {
    const dayList = buildDayList(filter.range, doneInRange.map((d) => d.parts), today);
    const byDay = new Map<string, TimeBucket>();
    for (const d of dayList) {
      const key = dayKeyFromParts(d.year, d.month, d.day);
      byDay.set(key, {
        key,
        label: formatDayLabel(d.year, d.month, d.day, today.year, todayKey),
        shortLabel: formatShortDay(d.year, d.month, d.day, todayKey),
        total: 0,
        byAgent: {},
      });
    }
    for (const { task, parts } of doneInRange) {
      const key = dayKeyFromParts(parts.year, parts.month, parts.day);
      const bucket = byDay.get(key);
      if (!bucket) continue;
      bucket.total += 1;
      bucket.byAgent[task.to] = (bucket.byAgent[task.to] ?? 0) + 1;
    }
    buckets.push(...byDay.values());
  }

  const agentOrder = new Map(orderedAgents([...timeMap.keys(), ...outcomeMap.keys()], agents).map((id, i) => [id, i]));

  const timeByAgent: AgentTimeRow[] = [...timeMap.entries()]
    .map(([agent, row]) => ({ agent, seconds: Math.floor(row.seconds), runs: row.runs }))
    .sort((a, b) => b.seconds - a.seconds || b.runs - a.runs || (agentOrder.get(a.agent) ?? 99) - (agentOrder.get(b.agent) ?? 99));

  const outcomesByAgent: AgentOutcomeRow[] = [...outcomeMap.values()]
    .sort((a, b) => b.total - a.total || b.done - a.done || (agentOrder.get(a.agent) ?? 99) - (agentOrder.get(b.agent) ?? 99));

  const runsByModel: ModelRunRow[] = [...modelMap.entries()]
    .map(([key, row]) => {
      let dominant = "any";
      if (row.agents.size === 1) {
        dominant = [...row.agents.keys()][0]!;
      } else if (row.agents.size > 1) {
        const sorted = [...row.agents.entries()].sort((a, b) => b[1] - a[1]);
        dominant = sorted[0]![1] > sorted[1]![1] ? sorted[0]![0] : "any";
      }
      return {
        model: row.recorded ? key.slice(2) : "Not recorded",
        recorded: row.recorded,
        runs: row.runs,
        seconds: Math.floor(row.seconds),
        agent: dominant,
      };
    })
    .sort((a, b) => b.runs - a.runs || b.seconds - a.seconds || a.model.localeCompare(b.model));

  const doneCount = doneInRange.length;
  return {
    boardTasks: tasks.length,
    doneCount,
    firstTimeCount,
    firstTimeRate: doneCount === 0 ? null : Math.round((firstTimeCount / doneCount) * 100),
    avgTaskSeconds: doneCount === 0 ? null : Math.round(finishedTaskTimeSum / doneCount),
    totalAgentSeconds: Math.floor(totalRawSeconds),
    totalRuns,
    hourly,
    bucketAgents,
    buckets,
    timeByAgent,
    outcomesByAgent,
    runsByModel,
  };
}
