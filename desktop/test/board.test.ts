import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Board } from "../src/core/board.ts";
import type { BoardOptions } from "../src/core/board.ts";
import { Engine } from "../src/core/engine.ts";
import type { CallOptions } from "../src/core/engine.ts";
import type { BoardEvent, BoardState, Result } from "../src/shared/types.ts";
import { waitFor, workspace } from "../testing/workspace.ts";

/** Counts snapshot reads and can fail or slow them. */
class WatchedEngine extends Engine {
  reads = 0;
  active = 0;
  most = 0;
  delayMs = 0;
  answer: Result | null = null;

  override async run(args: readonly string[], options?: CallOptions): Promise<Result> {
    if (args[0] !== "snapshot") return super.run(args, options);
    this.reads++;
    this.most = Math.max(this.most, ++this.active);
    try {
      await sleep(this.delayMs);
      return this.answer ?? (await super.run(args, options));
    } finally {
      this.active--;
    }
  }
}

async function setup(t: TestContext, options: BoardOptions = { debounceMs: 30, pollMs: 200 }) {
  const ws = workspace(t);
  // As after install: the state folder exists.
  await ws.run("init");
  const engine = new WatchedEngine({ home: ws.home, env: ws.env });
  const board = new Board(engine, options);
  const changes: BoardState[] = [];
  const nudges: BoardEvent[] = [];
  board.onChange((state) => changes.push(state));
  board.onNudge((event) => nudges.push(event));
  ws.defer(() => board.stop());
  const add = (title: string) => ws.run("add", "--to", "codex", "--title", title);
  const acquire = () => ws.run("team", "acquire", "--owner", "app", "--run", "test", "--pid", String(process.pid));
  return { ws, engine, board, changes, nudges, add, acquire, titles: () => board.current.snapshot?.tasks.map((x) => x.title) };
}

test("reads only when a file changed and reports only real changes", async (t) => {
  const { ws, engine, board, changes, add, titles } = await setup(t);
  await board.start();
  assert.equal(changes.length, 1);
  assert.equal(board.current.stale, false);
  assert.deepEqual(titles(), []);

  // A snapshot itself touches the event file; that must not start a loop.
  await sleep(1000);
  assert.equal(engine.reads, 1);

  await add("One");
  await waitFor(() => titles()?.length === 1, "the new task");
  await sleep(700);
  const reads = engine.reads;
  const reported = changes.length;
  await sleep(700);
  assert.equal(engine.reads, reads);

  // Same content, new file time: read again, say nothing.
  const file = join(ws.home, "state/tasks/T-0001.json");
  utimesSync(file, new Date(), new Date(Date.now() + 5000));
  await waitFor(() => engine.reads > reads, "another read");
  await sleep(400);
  assert.equal(changes.length, reported);

  const settings = join(ws.home, "settings.json");
  writeFileSync(settings, readFileSync(settings, "utf8").replace('"enabled":false', '"enabled":true'));
  await waitFor(() => changes.length > reported, "the settings change");
});

test("the poll finds changes without any file event", async (t) => {
  const { board, add, titles } = await setup(t, { debounceMs: 60000, pollMs: 100 });
  await board.start();
  await add("Found by the poll");
  await waitFor(() => titles()?.length === 1, "the new task");
});

test("never reads twice at once and ends on the newest content", async (t) => {
  const { engine, board, add, titles } = await setup(t, { debounceMs: 10, pollMs: 50 });
  engine.delayMs = 300;
  await board.start();
  for (let i = 0; i < 6; i++) await add(`Task ${i}`);
  await waitFor(() => titles()?.length === 6, "all tasks");
  assert.equal(engine.most, 1);
});

test("several nudges between two reads all arrive once, old ones never", async (t) => {
  const { ws, engine, board, nudges, add, acquire, titles } = await setup(t);
  await acquire();
  await ws.run("nudge", "architect", "from before");
  engine.delayMs = 500;
  await board.start();
  await sleep(300);
  assert.equal(nudges.length, 0);

  // More events than one snapshot carries, with nudges spread among them.
  const log = join(board.current.snapshot!.project.root, ".orchestra/state/events.jsonl");
  const line = (type: string, text: string) =>
    JSON.stringify({ ts: Date.now() / 1000, type, from: "codex", to: "architect", text, task: null }) + "\n";
  writeFileSync(log, line("nudge", "n1 caf\u00e9") + line("status", "noise").repeat(150) + line("nudge", "n2"), { flag: "a" });
  await ws.run("nudge", "architect", "n3");
  await ws.run("nudge", "architect", "n4");
  await add("After the nudges");

  await waitFor(() => titles()?.length === 1 && nudges.length >= 4, "the nudges");
  await sleep(500);
  assert.deepEqual(nudges.map((event) => event.text), ["n1 caf\u00e9", "n2", "n3", "n4"]);
  assert.equal(nudges[2].to, "architect");

  // A line that is only half written waits for the rest.
  const whole = line("nudge", "n5");
  writeFileSync(log, whole.slice(0, 20), { flag: "a" });
  await sleep(500);
  assert.equal(nudges.length, 4);
  writeFileSync(log, whole.slice(20), { flag: "a" });
  await waitFor(() => nudges.length === 5, "the finished line");
});

test("nudges keep arriving after the board is reset", async (t) => {
  const { ws, board, nudges, add, acquire } = await setup(t);
  await acquire();
  for (let i = 0; i < 5; i++) await add(`Task ${i}`);
  await board.start();
  await ws.run("reset", "--yes");
  await ws.run("nudge", "architect", "after reset");
  await waitFor(() => nudges.length > 0, "the nudge");
  await waitFor(() => board.current.snapshot?.tasks.length === 0, "the empty board");
  assert.deepEqual(nudges.map((event) => event.text), ["after reset"]);
});

test("broken output keeps the last good snapshot and marks it stale", async (t) => {
  const { engine, board, changes, add, titles } = await setup(t);
  await add("Kept");
  await board.start();
  const good = board.current.snapshot;

  for (const stdout of ["not json", "[]", '{"schema":2}', '{"schema":1}', ""]) {
    engine.answer = { ok: true, stdout };
    const reads = engine.reads;
    const reported = changes.length;
    await add(`Change during ${stdout}`);
    await waitFor(() => engine.reads > reads && board.current.stale, "the bad read");
    assert.equal(board.current.snapshot, good);
    assert.ok(board.current.error);
    assert.ok(changes.length <= reported + 1);
  }
  engine.answer = { ok: false, code: 1, message: "boom" };
  const reported = changes.length;
  await sleep(600);
  assert.equal(changes.length, reported);

  // No file changes now: the poll alone tries again.
  engine.answer = null;
  await waitFor(() => !board.current.stale, "the recovery");
  assert.equal(board.current.error, null);
  assert.equal(titles()?.length, 6);
});

test("a failed first read can recover", async (t) => {
  const { engine, board } = await setup(t);
  engine.answer = { ok: false, code: -1, message: "no python" };
  await board.start();
  assert.deepEqual(board.current, { snapshot: null, stale: true, error: "no python" });
  engine.answer = null;
  await waitFor(() => board.current.snapshot !== null, "the first snapshot");
});

test("notices a team that died without changing any file", async (t) => {
  const { ws, board } = await setup(t);
  const team = spawn("sleep", ["60"], { stdio: "ignore" });
  ws.defer(() => void team.kill("SIGKILL"));
  await ws.run("team", "acquire", "--owner", "tmux", "--run", "old", "--pid", String(team.pid));
  const file = join(ws.home, "state/team.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), started: 1 }));
  await board.start();
  assert.equal(board.current.snapshot?.team.live, true);
  team.kill("SIGKILL");
  await waitFor(() => board.current.snapshot?.team.live === false, "the team to show as gone");
});

test("stop ends the reads, and start works again", async (t) => {
  const { engine, board, changes, add, titles } = await setup(t);
  engine.delayMs = 200;
  const starting = board.start();
  await board.stop();
  await starting;
  assert.equal(engine.active, 0);
  assert.equal(changes.length, 0);
  await add("While stopped");
  const reads = engine.reads;
  await sleep(500);
  assert.equal(engine.reads, reads);

  await board.start();
  assert.deepEqual(titles(), ["While stopped"]);

  // Also when the earlier stop was not waited for.
  await add("Again");
  await sleep(10);
  void board.stop();
  await board.start();
  assert.equal(titles()?.length, 2);
});

test("notices saved chats, which change no other file", async (t) => {
  const { ws, board } = await setup(t);
  await board.start();
  assert.deepEqual(board.current.snapshot!.architect.chats, []);
  await ws.run("architect-chat", "save", "--provider=claude", "--id=abc", "--title=Hello");
  await waitFor(() => board.current.snapshot!.architect.chats?.length === 1, "the saved chat");
  await ws.run("architect-chat", "forget", "abc");
  await waitFor(() => board.current.snapshot!.architect.chats?.length === 0, "the removed chat");
});
