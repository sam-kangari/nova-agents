import assert from "node:assert/strict";
import { test } from "node:test";
import { QuitPrompt } from "../src/main/quit.ts";
import type { QuitChoice } from "../src/shared/types.ts";

function prompt(live = true, shownTimeoutMs = 10_000) {
  const seen = { revealed: 0, asked: 0, system: 0 };
  let choose: (choice: QuitChoice) => void = () => {};
  const quit = new QuitPrompt({
    isWindowLive: () => live,
    reveal: () => void seen.revealed++,
    sendQuestion: () => void seen.asked++,
    askSystem: () => {
      seen.system++;
      return new Promise((resolve) => (choose = resolve));
    },
    shownTimeoutMs,
  });
  return { quit, seen, choose: (choice: QuitChoice) => choose(choice) };
}

test("the window is brought back and asked", async () => {
  const { quit, seen } = prompt();
  const asked = quit.ask();
  assert.deepEqual(seen, { revealed: 1, asked: 1, system: 0 });
  quit.shown();
  quit.answer("keep");
  assert.equal(await asked, "keep");
  assert.equal(seen.system, 0);
});

test("a window that cannot show the question leaves it to the system", async () => {
  const closed = prompt(false);
  const first = closed.quit.ask();
  closed.choose("stop");
  assert.equal(await first, "stop");
  assert.deepEqual(closed.seen, { revealed: 0, asked: 0, system: 1 });

  const silent = prompt(true, 10);
  const second = silent.quit.ask();
  while (!silent.seen.system) await new Promise((resolve) => setTimeout(resolve, 5));
  silent.choose("cancel");
  assert.equal(await second, "cancel");
});

test("a question that is never answered does not block the next quit", async () => {
  const { quit, seen, choose } = prompt();
  const first = quit.ask();
  quit.shown();
  assert.equal(await quit.ask(), null);
  await Promise.resolve();
  assert.equal(seen.system, 1);
  // A third try and a late answer from the window change nothing.
  assert.equal(await quit.ask(), null);
  quit.answer("stop");
  choose("cancel");
  assert.equal(await first, "cancel");
  assert.equal(seen.system, 1);

  const next = quit.ask();
  quit.answer("stop");
  assert.equal(await next, "stop");
  assert.equal(seen.asked, 2);
});
