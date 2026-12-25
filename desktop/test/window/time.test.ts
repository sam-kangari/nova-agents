import assert from "node:assert/strict";
import { test } from "node:test";
import { agentTime, duration } from "../../src/window/lib/time.ts";
import { task } from "./helpers.ts";

const run = (started: number, finished: number | null) =>
  ({ agent: "codex", model: null, effort: "low", started, finished, outcome: null });

test("agent time adds every run, also ones at the same moment", () => {
  const one = task("T-0001", { status: "done", runs: [run(0, 600), run(1000, 1030)] });
  const two = task("T-0002", { status: "done", runs: [run(0, 600)] });
  assert.deepEqual(agentTime([one, two], 9999), { seconds: 1230, runs: 3 });
});

test("an open run counts only while the task runs", () => {
  assert.deepEqual(agentTime([task("T-0001", { status: "running", runs: [run(100, null)] })], 145), { seconds: 45, runs: 1 });
  assert.deepEqual(agentTime([task("T-0001", { status: "queued", runs: [run(100, null)] })], 145), { seconds: 0, runs: 0 });
});

test("a task without runs uses its own times", () => {
  assert.deepEqual(agentTime([task("T-0001", { status: "done", started: 10, finished: 70, runs: [] })], 500), { seconds: 60, runs: 1 });
  assert.deepEqual(agentTime([task("T-0001", { started: null, runs: [] })], 500), { seconds: 0, runs: 0 });
});

test("durations are short and readable", () => {
  assert.deepEqual([0, 45, 750, 725, 7500, 97200].map(duration), ["0s", "45s", "12m 30s", "12m 05s", "2h 05m", "1d 3h"]);
});
