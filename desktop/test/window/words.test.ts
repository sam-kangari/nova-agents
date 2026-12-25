import assert from "node:assert/strict";
import { test } from "node:test";
import { dependentsIn, plainError } from "../../src/window/lib/errors.ts";
import { ago, plural, since, splitList } from "../../src/window/lib/format.ts";
import { historyOf } from "../../src/window/lib/history.ts";
import { keepSame, lineKind, logLines, newestLines, waitFor } from "../../src/window/lib/log.ts";
import { setupSteps, shellQuote } from "../../src/window/lib/setup.ts";
import { task } from "./helpers.ts";

test("engine refusals become plain words", () => {
  const no = (message: string, code = 1) => plainError({ ok: false, code, message });
  assert.equal(no("task is running; cancel first before editing"), "This task is running. Stop it first.");
  assert.match(no("not a model name: a b"), /not a model name/);
  assert.match(no("timed out", -1), /did not answer.*timed out/);
  assert.equal(no("something new."), "That did not work: something new.");
  assert.deepEqual(dependentsIn("unfinished tasks depend on T-0001: T-0002, T-0003; use --force to remove"), ["T-0002", "T-0003"]);
  assert.equal(dependentsIn("task is running"), null);
});

test("times and counts", () => {
  assert.equal(ago(100, 130), "just now");
  assert.equal(ago(0, 7200), "2 h ago");
  assert.equal(ago(0, 90000), "1 day ago");
  assert.equal(since(0, 65), "1m 05s");
  assert.equal(since(0, 3700), "1h 1m");
  assert.equal(plural(1, "task"), "1 task");
  assert.equal(plural(2, "task needs", "tasks need"), "2 tasks need");
  assert.deepEqual(splitList(" a, ,b "), ["a", "b"]);
});

test("log lines lose colours and keep the last redraw", () => {
  assert.deepEqual(logLines("\x1b[32mPASS\x1b[0m a\r\n10%\r90%\n\x1b]0;title\x07done\n"), ["PASS a", "90%", "done"]);
  assert.deepEqual([lineKind("PASS a"), lineKind("  FAIL b"), lineKind("· Edit"), lineKind("hello")], ["good", "bad", "tool", ""]);
});

test("only the newest log lines are kept", () => {
  assert.deepEqual(newestLines("1\n2\n3\n4\n", 2), { lines: ["3", "4"], earlier: 2 });
  assert.deepEqual(newestLines("\x1b[32ma\x1b[0m\nb", 2), { lines: ["a", "b"], earlier: 0 });
  assert.deepEqual(newestLines("", 2), { lines: [], earlier: 0 });
  assert.equal(newestLines("x\n".repeat(5000)).lines.length, 3000);
});

test("an unchanged read keeps the old object", () => {
  const first = { text: "a", truncated: false };
  assert.equal(keepSame(first, { text: "a", truncated: false }), first);
  assert.notEqual(keepSame(first, { text: "b", truncated: false }), first);
});

test("reads are at least two seconds apart", () => {
  assert.equal(waitFor(1000, 1500), 1500);
  assert.equal(waitFor(1000, 9000), 0);
});

test("history joins events with runs the events no longer hold", () => {
  const one = task("T-0001", {
    created: 10, from: "user",
    runs: [{ agent: "codex", model: null, effort: "low", started: 20, finished: 30, outcome: "review" },
      { agent: "codex", model: null, effort: "low", started: 50, finished: null, outcome: null }],
  });
  const events = [
    { ts: 40, type: "reject", from: "user", to: "codex", text: "add a test", task: "T-0001" },
    { ts: 50.5, type: "claim", from: "codex", to: null, text: "started", task: "T-0001" },
    { ts: 60, type: "approve", from: "architect", to: "codex", text: "approved", task: "T-0002" },
  ];
  assert.deepEqual(historyOf(one, events).map((i) => i.text), [
    "You added it", "codex started work", "You sent it back: add a test", "codex started work",
  ]);
});

test("setup steps quote any folder name", () => {
  assert.equal(shellQuote("/a b/sam's"), "'/a b/sam'\\''s'");
  assert.equal(setupSteps("notInstalled", "/p").commands[0], "cd '/p'");
  assert.match(setupSteps("notInstalled", "/p").commands[1]!, /git clone .*\.orchestra$/);
  assert.equal(setupSteps("oldEngine", "/p").commands[1], "git -C .orchestra pull");
});
