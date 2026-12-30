import assert from "node:assert/strict";
import { test } from "node:test";
import { arrivals, createMotionLog, FRESH_MS } from "../../src/window/lib/motion.ts";
import { task } from "./helpers.ts";

const running = () => [task("T-0001", { status: "running" }), task("T-0002", { status: "running" })];
const handedIn = () => [task("T-0001", { status: "review" }), task("T-0002", { status: "done" })];

function logAt() {
  let now = 1000;
  return { log: createMotionLog(() => now), wait: (ms: number) => { now += ms; } };
}

test("only a task that was already there and changed state arrives", () => {
  const before = [task("T-0001", { status: "running" }), task("T-0002", { status: "review" }), task("T-0003", { status: "done" })];
  const after = [
    task("T-0001", { status: "review" }), task("T-0002", { status: "done" }), task("T-0003", { status: "done" }),
    task("T-0004", { status: "review" }),
  ];
  assert.deepEqual([...arrivals(before, after)], [["T-0001", "review"], ["T-0002", "done"]]);
  assert.equal(arrivals(after, after).size, 0);
});

test("the first board moves nothing", () => {
  const { log } = logAt();
  log.see(handedIn(), "board");
  assert.equal(log.arrived("T-0001"), undefined);
  assert.equal(log.arrived("T-0002"), undefined);
  assert.equal(log.badgeUp(), false);
});

test("a change moves once, and a refresh or a later look does not start it again", () => {
  const { log, wait } = logAt();
  log.see(running(), "board");
  const next = handedIn();
  log.see(next, "board");
  assert.equal(log.arrived("T-0001"), "review");
  assert.equal(log.arrived("T-0002"), "done");
  assert.equal(log.badgeUp(), true);
  // The same board drawn again, and an unchanged read of it, keep the mark while it plays.
  log.see(next, "board");
  log.see(handedIn(), "board");
  assert.equal(log.arrived("T-0001"), "review");
  wait(FRESH_MS);
  log.see(handedIn(), "board");
  assert.equal(log.arrived("T-0001"), undefined);
  assert.equal(log.arrived("T-0002"), undefined);
  assert.equal(log.badgeUp(), false);
});

test("another view forgets what has not moved, so it never replays", () => {
  const { log } = logAt();
  log.see(running(), "board");
  const next = handedIn();
  log.see(next, "board");
  log.sent("goal");
  log.see(next, "team");
  assert.equal(log.arrived("T-0001"), undefined);
  assert.equal(log.badgeUp(), false);
  assert.equal(log.justSent("goal"), false);
  log.see(next, "board");
  assert.equal(log.arrived("T-0001"), undefined);
});

test("a change that comes with a new view still moves", () => {
  const { log } = logAt();
  log.see(running(), "board");
  log.see(handedIn(), "team");
  assert.equal(log.arrived("T-0001"), "review");
});

test("a task that moved on is not arriving any more", () => {
  const { log } = logAt();
  log.see(running(), "board");
  log.see(handedIn(), "board");
  log.see([task("T-0001", { status: "queued" }), task("T-0002", { status: "done" })], "board");
  assert.equal(log.arrived("T-0001"), undefined);
  assert.equal(log.arrived("T-0002"), "done");
});

test("the badge moves up only when the number rises", () => {
  const { log } = logAt();
  log.see(handedIn(), "board");
  log.see([task("T-0001", { status: "queued" }), task("T-0002", { status: "done" })], "board");
  assert.equal(log.badgeUp(), false);
});

test("a sent message is fresh for one motion", () => {
  const { log, wait } = logAt();
  assert.equal(log.justSent("goal"), false);
  log.sent("goal");
  assert.equal(log.justSent("goal"), true);
  assert.equal(log.justSent("nudge"), false);
  wait(FRESH_MS);
  assert.equal(log.justSent("goal"), false);
});
