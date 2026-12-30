import assert from "node:assert/strict";
import { test } from "node:test";
import { ChatTitle, titleFrom } from "../src/main/chat-title.ts";
import type { ArchitectChat, Provider } from "../src/shared/types.ts";

const chat = (id: string, started: number, fields: Partial<ArchitectChat> = {}): ArchitectChat =>
  ({ id, provider: "claude", title: "", started, last: started, ...fields });

function keeper() {
  const saved: [Provider, string, string][] = [];
  return { saved, titles: new ChatTitle((...args) => saved.push(args)) };
}

test("a goal becomes one short line without control characters", () => {
  assert.equal(titleFrom("  add\n\tgift \x1bcards  "), "add gift cards");
  assert.equal(Array.from(titleFrom("😀".repeat(200))).length, 80);
});

test("the first goal waits until its chat shows up, then titles it once", () => {
  const { saved, titles } = keeper();
  const old = chat("old", 50);
  titles.begin("claude", 100, [old]);
  titles.check([chat("new", 101), old]);
  assert.deepEqual(saved, [], "no goal yet");
  titles.goal("first goal", [old]);
  titles.goal("second goal", [old]);
  titles.check([old]);
  titles.check([chat("new", 101), old]);
  titles.check([chat("later", 200), old]);
  assert.deepEqual(saved, [["claude", "new", "first goal"]]);
});

test("a chat that is already there when the goal is sent is titled at once", () => {
  const { saved, titles } = keeper();
  titles.begin("claude", 100, []);
  titles.goal("ship it", [chat("new", 100)]);
  assert.deepEqual(saved, [["claude", "new", "ship it"]]);
});

test("no other chat is ever titled", () => {
  const others: [string, ArchitectChat[]][] = [
    ["another CLI", [chat("a", 101, { provider: "codex" })]],
    ["started before", [chat("a", 99)]],
    ["was in the list before", [chat("known", 101)]],
    ["has a title", [chat("a", 101, { title: "mine" })]],
    ["two that could be it", [chat("a", 101), chat("b", 102)]],
  ];
  for (const [why, chats] of others) {
    const { saved, titles } = keeper();
    titles.begin("claude", 100, [chat("known", 101)]);
    titles.goal("goal", []);
    titles.check(chats);
    assert.deepEqual(saved, [], why);
  }
});

test("after the run ended, only a chat of that time is taken", () => {
  const { saved, titles } = keeper();
  titles.begin("claude", 100, []);
  titles.goal("goal", []);
  titles.end(110);
  titles.check([chat("someone-else", 111)]);
  assert.deepEqual(saved, []);
  titles.check([chat("ours", 105), chat("someone-else", 111)]);
  assert.deepEqual(saved, [["claude", "ours", "goal"]]);

  titles.begin("claude", 200, []);
  titles.end(201);
  titles.goal("too late", [chat("a", 200)]);
  titles.begin("claude", 300, []);
  titles.drop();
  titles.goal("a reopened chat", [chat("b", 301)]);
  assert.equal(saved.length, 1);
});
