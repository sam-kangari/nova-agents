import assert from "node:assert/strict";
import { test } from "node:test";
import { ArchitectSession, HIGH_WATER_CHARS, MAX_HISTORY_BYTES } from "../src/main/architect.ts";
import { fakePty } from "../testing/fake-pty.ts";

function started() {
  const pty = fakePty();
  const sent: string[] = [];
  const session = new ArchitectSession({
    engineHome: "/nowhere",
    projectRoot: "/nowhere",
    path: "/usr/bin:/bin",
    getProvider: () => "claude",
    isWindowLive: () => true,
    spawnPty: pty.spawn,
    onData: (chunk) => sent.push(chunk),
    onState: () => {},
  });
  session.start({ cols: 80, rows: 24 });
  return { pty, sent, session };
}

test("output goes to the page from the moment it takes the history", () => {
  const { pty, sent, session } = started();
  pty.print("one ");
  assert.deepEqual(sent, []);
  assert.equal(session.history(), "one ");
  pty.print("two ");
  assert.deepEqual(sent, ["two "]);

  session.onPageGone();
  pty.print("three ");
  assert.deepEqual(sent, ["two "]);
  assert.equal(session.history(), "one two three ");
  pty.print("four");
  assert.deepEqual(sent, ["two ", "four"]);

  // The same page stays attached through a new run of the CLI.
  session.start({ cols: 80, rows: 24 });
  pty.print("again");
  assert.equal(sent.at(-1), "again");
});

test("only what an attached page was sent can hold the CLI back", () => {
  const { pty, session } = started();
  const flood = "x".repeat(HIGH_WATER_CHARS + 1);
  pty.print(flood);
  assert.equal(pty.state.paused, false, "nobody is attached yet");

  session.history();
  pty.print(flood);
  assert.equal(pty.state.paused, true);
  session.onPageGone();
  assert.equal(pty.state.paused, false, "a page that went away cannot draw");
  pty.print(flood);
  assert.equal(pty.state.paused, false);

  session.history();
  pty.print(flood);
  assert.equal(pty.state.paused, true);
  session.drawn(flood.length);
  assert.equal(pty.state.paused, false);
});

test("a flood keeps the newest output without stalling", () => {
  const { pty, session } = started();
  const chunk = `${"a".repeat(1023)}\n`;
  const before = Date.now();
  for (let i = 0; i < 3 * 1024; i++) pty.print(chunk);
  pty.print("the end");
  assert.ok(Date.now() - before < 3000, "trimming must not run for every chunk");
  const history = session.history();
  assert.ok(Buffer.byteLength(history) <= MAX_HISTORY_BYTES);
  assert.ok(Buffer.byteLength(history) > MAX_HISTORY_BYTES - 2048);
  assert.ok(history.endsWith("the end"));
});


test("cleanup never groups unrelated processes by a missing Linux or Mac terminal", async () => {
  const { processesToStop } = await import("../src/main/architect.ts");
  for (const tty of ["?", "??", ""]) {
    const table = [
      { pid: 1, ppid: 0, tty },
      { pid: 10, ppid: 1, tty },
      { pid: 20, ppid: 10, tty },
      { pid: 30, ppid: 20, tty },
      { pid: 40, ppid: 1, tty },
    ];
    assert.deepEqual([...processesToStop(table, 20, 10)], [20, 30]);
  }
  assert.deepEqual([...processesToStop([
    { pid: 20, ppid: 10, tty: "pts/2" },
    { pid: 30, ppid: 1, tty: "pts/2" },
    { pid: 10, ppid: 1, tty: "pts/2" },
    { pid: 40, ppid: 1, tty: "pts/3" },
  ], 20, 10)], [20, 30]);
});
