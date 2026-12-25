import assert from "node:assert/strict";
import { test } from "node:test";
import { applyPlace, placeForDrop, placeForStep, placeForTop, queued } from "../../src/window/lib/queue.ts";
import { task } from "./helpers.ts";

test("queue order is priority, then order or created, then id", () => {
  const tasks = [
    task("T-0005", { priority: 1 }),
    task("T-0002"),
    task("T-0003", { order: 1 } as object),
    task("T-0004", { priority: 3 }),
    task("T-0001", { status: "running" }),
    task("T-0010", { created: 2 }),
  ];
  assert.deepEqual(queued(tasks).map((t) => t.id), ["T-0005", "T-0003", "T-0002", "T-0010", "T-0004"]);
});

const ids = ["a", "b", "c", "d"];

test("a place moves a task next to another", () => {
  assert.deepEqual(applyPlace(ids, "d", { before: "b" }), ["a", "d", "b", "c"]);
  assert.deepEqual(applyPlace(ids, "a", { after: "c" }), ["b", "c", "a", "d"]);
  assert.deepEqual(applyPlace(ids, "a", { after: "zz" }), ids);
});

const even = ids.map((id) => ({ id, priority: 2 as const }));

test("a drop that changes nothing asks for nothing", () => {
  assert.equal(placeForDrop(even, "b", "b", "d"), null);
  assert.equal(placeForDrop(even, "b", "c", "d"), null);
  assert.equal(placeForDrop(even, "d", null, "d"), null);
  assert.equal(placeForDrop(even, "x", "a", "d"), null);
  assert.equal(placeForDrop(even, "b", null, null), null);
});

test("a drop goes above a card or below the last one shown", () => {
  assert.deepEqual(placeForDrop(even, "d", "a", "d"), { before: "a" });
  assert.deepEqual(placeForDrop(even, "a", null, "d"), { after: "d" });
  // With a filter the last card shown may not be the last in the queue.
  assert.deepEqual(placeForDrop(even, "a", null, "c"), { after: "c" });
  assert.equal(placeForDrop(even, "d", null, "c"), null);
});

test("a drop that only changes the priority is a move", () => {
  const queue = [{ id: "a", priority: 1 as const }, { id: "b", priority: 2 as const }];
  assert.deepEqual(placeForDrop(queue, "a", "b", "b"), { before: "b" });
  assert.deepEqual(placeForDrop(queue, "b", null, "a"), { after: "a" });
  assert.equal(placeForDrop(queue, "b", "b", "b"), null);
});

test("steps and top stop at the ends", () => {
  assert.deepEqual(placeForStep(ids, "b", -1), { before: "a" });
  assert.deepEqual(placeForStep(ids, "b", 1), { after: "c" });
  assert.equal(placeForStep(ids, "a", -1), null);
  assert.equal(placeForStep(ids, "d", 1), null);
  assert.equal(placeForStep(ids, "x", 1), null);
  assert.deepEqual(placeForTop(ids, "c"), { before: "a" });
  assert.equal(placeForTop(ids, "a"), null);
});
