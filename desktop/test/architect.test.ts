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

/** A session whose CLI can be made to end, with what it was started with. */
function withExit() {
  const clock = { now: 1_000_000 };
  const envs: Array<Record<string, string>> = [];
  const pty = fakePty();
  let exit: (end: { exitCode: number }) => void = () => {};
  const session = new ArchitectSession({
    engineHome: "/nowhere",
    projectRoot: "/nowhere",
    path: "/usr/bin:/bin",
    getProvider: () => "claude",
    isWindowLive: () => true,
    now: () => clock.now,
    spawnPty: ((...call: Parameters<typeof pty.spawn>) => {
      envs.push((call[2] as { env: Record<string, string> }).env);
      const onExit = (listener: typeof exit) => void (exit = listener);
      return { ...pty.spawn(...call), onExit };
    }) as unknown as typeof pty.spawn,
    onData: () => {},
    onState: () => {},
  });
  const size = { cols: 80, rows: 24 };
  return { session, envs, clock, size, end: (exitCode: number) => exit({ exitCode }) };
}

test("a saved chat is reopened in its own CLI, and only when one is asked for", (t) => {
  process.env.ORCH_ARCHITECT_RESUME = "inherited";
  t.after(() => delete process.env.ORCH_ARCHITECT_RESUME);
  const { session, envs, size } = withExit();

  assert.deepEqual(session.start(size), { status: "running", provider: "claude" });
  assert.equal(envs[0]!.ORCH_ARCHITECT_RESUME, undefined);
  assert.deepEqual(session.start(size, undefined, { id: "abc", provider: "codex" }),
    { status: "running", provider: "codex", chat: "abc" });
  assert.equal(envs[1]!.ORCH_ARCHITECT_RESUME, "abc");
});

test("a chat that ends at once with an error could not be reopened", () => {
  const { session, clock, size, end } = withExit();
  const chat = { id: "abc", provider: "claude" } as const;
  const ended = (code: number, after: number, reopen: boolean) => {
    session.start(size, undefined, reopen ? chat : undefined);
    clock.now += after;
    end(code);
    return session.state;
  };
  assert.deepEqual(ended(1, 500, true), { status: "ended", code: 1, reopenFailed: true });
  assert.deepEqual(ended(4, 60_000, true), { status: "ended", code: 4, reopenFailed: true });
  // It worked for a while, was closed by hand, has no CLI, or was never a saved chat.
  assert.deepEqual(ended(1, 60_000, true), { status: "ended", code: 1 });
  assert.deepEqual(ended(0, 500, true), { status: "ended", code: 0 });
  assert.deepEqual(ended(127, 500, true), { status: "ended", code: 127 });
  assert.deepEqual(ended(1, 500, false), { status: "ended", code: 1 });
});

test("a CLI that only warns about a missing chat does not go on with a new one", () => {
  const { spawn: spawnPty, print } = fakePty();
  const session = new ArchitectSession({
    engineHome: "/engine",
    projectRoot: "/project",
    path: "/bin",
    getProvider: () => "gemini",
    isWindowLive: () => true,
    spawnPty,
    onData: () => {},
    onState: () => {},
  });
  const size = { cols: 80, rows: 24 };
  const chat = { id: "abc", provider: "gemini" } as const;

  session.start(size, undefined, chat);
  print('warning: conversation "ab');
  assert.equal(session.state.status, "running");
  print('c" not found\r\nWelcome');
  assert.deepEqual(session.state, { status: "ended", code: 1, reopenFailed: true });

  // The same words later on, or in a new chat, are only text.
  session.start(size, undefined, chat);
  print("x".repeat(9000));
  print('conversation "abc" not found');
  assert.equal(session.state.status, "running");
  session.start(size);
  print('conversation "abc" not found');
  assert.equal(session.state.status, "running");
});

test("refusing a chat leaves a running CLI alone", () => {
  const { session, size } = withExit();
  assert.deepEqual(session.refuseChat("Gone."), { status: "failed", message: "Gone.", reopenFailed: true });
  assert.deepEqual(session.state, { status: "failed", message: "Gone.", reopenFailed: true });
  session.start(size);
  assert.equal(session.refuseChat("Gone.").status, "failed");
  assert.equal(session.state.status, "running");
});

test("the phone command goes only to a running Claude architect", async () => {
  const { pty, session } = started();
  const size = { cols: 80, rows: 24 };
  for (const provider of ["codex", "gemini"] as const) {
    session.start(size, undefined, { id: "abc", provider });
    assert.equal((await session.openPhone()).ok, false);
  }
  session.stop();
  assert.equal((await session.openPhone()).ok, false);
  assert.deepEqual(pty.written, []);

  session.start(size);
  assert.equal((await session.openPhone()).ok, true);
  assert.deepEqual(pty.written, ["\x1b[200~/remote-control\x1b[201~", "\r"]);
});
