import assert from "node:assert/strict";
import { test } from "node:test";
import type { BoardEvent, TaskRun } from "../../src/shared/types.ts";
import { conversationOf, splitNote } from "../../src/window/lib/conversation.ts";
import type { Entry } from "../../src/window/lib/conversation.ts";
import { task } from "./helpers.ts";

const run = (started: number, finished: number | null, outcome: string | null, result?: string): TaskRun =>
  ({ agent: "codex", model: null, effort: "medium", started, finished, outcome, ...(result === undefined ? {} : { result }) });

const event = (ts: number, type: string, from: string, text: string, id = "T-0001"): BoardEvent =>
  ({ ts, type, from, to: "codex", text, task: id });

/** One short line for each entry. */
const lines = (entries: Entry[]) => entries.map((e) => {
  if (e.kind === "run") return `run ${e.number}: ${e.result}`;
  if (e.kind === "message") return `${e.from} ${e.label}: ${e.text}`;
  if (e.kind === "event") return e.text;
  return `${e.kind}: ${e.text}`;
});

test("notes lose their prefix and get a label", () => {
  assert.deepEqual(splitNote("CHANGES REQUESTED: again"), { label: "Sent back", text: "again" });
  assert.deepEqual(splitNote("FOLLOW UP: more\nand this"), { label: "Follow up", text: "more\nand this" });
  assert.deepEqual(splitNote("BLOCKED: no file"), { label: "Blocked", text: "no file" });
  assert.deepEqual(splitNote("APPROVED: nice"), { label: "Approved", text: "nice" });
  assert.deepEqual(splitNote("remember this"), { label: "Note", text: "remember this" });
});

test("brief, runs, messages and small events come in time order, each message once", () => {
  const one = task("T-0001", {
    created: 10, from: "user", body: "Make it", status: "done", result: "third",
    runs: [run(20, 30, "review", "first"), run(50, 60, "review", "second"), run(80, 90, "review", "third")],
    notes: [
      { from: "user", ts: 40.01, text: "CHANGES REQUESTED: add a test" },
      { from: "user", ts: 70.01, text: "FOLLOW UP: also the docs" },
      { from: "user", ts: 100.01, text: "APPROVED: good" },
    ],
  });
  const events = [
    event(10, "task", "user", "created (medium): Title"),
    event(20, "claim", "codex", "started"),
    event(25, "msg", "codex", "halfway"),
    event(30, "submit", "codex", "first"),
    event(40, "reject", "user", "add a test"),
    event(45, "edit", "user", "edited"),
    event(70, "continue", "user", "also the docs"),
    event(75, "move", "user", "moved"),
    event(95, "requeue", "user", "requeued"),
    event(100, "approve", "user", "good"),
    event(110, "msg", "gemini", "other task", "T-0002"),
  ];
  assert.deepEqual(lines(conversationOf(one, events)), [
    "brief: Make it",
    "You added it",
    "codex Message: halfway",
    "run 1: first",
    "user Sent back: add a test",
    "You changed it",
    "run 2: second",
    "user Follow up: also the docs",
    "You moved it in the queue",
    "run 3: third",
    "You queued it again",
    "user Approved: good",
  ]);
});

test("a message only the events hold is still shown, and a plain approval is one quiet line", () => {
  const one = task("T-0001", { created: 10, status: "done" });
  const events = [
    event(20, "reject", "architect", "retry must not charge twice"),
    event(30, "approve", "user", "approved"),
    event(40, "cancel", "user", "cancelled: no longer needed"),
  ];
  assert.deepEqual(lines(conversationOf(one, events)), [
    "brief: ",
    // The board no longer holds the event that added it.
    "architect added it",
    "architect Sent back: retry must not charge twice",
    "You approved it",
    "You stopped it: no longer needed",
  ]);
});

test("an old task shows its result at the last run that handed something in", () => {
  const old = task("T-0001", {
    status: "queued", result: "handed in", runs: [run(20, 30, "review"), run(50, 60, "requeued")],
  });
  assert.deepEqual(lines(conversationOf(old, [])).filter((l) => l.startsWith("run")), ["run 1: handed in", "run 2: "]);

  const running = task("T-0001", {
    status: "running", started: 50, result: "earlier", runs: [run(20, 30, "review"), run(50, null, null)],
  });
  const entries = conversationOf(running, [event(55, "msg", "codex", "working on it")]);
  assert.deepEqual(lines(entries).slice(2), ["run 1: earlier", "codex Message: working on it", "run 2: "]);
  const last = entries.at(-1)!;
  assert.ok(last.kind === "run" && last.live);
});

test("a result is never shown twice", () => {
  const long = "x".repeat(40);
  const cut = task("T-0001", {
    status: "review", result: long, runs: [run(20, 30, "review", "first"), run(50, 60, "review", `${"x".repeat(10)}\n(cut)`)],
  });
  assert.deepEqual(lines(conversationOf(cut, [])).slice(2), ["run 1: first", `run 2: ${long}`]);

  // The newest run was stopped and the result is still the first one's.
  const stopped = task("T-0001", {
    status: "queued", result: "first", runs: [run(20, 30, "review", "first"), run(50, 60, "requeued")],
  });
  assert.deepEqual(lines(conversationOf(stopped, [])).slice(2), ["run 1: first", "run 2: "]);
});

test("boards with no runs, and stopped tasks", () => {
  const bare = task("T-0001", { status: "done", result: "all good", updated: 90 });
  assert.deepEqual(lines(conversationOf(bare, [event(80, "done", "codex", "all good")])).slice(2),
    ["codex finished it", "result: all good"]);

  const started = task("T-0001", { status: "review", result: "all good", started: 20, finished: 30 });
  assert.deepEqual(lines(conversationOf(started, [event(30, "submit", "codex", "all good")])).slice(2), ["run 1: all good"]);

  // Stopping puts the reason in the result: the stopped line says it.
  const cancelled = task("T-0001", { status: "cancelled", result: "not needed", updated: 30 });
  assert.deepEqual(lines(conversationOf(cancelled, [event(30, "cancel", "user", "cancelled: not needed")])).slice(2),
    ["You stopped it: not needed"]);
  // Stopped with no reason: the result is still what the agent handed in.
  assert.deepEqual(lines(conversationOf(cancelled, [event(30, "cancel", "user", "cancelled")])).slice(2),
    ["result: not needed", "You stopped it"]);
});
