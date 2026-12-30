import assert from "node:assert/strict";
import { test } from "node:test";
import type { Architect, ArchitectChat } from "../../src/shared/types.ts";
import { chatList, chatTitle, reopenProblem } from "../../src/window/lib/chats.ts";

const chat = (id: string, last: number, title = id): ArchitectChat =>
  ({ id, provider: "claude", title, started: 1, last });
const architect = (chats?: ArchitectChat[]): Architect =>
  ({ provider: "claude", model: null, effort: null, heartbeat: null, ...(chats ? { chats } : {}) });

test("chats are listed newest first, and hidden for an engine that saves none", () => {
  assert.equal(chatList(architect()), null);
  assert.deepEqual(chatList(architect([])), []);
  const chats = [chat("a", 10), chat("b", 30), chat("c", 20)];
  assert.deepEqual(chatList(architect(chats))!.map((c) => c.id), ["b", "c", "a"]);
  assert.equal(chats[0]!.id, "a", "the snapshot is left as it was");
});

test("a chat without a title still has a name", () => {
  assert.equal(chatTitle(chat("a", 1, "  ")), "Untitled chat");
  assert.equal(chatTitle(chat("a", 1, "Add gift cards")), "Add gift cards");
});

test("only a chat that did not open is explained as such", () => {
  assert.equal(reopenProblem(null), null);
  assert.equal(reopenProblem({ status: "off" }), null);
  assert.equal(reopenProblem({ status: "running", provider: "claude", chat: "a" }), null);
  assert.equal(reopenProblem({ status: "ended", code: 1 }), null);
  assert.equal(reopenProblem({ status: "failed", message: "Could not start the architect." }), null);
  assert.match(reopenProblem({ status: "ended", code: 1, reopenFailed: true })!, /may have deleted it/);
  assert.match(reopenProblem({ status: "ended", code: 4, reopenFailed: true })!, /no longer in the list/);
  assert.equal(reopenProblem({ status: "failed", message: "Gone.", reopenFailed: true }), "Gone.");
});
