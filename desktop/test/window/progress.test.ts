import assert from "node:assert/strict";
import { test } from "node:test";
import type { RunProgress, TaskRun } from "../../src/shared/types.ts";
import { boardProgress, openRunProgress, taskProgress } from "../../src/window/lib/progress.ts";
import { task } from "./helpers.ts";

const run = (finished: number | null, progress?: RunProgress | null): TaskRun => ({
  agent: "codex",
  model: null,
  effort: "medium",
  started: 100,
  finished,
  outcome: finished == null ? null : "review",
  ...(progress !== undefined ? { progress } : {}),
});

test("boardProgress is null when nothing is open", () => {
  assert.equal(boardProgress([]), null);
  assert.equal(
    boardProgress([
      task("T-0001", { status: "done", finished: 200 }),
      task("T-0002", { status: "failed", finished: 210 }),
      task("T-0003", { status: "cancelled", finished: 220 }),
    ]),
    null,
  );
});

test("boardProgress counts open tasks and tasks finished since the oldest open task, excluding cancelled", () => {
  const tasks = [
    // Finished before the oldest open task was created: outside the batch.
    task("T-0001", { status: "done", created: 10, finished: 90 }),
    task("T-0002", { status: "failed", created: 20, finished: 95 }),
    // Oldest open task created at 100.
    task("T-0003", { status: "review", created: 100 }),
    task("T-0004", { status: "running", created: 120 }),
    task("T-0005", { status: "queued", created: 130 }),
    task("T-0006", { status: "blocked", created: 140 }),
    // Finished since 100: included unless cancelled.
    task("T-0007", { status: "done", created: 50, finished: 100 }),
    task("T-0008", { status: "done", created: 60, finished: 150 }),
    task("T-0009", { status: "done", created: 70, updated: 160, finished: null }),
    task("T-0010", { status: "done", created: 80, finished: 170 }),
    task("T-0011", { status: "done", created: 85, finished: 180 }),
    task("T-0012", { status: "failed", created: 110, finished: 190 }),
    task("T-0013", { status: "cancelled", created: 105, finished: 195 }),
  ];

  const result = boardProgress(tasks);
  assert.deepEqual(result, {
    done: 5,
    review: 1,
    running: 1,
    rest: 3, // queued + blocked + failed in batch
    total: 10,
    label: "5 of 10 done, 1 to review",
  });
});

test("boardProgress formats labels cleanly with or without review and running tasks", () => {
  const withReview = boardProgress([
    task("T-0001", { status: "done", created: 10, finished: 150 }),
    task("T-0002", { status: "done", created: 10, finished: 160 }),
    task("T-0003", { status: "review", created: 100 }),
    task("T-0004", { status: "queued", created: 110 }),
  ]);
  assert.equal(withReview?.label, "2 of 4 done, 1 to review");

  const withRunning = boardProgress([
    task("T-0001", { status: "done", created: 10, finished: 150 }),
    task("T-0002", { status: "running", created: 100 }),
    task("T-0003", { status: "queued", created: 110 }),
  ]);
  assert.equal(withRunning?.label, "1 of 3 done, 1 running");

  const onlyQueued = boardProgress([
    task("T-0001", { status: "queued", created: 100 }),
    task("T-0002", { status: "blocked", created: 110 }),
  ]);
  assert.equal(onlyQueued?.label, "0 of 2 done");
});

test("taskProgress returns null for non-running tasks", () => {
  for (const status of ["queued", "review", "blocked", "done", "failed", "cancelled"] as const) {
    const one = task("T-0001", {
      status,
      runs: [run(null, { step: 2, total: 5, text: "testing", ts: 120 })],
    });
    assert.equal(taskProgress(one), null);
    assert.equal(openRunProgress(one), null);
  }
});

test("taskProgress fills step - 1 of total and is never full while running", () => {
  const mid = task("T-0001", {
    status: "running",
    runs: [run(null, { step: 2, total: 5, text: "writing the tests", ts: 120 })],
  });
  assert.deepEqual(taskProgress(mid), {
    determinate: true,
    step: 2,
    total: 5,
    done: 1,
    fraction: 0.2,
    text: "writing the tests",
    label: "Step 2 of 5: writing the tests",
  });

  const last = task("T-0002", {
    status: "running",
    runs: [run(null, { step: 5, total: 5, text: "final check", ts: 130 })],
  });
  const lastState = taskProgress(last);
  assert.ok(lastState?.determinate);
  assert.equal(lastState.done, 4);
  assert.equal(lastState.fraction, 0.8);
  assert.ok(lastState.fraction < 1);

  const single = task("T-0003", {
    status: "running",
    runs: [run(null, { step: 1, total: 1, text: "", ts: 130 })],
  });
  const singleState = taskProgress(single);
  assert.ok(singleState?.determinate);
  assert.equal(singleState.done, 0);
  assert.equal(singleState.fraction, 0);
  assert.equal(singleState.label, "Step 1 of 1");

  const zero = task("T-0004", {
    status: "running",
    runs: [run(null, { step: 0, total: 4, text: "starting", ts: 130 })],
  });
  const zeroState = taskProgress(zero);
  assert.ok(zeroState?.determinate);
  assert.equal(zeroState.done, 0);
  assert.equal(zeroState.fraction, 0);
  assert.equal(zeroState.label, "Step 0 of 4: starting");
});

test("taskProgress is indeterminate without a report on the open run", () => {
  const noRuns = task("T-0001", { status: "running", runs: [] });
  assert.deepEqual(taskProgress(noRuns), { determinate: false });

  // Earlier finished run had progress, but the current open run has none.
  const newRun = task("T-0002", {
    status: "running",
    runs: [run(150, { step: 3, total: 4, text: "earlier run", ts: 140 }), run(null, null)],
  });
  assert.deepEqual(taskProgress(newRun), { determinate: false });

  // Malformed report falls back to indeterminate.
  const invalid = task("T-0003", {
    status: "running",
    runs: [run(null, { step: 1, total: 0, text: "bad", ts: 140 })],
  });
  assert.deepEqual(taskProgress(invalid), { determinate: false });
});
