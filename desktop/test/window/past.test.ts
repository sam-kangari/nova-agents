import assert from "node:assert/strict";
import { test } from "node:test";
import type { Task, TaskRun } from "../../src/shared/types.ts";
import { endedAt, isPast, matchesPast, pastGroups, summaryOfPast } from "../../src/window/lib/past.ts";
import type { PastFilter } from "../../src/window/lib/past.ts";
import { task } from "./helpers.ts";

const ALL: PastFilter = { search: "", agent: "all", outcome: "all" };

const ts = (year: number, month: number, day: number, hour = 12, minute = 0): number =>
  new Date(year, month - 1, day, hour, minute, 0).getTime() / 1000;

const finishedRun = (started: number, seconds: number, result?: string): TaskRun => ({
  agent: "codex",
  model: null,
  effort: "medium",
  started,
  finished: started + seconds,
  outcome: "review",
  ...(result !== undefined ? { result } : {}),
});

test("isPast includes only done, failed and cancelled tasks", () => {
  assert.equal(isPast(task("T-0001", { status: "done" })), true);
  assert.equal(isPast(task("T-0002", { status: "failed" })), true);
  assert.equal(isPast(task("T-0003", { status: "cancelled" })), true);
  for (const status of ["queued", "running", "review", "blocked"] as const) {
    assert.equal(isPast(task("T-0004", { status })), false);
  }
});

test("pastGroups sorts newest first and groups by Today, Yesterday, and local date", () => {
  const now = ts(2026, 12, 30, 18, 0);
  const tasks = [
    task("T-0001", { status: "done", finished: ts(2025, 11, 5, 10, 0), title: "Last year" }),
    task("T-0002", { status: "done", finished: ts(2026, 12, 24, 9, 0), title: "Earlier this month" }),
    task("T-0003", { status: "failed", finished: ts(2026, 12, 29, 15, 0), title: "Yesterday afternoon" }),
    task("T-0004", { status: "cancelled", finished: ts(2026, 12, 30, 9, 0), title: "Today morning" }),
    task("T-0005", { status: "done", finished: ts(2026, 12, 30, 17, 0), title: "Today evening" }),
    task("T-0006", { status: "running", created: ts(2026, 12, 30, 17, 30), title: "Still running" }),
  ];

  const groups = pastGroups(tasks, ALL, now);
  assert.deepEqual(
    groups.map((g) => ({ key: g.key, label: g.label, ids: g.items.map((item) => item.task.id) })),
    [
      { key: "2026-12-30", label: "Today", ids: ["T-0005", "T-0004"] },
      { key: "2026-12-29", label: "Yesterday", ids: ["T-0003"] },
      {
        key: "2026-12-24",
        label: new Date(2026, 11, 24).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }),
        ids: ["T-0002"],
      },
      {
        key: "2025-11-05",
        label: new Date(2025, 10, 5).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
        ids: ["T-0001"],
      },
    ],
  );
});

test("Yesterday works across a year boundary", () => {
  const now = ts(2027, 1, 1, 10, 0);
  const groups = pastGroups([task("T-0001", { status: "done", finished: ts(2026, 12, 31, 22, 0) })], ALL, now);
  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.label, "Yesterday");
});

test("summaryOfPast extracts one-line summary, failed reason, and handles run fallback", () => {
  const done = task("T-0001", {
    status: "done",
    result: "## RESULT\nStatus: done\nSummary: Added   history screen\nFiles changed:\n- a.ts",
  });
  assert.equal(summaryOfPast(done), "Added history screen");

  const failed = task("T-0002", { status: "failed", result: "" });
  assert.equal(summaryOfPast(failed), "The worker stopped with an error");

  const cancelled = task("T-0003", { status: "cancelled", result: "" });
  assert.equal(summaryOfPast(cancelled), "");

  const fromRun = task("T-0004", {
    status: "done",
    result: "",
    runs: [finishedRun(100, 60, "## RESULT\nSummary: Finished from run")],
  });
  assert.equal(summaryOfPast(fromRun), "Finished from run");
});

test("filtering by agent, outcome and search across id, title, body and result", () => {
  const now = ts(2026, 12, 30, 18, 0);
  const tasks = [
    task("T-0001", {
      status: "done",
      to: "codex",
      title: "Checkout API",
      result: "## RESULT\nSummary: Added idempotency key",
      finished: now - 100,
    }),
    task("T-0002", {
      status: "failed",
      to: "gemini",
      title: "Search UI",
      result: "Timed out after 45 minutes",
      finished: now - 200,
    }),
    task("T-0003", {
      status: "cancelled",
      to: "sonnet",
      title: "Legacy export",
      finished: now - 300,
    }),
  ];

  assert.deepEqual(
    pastGroups(tasks, { search: "", agent: "gemini", outcome: "all" }, now).flatMap((g) => g.items.map((i) => i.task.id)),
    ["T-0002"],
  );
  assert.deepEqual(
    pastGroups(tasks, { search: "", agent: "all", outcome: "cancelled" }, now).flatMap((g) => g.items.map((i) => i.task.id)),
    ["T-0003"],
  );
  assert.deepEqual(
    pastGroups(tasks, { search: "idempotency", agent: "all", outcome: "all" }, now).flatMap((g) => g.items.map((i) => i.task.id)),
    ["T-0001"],
  );
  assert.equal(matchesPast(tasks[0]!, { search: "t-0001", agent: "codex", outcome: "done" }), true);
  assert.equal(matchesPast(tasks[0]!, { search: "t-0001", agent: "codex", outcome: "failed" }), false);
});

test("pastGroups computes agent time and run counts, including older tasks without runs", () => {
  const now = ts(2026, 12, 30, 18, 0);
  const multi = task("T-0001", {
    status: "done",
    finished: now - 60,
    runs: [finishedRun(now - 600, 120), finishedRun(now - 300, 180)],
  });
  const legacy = task("T-0002", {
    status: "done",
    started: now - 500,
    finished: now - 400,
    runs: [],
  });
  const neverRan = task("T-0003", {
    status: "cancelled",
    created: now - 800,
    updated: now - 700,
    finished: null,
    started: null,
    runs: [],
  });

  assert.equal(endedAt(neverRan), now - 700);
  const items = pastGroups([multi, legacy, neverRan], ALL, now).flatMap((g) => g.items);
  assert.deepEqual(
    items.map((i) => ({ id: i.task.id, seconds: i.seconds, runs: i.runs })),
    [
      { id: "T-0001", seconds: 300, runs: 2 },
      { id: "T-0002", seconds: 100, runs: 1 },
      { id: "T-0003", seconds: 0, runs: 0 },
    ],
  );
});

test("pastGroups handles 500 tasks quickly", () => {
  const now = ts(2026, 12, 30, 18, 0);
  const statuses: ("done" | "failed" | "cancelled")[] = ["done", "done", "done", "failed", "cancelled"];
  const agents = ["codex", "gemini", "sonnet"];
  const many: Task[] = [];
  for (let i = 0; i < 500; i++) {
    const end = now - i * 3600;
    many.push(
      task(`T-${String(i + 1).padStart(4, "0")}`, {
        status: statuses[i % statuses.length],
        to: agents[i % agents.length],
        title: `Task number ${i + 1}`,
        created: end - 1800,
        finished: end,
        result: `## RESULT\nStatus: done\nSummary: Completed item ${i + 1}`,
        runs: [finishedRun(end - 600, 300)],
      }),
    );
  }

  const start = performance.now();
  const groups = pastGroups(many, ALL, now);
  const elapsed = performance.now() - start;

  const total = groups.reduce((sum, g) => sum + g.items.length, 0);
  assert.equal(total, 500);
  assert.equal(groups[0]!.items[0]!.task.id, "T-0001");
  assert.equal(groups.at(-1)!.items.at(-1)!.task.id, "T-0500");
  assert.ok(elapsed < 250, `expected 500 tasks to group in under 250ms, took ${elapsed.toFixed(1)}ms`);
});
