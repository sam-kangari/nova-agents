import assert from "node:assert/strict";
import { test } from "node:test";
import { createReplay } from "../../src/window/lib/replay.ts";

function setup() {
  let screen = "";
  let drawn = 0;
  const replay = createReplay(
    (text, live) => { screen += text; drawn += live; },
    (live) => { drawn += live; },
  );
  return { replay, screen: () => screen, drawn: () => drawn };
}

test("output held while history is read is not written twice", () => {
  const t = setup();
  t.replay.data("two ");
  t.replay.data("three ");
  t.replay.history("one two three ");
  t.replay.data("four");
  assert.equal(t.screen(), "one two three four");
  // Every live character is reported, drawn again or not; history is not live.
  assert.equal(t.drawn(), "two three four".length);
});

test("output that the history does not cover is written after it", () => {
  const t = setup();
  t.replay.data("two ");
  t.replay.data("three ");
  t.replay.history("one two ");
  assert.equal(t.screen(), "one two three ");
  assert.equal(t.drawn(), "two three ".length);
});

test("with no history everything held is written", () => {
  const t = setup();
  t.replay.data("a");
  t.replay.history("");
  t.replay.history("late");
  t.replay.data("b");
  assert.equal(t.screen(), "ab");
  assert.equal(t.drawn(), 2);
});
