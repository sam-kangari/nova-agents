import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { eventReader, RingBuffer, Team } from "../src/core/team.ts";
import type { TeamOptions } from "../src/core/team.ts";
import type { TeamEvent, TeamState } from "../src/shared/types.ts";
import { alive, processesUnder, script, waitFor, workspace } from "../testing/workspace.ts";

function setup(t: TestContext, options?: TeamOptions) {
  const ws = workspace(t);
  const team = new Team(ws.engine, options);
  const events: TeamEvent[] = [];
  const states: TeamState["status"][] = [];
  team.onEvent((event) => events.push(event));
  team.onState((state) => states.push(state.status));
  ws.defer(() => team.stop());
  const add = () => ws.run("add", "--to", "codex", "--title", "Work");
  const record = async () => JSON.parse(await ws.run("team", "--json"));
  const workers = () => events.flatMap((event) => (event.type === "worker_started" ? [event.pid] : []));
  /** Every process of this workspace has ended. */
  const nothingLeft = async (pids: number[]) => {
    await waitFor(() => pids.every((pid) => !alive(pid)), `processes ${pids} to end`);
    await waitFor(() => processesUnder(ws.root).length === 0, "the workspace to be quiet");
  };
  return { ws, team, events, states, add, record, workers, nothingLeft };
}

test("starts the team, shows worker output and stops cleanly", async (t) => {
  const { ws, team, events, states, add, record, workers, nothingLeft } = setup(t, { bufferLines: 5 });
  const id = await add();
  assert.deepEqual(team.state, { status: "off" });
  assert.deepEqual(await team.start(), { status: "running" });
  assert.equal((await team.start()).status, "running");
  const held = await record();
  assert.deepEqual([held.owner, held.live], ["app", true]);

  await waitFor(() => events.some((e) => e.type === "worker_output" && e.text.includes("submitted for review")), "the result");
  assert.equal((await ws.task(id)).status, "review");
  assert.ok(events.some((e) => e.type === "worker_output" && e.text === "line 8 caf\u00e9 \u6f22\u5b57"));
  await waitFor(() => team.output("codex").at(-1)?.includes("waiting for tasks"), "the worker to be idle");
  assert.equal(team.output("codex").length, 5);
  assert.deepEqual(team.output("gemini"), []);

  const pids = [...workers(), ...ws.pids()];
  assert.ok(pids.length >= 2);
  const stopped = team.stop();
  assert.equal(team.stop(), stopped);
  assert.deepEqual(await stopped, { status: "off" });
  assert.deepEqual(states, ["starting", "running", "stopping", "off"]);
  assert.equal(events.at(-1)?.type, "stopped");
  assert.equal((await record()).run, null);
  await nothingLeft(pids);
});

test("stop during a task ends the CLI and requeues the task", async (t) => {
  const { ws, team, add, record, workers, nothingLeft } = setup(t);
  ws.mode("sleep");
  const id = await add();
  await team.start();
  await waitFor(() => ws.pids().length === 2, "the CLI and its child");
  const pids = [...workers(), ...ws.pids()];
  assert.equal((await team.stop()).status, "off");
  await nothingLeft(pids);
  assert.equal((await ws.task(id)).status, "queued");
  assert.equal((await record()).run, null);
});

test("stop right after start leaves nothing", async (t) => {
  const { ws, team, record, nothingLeft } = setup(t);
  const starting = team.start();
  assert.equal((await team.stop()).status, "off");
  await starting;
  await nothingLeft(ws.pids());
  assert.equal((await record()).run, null);
});

test("another live team means busyElsewhere, and it is left alone", async (t) => {
  const { ws, team, record } = setup(t);
  await ws.run("team", "acquire", "--owner", "tmux", "--run", "other", "--pid", String(process.pid));
  assert.deepEqual(await team.start(), { status: "busyElsewhere", owner: "tmux", run: "other" });
  assert.equal((await team.stop()).status, "busyElsewhere");
  assert.equal((await record()).run, "other");

  await ws.run("team", "release", "--run", "other");
  assert.equal((await team.start()).status, "running");
});

test("a team taken over by someone else becomes busyElsewhere", async (t) => {
  const { ws, team } = setup(t);
  await team.start();
  await ws.run("team", "acquire", "--owner", "headless", "--run", "taker", "--pid", String(process.pid), "--force");
  await waitFor(() => team.state.status === "busyElsewhere", "the team to give way");
  assert.deepEqual(team.state, { status: "busyElsewhere", owner: "headless", run: "taker" });
  await waitFor(() => processesUnder(ws.root).length === 0, "the workspace to be quiet");
});

test("a crash of the app leaves no workers", async (t) => {
  const { ws, add, record, nothingLeft } = setup(t);
  ws.mode("sleep");
  const id = await add();
  const source = join(import.meta.dirname, "../src/core");
  const app = join(ws.root, "app.mjs");
  writeFileSync(
    app,
    `import { Engine } from ${JSON.stringify(join(source, "engine.ts"))};
     import { Team } from ${JSON.stringify(join(source, "team.ts"))};
     const team = new Team(new Engine({ home: ${JSON.stringify(ws.home)}, env: ${JSON.stringify(ws.env)} }));
     team.onEvent((event) => { if (event.type === "worker_started") console.log(event.pid); });
     await team.start();`,
  );
  const child = spawn(process.execPath, [app], { stdio: ["ignore", "pipe", "pipe"] });
  ws.defer(() => void child.kill("SIGKILL"));
  let printed = "";
  child.stdout.on("data", (chunk) => (printed += chunk));
  child.stderr.on("data", (chunk) => (printed += chunk));
  await waitFor(() => ws.pids().length === 2 && /^\d+$/m.test(printed), `the task to run: ${printed}`);
  const pids = [Number(/^\d+$/m.exec(printed)![0]), ...ws.pids()];
  assert.ok(pids.every(alive));

  child.kill("SIGKILL");
  await nothingLeft(pids);
  assert.equal((await ws.task(id)).status, "queued");
  assert.equal((await record()).run, null);
});

test("a team that fails says why", async (t) => {
  const { ws, team } = setup(t);
  script(join(ws.home, "bin/team"), "echo 'team: cannot do that' >&2; exit 1");
  assert.deepEqual(await team.start(), { status: "failed", message: "team: cannot do that" });
  script(join(ws.home, "bin/team"), "kill -KILL $$");
  assert.deepEqual(await team.start(), { status: "failed", message: "the team ended (SIGKILL)" });
  writeFileSync(join(ws.home, "bin/team"), "#!/no/such/program\n");
  assert.equal((await team.start()).status, "failed");
});

test("stop sends TERM when closing stdin is not enough, and never kills", async (t) => {
  const { ws, team } = setup(t, { stopTimeoutMs: 500 });
  const marker = join(ws.root, "term");
  const fake = (onTerm: string) =>
    script(
      join(ws.home, "bin/team"),
      `trap "${onTerm}" TERM
for arg; do case "$arg" in --run=*) run="\${arg#--run=}" ;; esac; done
echo "{\\"type\\":\\"started\\",\\"run\\":\\"$run\\",\\"ts\\":1}"
echo $$ >> '${join(ws.root, "cli-pids")}'
while :; do sleep 0.1; done`,
    );

  fake(`echo got > '${marker}'; exit 0`);
  await team.start();
  const started = Date.now();
  assert.equal((await team.stop()).status, "off");
  assert.ok(Date.now() - started >= 450);
  assert.ok((await import("node:fs")).existsSync(marker));

  fake(":");
  await team.start();
  const stopped = await team.stop();
  assert.equal(stopped.status, "failed");
  const pid = ws.pids().at(-1)!;
  assert.ok(alive(pid));
  process.kill(pid, "SIGKILL");
  await waitFor(() => team.state.status === "off", "the state to settle");
});

test("reads events split anywhere, also inside a character, and skips junk", () => {
  const events: TeamEvent[] = [];
  const read = eventReader((event) => events.push(event));
  const line = (text: string) => JSON.stringify({ ts: 1, type: "worker_output", run: "r", agent: "codex", text });
  const input = Buffer.from(
    [
      line("caf\u00e9 \u6f22\u5b57 \u{1F600}"),
      "not json",
      "",
      "null",
      "7",
      "[1]",
      '{"type":"unknown","run":"r"}',
      '{"type":"worker_output","run":"r","agent":"codex"}',
      '{"type":"worker_exited","run":"r","code":0}',
      '{"type":"worker_started","run":"r","agent":"codex","pid":5}',
      line("last"),
      line("no newline yet"),
    ].join("\n"),
  );
  for (const byte of input) read(Buffer.from([byte]));
  assert.deepEqual(
    events.map((e) => (e.type === "worker_output" ? e.text : e.type)),
    ["caf\u00e9 \u6f22\u5b57 \u{1F600}", "worker_started", "last"],
  );
  read(Buffer.from("\n"));
  assert.equal(events.length, 4);

  // An endless line is dropped without growing, and reading carries on.
  for (let i = 0; i < 6; i++) read(Buffer.alloc(1024 * 1024, "x"));
  read(Buffer.from(`tail\n${line("after")}\n`));
  assert.equal(events.length, 5);
});

test("keeps only the newest lines", () => {
  const buffer = new RingBuffer(2000);
  assert.deepEqual(buffer.lines(), []);
  for (let i = 0; i < 4500; i++) buffer.push(String(i));
  const lines = buffer.lines();
  assert.equal(lines.length, 2000);
  assert.deepEqual([lines[0], lines.at(-1)], ["2500", "4499"]);
});

test("a listener that throws does not stop the others", async (t) => {
  const { team, events } = setup(t);
  t.mock.method(console, "error", () => {});
  const seen: string[] = [];
  team.onEvent(() => {
    throw new Error("broken listener");
  });
  const off = team.onEvent((event) => seen.push(event.type));
  await team.start();
  await sleep(100);
  assert.ok(seen.includes("started") && events.length > 0);
  off();
});

test("never starts Claude workers, including custom and newly enabled ones", async (t) => {
  const { ws, team, events, workers, nothingLeft } = setup(t);
  await ws.run("agent", "enable", "sonnet");
  await ws.run("agent", "add", "c1", "--type", "custom", "--command", "claude -p");
  await ws.run("agent", "add", "c2", "--type", "custom", "--command", `${join(ws.fakeBin, "claude")} -p`, "--disabled");
  const anyTask = await ws.run("add", "--to", "any", "--title", "Any work");
  const sonnetTask = await ws.run("add", "--to", "sonnet", "--title", "Sonnet work");

  assert.deepEqual(await team.start(), { status: "running" });
  await waitFor(
    () => events.some((e) => e.type === "worker_output" && e.text.includes("submitted for review")),
    "the any task to be submitted by codex",
  );

  // Enable a custom claude agent and gemini while running.
  await ws.run("agent", "enable", "c2");
  await ws.run("agent", "enable", "gemini");
  await waitFor(
    () => events.some((e) => e.type === "worker_started" && e.agent === "gemini"),
    "gemini worker to start",
  );
  await sleep(1200);

  const pids = [...workers(), ...ws.pids()];
  assert.deepEqual(await team.stop(), { status: "off" });
  await nothingLeft(pids);

  const startedAgents = new Set(events.flatMap((e) => (e.type === "worker_started" ? [e.agent] : [])));
  assert.deepEqual(startedAgents, new Set(["codex", "gemini"]));
  assert.equal((await ws.task(anyTask)).to, "codex");
  assert.equal((await ws.task(anyTask)).status, "review");
  assert.equal((await ws.task(sonnetTask)).status, "queued");
});
