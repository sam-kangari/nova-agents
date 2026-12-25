import assert from "node:assert/strict";
import { test } from "node:test";
import { createReplay } from "../../src/window/lib/replay.ts";

function setup(asyncWrite = false) {
  let screen = "";
  let drawn = 0;
  const pending: (() => void)[] = [];
  const replay = createReplay((text, live, done) => {
    screen += text;
    drawn += live;
    if (done) {
      if (asyncWrite) pending.push(done);
      else done();
    }
  });
  return {
    replay,
    screen: () => screen,
    drawn: () => drawn,
    finishWrites() {
      while (pending.length) pending.shift()!();
    },
  };
}

test("held live output is written after the history, even when it matches the end", () => {
  const t = setup();
  t.replay.data(".");
  t.replay.data(".");
  t.replay.history("...");
  t.replay.data("!");
  assert.equal(t.screen(), ".....!");
  assert.equal(t.drawn(), 3);
});

test("replaying is true while history is being written, and live chunks wait until it finishes", () => {
  const t = setup(true);
  t.replay.data("live1 ");
  t.replay.history("hist ");
  assert.equal(t.replay.replaying, true);
  assert.equal(t.screen(), "hist ");
  assert.equal(t.drawn(), 0);

  t.replay.data("live2");
  assert.equal(t.screen(), "hist ");

  t.finishWrites();
  assert.equal(t.replay.replaying, false);
  assert.equal(t.screen(), "hist live1 live2");
  assert.equal(t.drawn(), "live1 live2".length);
});

test("with no history everything held is written and a second history call is ignored", () => {
  const t = setup();
  t.replay.data("a");
  t.replay.history("");
  assert.equal(t.replay.replaying, false);
  t.replay.history("late");
  t.replay.data("b");
  assert.equal(t.screen(), "ab");
  assert.equal(t.drawn(), 2);
});
