import assert from "node:assert/strict";
import { test } from "node:test";
import type { TaskRun } from "../../src/shared/types.ts";
import { computeInsights, dayKey, insightsAgents, localMidnight, rangeBounds } from "../../src/window/lib/insights.ts";
import { agent, task } from "./helpers.ts";

const TEAM = [
  agent("codex", { type: "codex" }),
  agent("gemini", { type: "gemini" }),
  agent("sonnet", { type: "claude" }),
];

const utcTs = (year: number, month: number, day: number, hour = 12, minute = 0, second = 0): number =>
  Date.UTC(year, month - 1, day, hour, minute, second) / 1000;

const mkRun = (
  agentId: string,
  started: number,
  finished: number | null,
  model: string | null = `${agentId}-model`,
  outcome: string | null = finished === null ? null : "review",
): TaskRun => ({
  agent: agentId,
  model,
  effort: "medium",
  started,
  finished,
  outcome,
});

test("empty board returns zero counts, null rates and empty charts", () => {
  const now = utcTs(2026, 12, 31, 14, 0);

  const today = computeInsights([], TEAM, { range: "today", agent: "all" }, now, "UTC");
  assert.equal(today.boardTasks, 0);
  assert.equal(today.doneCount, 0);
  assert.equal(today.firstTimeCount, 0);
  assert.equal(today.firstTimeRate, null);
  assert.equal(today.avgTaskSeconds, null);
  assert.equal(today.totalAgentSeconds, 0);
  assert.equal(today.totalRuns, 0);
  assert.equal(today.hourly, true);
  assert.equal(today.buckets.length, 24);
  assert.ok(today.buckets.every((b) => b.total === 0));
  assert.deepEqual(today.timeByAgent, []);
  assert.deepEqual(today.outcomesByAgent, []);
  assert.deepEqual(today.runsByModel, []);

  const seven = computeInsights([], TEAM, { range: "7d", agent: "all" }, now, "UTC");
  assert.equal(seven.hourly, false);
  assert.equal(seven.buckets.length, 7);
  assert.equal(seven.buckets[0]!.key, "2026-12-25");
  assert.equal(seven.buckets[6]!.key, "2026-12-31");

  const thirty = computeInsights([], TEAM, { range: "30d", agent: "all" }, now, "UTC");
  assert.equal(thirty.buckets.length, 30);

  const all = computeInsights([], TEAM, { range: "all", agent: "all" }, now, "UTC");
  assert.equal(all.buckets.length, 0);
});

test("range edges include exact midnight start and clip crossing runs", () => {
  const now = utcTs(2026, 12, 31, 10, 0);
  const todayStart = localMidnight(2026, 12, 31, "UTC");
  const sevenStart = localMidnight(2026, 12, 25, "UTC");
  const thirtyStart = localMidnight(2026, 12, 2, "UTC");

  assert.equal(rangeBounds("today", now, "UTC").start, todayStart);
  assert.equal(rangeBounds("7d", now, "UTC").start, sevenStart);
  assert.equal(rangeBounds("30d", now, "UTC").start, thirtyStart);
  assert.equal(rangeBounds("all", now, "UTC").start, null);

  const tasks = [
    // Finished exactly at today's midnight: counts in today, run crossed midnight (100s before + 100s at/after? finished=todayStart means 0s in today)
    task("T-0001", {
      status: "done",
      to: "codex",
      finished: todayStart,
      runs: [mkRun("codex", todayStart - 100, todayStart)],
    }),
    // Finished 1 second before today's midnight: excluded from today, included in 7d
    task("T-0002", {
      status: "done",
      to: "gemini",
      finished: todayStart - 1,
      runs: [mkRun("gemini", todayStart - 61, todayStart - 1)],
    }),
    // Run spans midnight into today: 120s yesterday, 180s today
    task("T-0003", {
      status: "done",
      to: "sonnet",
      finished: todayStart + 180,
      runs: [mkRun("sonnet", todayStart - 120, todayStart + 180)],
    }),
    // 1 second before 7d start: excluded from 7d, included in 30d
    task("T-0004", {
      status: "done",
      to: "codex",
      finished: sevenStart - 1,
      runs: [mkRun("codex", sevenStart - 201, sevenStart - 1)],
    }),
    // 1 second before 30d start: excluded from 30d, included in all
    task("T-0005", {
      status: "done",
      to: "gemini",
      finished: thirtyStart - 1,
      runs: [mkRun("gemini", thirtyStart - 301, thirtyStart - 1)],
    }),
    // Zero-duration run inside today
    task("T-0006", {
      status: "failed",
      to: "codex",
      finished: todayStart + 60,
      runs: [mkRun("codex", todayStart + 60, todayStart + 60, "gpt-6", "failed")],
    }),
  ];

  const today = computeInsights(tasks, TEAM, { range: "today", agent: "all" }, now, "UTC");
  assert.equal(today.doneCount, 2);
  assert.equal(today.totalAgentSeconds, 180);
  // T-0003 run (180s overlap) + T-0006 zero-duration run inside today; T-0001 ended at todayStart (0 overlap)
  assert.equal(today.totalRuns, 2);

  const seven = computeInsights(tasks, TEAM, { range: "7d", agent: "all" }, now, "UTC");
  assert.equal(seven.doneCount, 3);
  assert.equal(seven.totalAgentSeconds, 100 + 60 + 300);

  const thirty = computeInsights(tasks, TEAM, { range: "30d", agent: "all" }, now, "UTC");
  assert.equal(thirty.doneCount, 4);
  assert.equal(thirty.totalAgentSeconds, 100 + 60 + 300 + 200);

  const all = computeInsights(tasks, TEAM, { range: "all", agent: "all" }, now, "UTC");
  assert.equal(all.doneCount, 5);
  assert.equal(all.totalAgentSeconds, 100 + 60 + 300 + 200 + 300);
});

test("day buckets and hour buckets respect local time zones and stack by agent", () => {
  // 2026-12-31 02:30 UTC is 2026-12-30 21:30 in America/New_York (EST, UTC-5)
  const ts = utcTs(2026, 12, 31, 2, 30);
  assert.equal(dayKey(ts, "UTC"), "2026-12-31");
  assert.equal(dayKey(ts, "America/New_York"), "2026-12-30");

  const now = utcTs(2026, 12, 31, 15, 0);
  const tasks = [
    task("T-0001", { status: "done", to: "codex", finished: ts, runs: [mkRun("codex", ts - 120, ts)] }),
    task("T-0002", { status: "done", to: "gemini", finished: ts + 10, runs: [mkRun("gemini", ts - 60, ts + 10)] }),
    task("T-0003", {
      status: "done",
      to: "sonnet",
      finished: utcTs(2026, 12, 28, 10, 0),
      runs: [mkRun("sonnet", utcTs(2026, 12, 28, 9, 50), utcTs(2026, 12, 28, 10, 0))],
    }),
  ];

  const utcToday = computeInsights(tasks, TEAM, { range: "today", agent: "all" }, now, "UTC");
  assert.equal(utcToday.doneCount, 2);
  assert.deepEqual(utcToday.bucketAgents, ["codex", "gemini"]);
  assert.equal(utcToday.buckets[2]!.total, 2);
  assert.deepEqual(utcToday.buckets[2]!.byAgent, { codex: 1, gemini: 1 });

  const nyToday = computeInsights(tasks, TEAM, { range: "today", agent: "all" }, now, "America/New_York");
  assert.equal(nyToday.doneCount, 0);

  const ny7d = computeInsights(tasks, TEAM, { range: "7d", agent: "all" }, now, "America/New_York");
  assert.equal(ny7d.doneCount, 3);
  const dec30 = ny7d.buckets.find((b) => b.key === "2026-12-30");
  const dec28 = ny7d.buckets.find((b) => b.key === "2026-12-28");
  assert.equal(dec30?.total, 2);
  assert.deepEqual(dec30?.byAgent, { codex: 1, gemini: 1 });
  assert.equal(dec28?.total, 1);
  assert.deepEqual(dec28?.byAgent, { sonnet: 1 });

  const all = computeInsights(tasks, TEAM, { range: "all", agent: "all" }, now, "UTC");
  assert.deepEqual(all.buckets.map((b) => b.key), ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31"]);
});

test("running runs count up to snapshot.now, open runs on stopped tasks are ignored, legacy fallback works", () => {
  const now = utcTs(2026, 12, 31, 12, 0);
  const todayStart = localMidnight(2026, 12, 31, "UTC");

  const tasks = [
    // Running run started 200s before todayStart and still running at now (12h = 43200s)
    task("T-0001", {
      status: "running",
      to: "codex",
      runs: [mkRun("codex", todayStart - 200, null, "gpt-6.2-sol", null)],
    }),
    // Open run on a non-running task (queued): ignored just like lib/time.ts
    task("T-0002", {
      status: "queued",
      to: "gemini",
      runs: [mkRun("gemini", now - 300, null, "gemini-4", null)],
    }),
    // Legacy task without runs array
    task("T-0003", {
      status: "done",
      to: "sonnet",
      started: now - 500,
      finished: now - 200,
      model: "sonnet-legacy",
      runs: [],
    }),
  ];

  const today = computeInsights(tasks, TEAM, { range: "today", agent: "all" }, now, "UTC");
  assert.equal(today.totalAgentSeconds, 12 * 3600 + 300);
  assert.equal(today.totalRuns, 2);
  assert.deepEqual(today.timeByAgent, [
    { agent: "codex", seconds: 12 * 3600, runs: 1 },
    { agent: "sonnet", seconds: 300, runs: 1 },
  ]);

  const all = computeInsights(tasks, TEAM, { range: "all", agent: "all" }, now, "UTC");
  assert.equal(all.totalAgentSeconds, 12 * 3600 + 200 + 300);
  assert.equal(all.doneCount, 1);
  assert.equal(all.firstTimeRate, 100);
  assert.equal(all.avgTaskSeconds, 300);
});

test("rework lowers first-time approval while tracking outcomes and runs per model", () => {
  const now = utcTs(2026, 12, 31, 16, 0);
  const tasks = [
    // First-time done (1 run, 120s)
    task("T-0001", {
      status: "done",
      to: "codex",
      finished: now - 100,
      runs: [mkRun("codex", now - 220, now - 100, "gpt-6.2-sol")],
    }),
    // Rework done (3 runs: 100s + 80s + 60s = 240s)
    task("T-0002", {
      status: "done",
      to: "sonnet",
      finished: now - 50,
      runs: [
        mkRun("sonnet", now - 600, now - 500, "sonnet"),
        mkRun("sonnet", now - 400, now - 320, "sonnet"),
        mkRun("sonnet", now - 200, now - 140, "sonnet"),
      ],
    }),
    // Rework done with 2 runs (60s + 60s = 120s), unrecorded model
    task("T-0003", {
      status: "done",
      to: "gemini",
      finished: now - 40,
      runs: [
        mkRun("gemini", now - 300, now - 240, null),
        mkRun("gemini", now - 200, now - 140, null),
      ],
    }),
    // Failed and cancelled tasks
    task("T-0004", {
      status: "failed",
      to: "codex",
      finished: now - 30,
      runs: [mkRun("codex", now - 180, now - 30, "gpt-6.2-sol", "failed")],
    }),
    task("T-0005", {
      status: "cancelled",
      to: "gemini",
      finished: now - 20,
      runs: [],
    }),
    // Active review task should not appear in done/failed/cancelled outcomes
    task("T-0006", {
      status: "review",
      to: "codex",
      runs: [mkRun("codex", now - 90, now - 10, "gpt-6.2-sol", "review")],
    }),
  ];

  const all = computeInsights(tasks, TEAM, { range: "7d", agent: "all" }, now, "UTC");
  assert.equal(all.doneCount, 3);
  assert.equal(all.firstTimeCount, 1);
  assert.equal(all.firstTimeRate, 33);
  // Average of 120, 240, 120 = 160s
  assert.equal(all.avgTaskSeconds, 160);
  // Total runs across all 6 tasks: 1 + 3 + 2 + 1 + 0 + 1 = 8
  assert.equal(all.totalRuns, 8);
  assert.equal(all.totalAgentSeconds, 120 + 240 + 120 + 150 + 80);

  assert.deepEqual(all.outcomesByAgent, [
    { agent: "codex", done: 1, failed: 1, cancelled: 0, total: 2 },
    { agent: "gemini", done: 1, failed: 0, cancelled: 1, total: 2 },
    { agent: "sonnet", done: 1, failed: 0, cancelled: 0, total: 1 },
  ]);

  assert.deepEqual(all.runsByModel, [
    { model: "gpt-6.2-sol", recorded: true, runs: 3, seconds: 350, agent: "codex" },
    { model: "sonnet", recorded: true, runs: 3, seconds: 240, agent: "sonnet" },
    { model: "Not recorded", recorded: false, runs: 2, seconds: 120, agent: "gemini" },
  ]);

  // Agent filter narrows everything to sonnet
  const onlySonnet = computeInsights(tasks, TEAM, { range: "7d", agent: "sonnet" }, now, "UTC");
  assert.equal(onlySonnet.doneCount, 1);
  assert.equal(onlySonnet.firstTimeCount, 0);
  assert.equal(onlySonnet.firstTimeRate, 0);
  assert.equal(onlySonnet.avgTaskSeconds, 240);
  assert.equal(onlySonnet.totalAgentSeconds, 240);
  assert.equal(onlySonnet.runsByModel.length, 1);

  // Disabled or past agent shows up in insightsAgents
  const disabledLocal = agent("local", { enabled: false });
  const list = insightsAgents([...TEAM, disabledLocal], [
    task("T-0007", { status: "done", to: "local", finished: now - 10 }),
  ]);
  assert.deepEqual(list, ["codex", "gemini", "sonnet", "local"]);
});
