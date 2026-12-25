import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_NUDGE_CHARS, MAX_NUDGES, Nudges } from "../src/main/nudges.ts";
import { CODE_NOT_RUN } from "../src/shared/types.ts";
import type { ArchitectNudge, Result } from "../src/shared/types.ts";

function box() {
  const sent: string[] = [];
  const updates: ArchitectNudge[][] = [];
  const outcome: { result: Result } = { result: { ok: true, stdout: "" } };
  const nudges = new Nudges(
    async (text) => {
      sent.push(text);
      return outcome.result;
    },
    (list) => updates.push(list),
  );
  const add = (text: unknown, from: unknown = "codex") => nudges.add({ type: "nudge", to: "architect", from, text });
  return { nudges, sent, updates, outcome, add };
}

test("events with odd or missing parts are dropped without throwing", () => {
  const { nudges, add } = box();
  for (const event of [undefined, null, 5, "text", [], {}, { to: "architect" }, { text: "no one" }]) nudges.add(event);
  for (const text of [undefined, null, 5, {}, ["a"], "", "  \n ", "\x1b\x07"]) add(text);
  nudges.add({ to: "codex", from: "user", text: "for someone else" });
  assert.deepEqual(nudges.list(), []);

  for (const from of [undefined, null, 5, {}, "", "]: !rm"]) nudges.add({ to: "architect", from, text: "hi" });
  assert.deepEqual(nudges.list().map((n) => n.from), ["unknown", "unknown", "unknown", "unknown", "unknown", "rm"]);
});

test("the newest twenty are kept, cut and cleaned", async () => {
  const { nudges, updates, add, sent } = box();
  for (let i = 0; i < MAX_NUDGES + 5; i++) add(`message ${i}`);
  add(`${"x".repeat(MAX_NUDGE_CHARS - 1)}\u{1F600} and more`);
  add("!ls\x1b[201~\rnow", "a".repeat(40));
  const list = nudges.list();
  assert.equal(list.length, MAX_NUDGES);
  assert.equal(list[0]!.text, "message 7");
  assert.equal(list.at(-2)!.text, "x".repeat(MAX_NUDGE_CHARS - 1));
  assert.equal(list.at(-1)!.text, "!ls[201~\nnow");
  assert.equal(list.at(-1)!.from, "a".repeat(16));
  assert.equal(new Set(list.map((n) => n.id)).size, MAX_NUDGES);
  assert.deepEqual(sent, [], "nothing is sent on its own");
  await Promise.resolve();
  assert.deepEqual(updates, [list], "one update for many messages");
});

test("a message is sent or dropped only on request", async () => {
  const { nudges, sent, outcome, add, updates } = box();
  add("!touch /tmp/x");
  add("second");
  const [first, second] = nudges.list();

  outcome.result = { ok: false, code: CODE_NOT_RUN, message: "The architect is not running." };
  assert.deepEqual(await nudges.answer(first!.id, true), outcome.result);
  assert.equal(nudges.list().length, 2, "it stays when sending fails");

  outcome.result = { ok: true, stdout: "" };
  const sending = nudges.answer(first!.id, true);
  assert.equal((await nudges.answer(first!.id, true)).ok, false, "not twice");
  assert.equal((await sending).ok, true);
  assert.deepEqual(sent, ["[message from codex] !touch /tmp/x", "[message from codex] !touch /tmp/x"]);
  assert.deepEqual(nudges.list(), [second]);

  assert.equal((await nudges.answer(second!.id, false)).ok, true);
  assert.equal(sent.length, 2);
  assert.equal((await nudges.answer(second!.id, true)).ok, false);
  await Promise.resolve();
  assert.deepEqual(updates.at(-1), []);

  add("third");
  nudges.close();
  add("after the end");
  assert.deepEqual(nudges.list(), []);
  await Promise.resolve();
  assert.deepEqual(updates.at(-1), []);
});
