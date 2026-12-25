import assert from "node:assert/strict";
import { test } from "node:test";
import { inStage, matches, needsYou, waitingOn } from "../../src/window/lib/tasks.ts";
import { runState } from "../../src/window/lib/team.ts";
import { task } from "./helpers.ts";

test("what needs you: review first, then blocked, then failed", () => {
  const tasks = [
    task("T-0001", { status: "failed" }),
    task("T-0002", { status: "blocked" }),
    task("T-0003", { status: "review" }),
    task("T-0004", { status: "review", priority: 1 }),
    task("T-0005", { status: "running" }),
  ];
  assert.deepEqual(needsYou(tasks).map((t) => t.id), ["T-0004", "T-0003", "T-0002", "T-0001"]);
});

test("done shows the newest first", () => {
  const tasks = [task("T-0001", { status: "done", finished: 10 }), task("T-0002", { status: "done", finished: 20 })];
  assert.deepEqual(inStage(tasks, ["done"]).map((t) => t.id), ["T-0002", "T-0001"]);
});

test("a task waits only for dependencies that are not done", () => {
  const tasks = [task("T-0001", { status: "done" }), task("T-0002"), task("T-0003", { deps: ["T-0001", "T-0002", "T-0099"] })];
  assert.deepEqual(waitingOn(tasks[2]!, tasks).map((t) => t.id), ["T-0002"]);
});

test("filter by agent and search in id, title, text and agent", () => {
  const one = task("T-0007", { title: "Refund flow", body: "Never charge twice", to: "codex" });
  assert.ok(matches(one, "all", ""));
  assert.ok(matches(one, "codex", "  REFUND "));
  assert.ok(matches(one, "all", "charge"));
  assert.ok(matches(one, "all", "t-0007"));
  assert.ok(!matches(one, "gemini", ""));
  assert.ok(!matches(one, "all", "gift"));
});

test("a team run from a terminal shows as busy until it ends", () => {
  const record = { live: true, owner: "tmux" as const, run: "x", pid: 1, started: 1 };
  assert.deepEqual(runState({ status: "off" }, record), { status: "busy", owner: "tmux" });
  const elsewhere = { status: "busyElsewhere" as const, owner: "tmux" as const, run: "x" };
  assert.deepEqual(runState(elsewhere, { ...record, live: false }), { status: "off" });
  assert.deepEqual(runState(elsewhere, record), { status: "busy", owner: "tmux" });
  // The app's own team wins over a record that is not up to date yet.
  assert.equal(runState({ status: "running" }, record).status, "running");
  assert.equal(runState({ status: "off" }, { ...record, owner: "app" }).status, "off");
});
