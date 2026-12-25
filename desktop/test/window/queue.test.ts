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

test("a drop that changes nothing asks for nothing", () => {
  assert.equal(placeForDrop(ids, "b", "b", "d"), null);
  assert.equal(placeForDrop(ids, "b", "c", "d"), null);
  assert.equal(placeForDrop(ids, "d", null, "d"), null);
  assert.equal(placeForDrop(ids, "x", "a", "d"), null);
  assert.equal(placeForDrop(ids, "b", null, null), null);
});

test("a drop goes above a card or below the last one shown", () => {
  assert.deepEqual(placeForDrop(ids, "d", "a", "d"), { before: "a" });
  assert.deepEqual(placeForDrop(ids, "a", null, "d"), { after: "d" });
  // With a filter the last card shown may not be the last in the queue.
  assert.deepEqual(placeForDrop(ids, "a", null, "c"), { after: "c" });
  assert.equal(placeForDrop(ids, "d", null, "c"), null);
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
