import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Engine } from "../src/core/engine.ts";
import { Projects } from "../src/core/projects.ts";
import { CODE_BAD_INPUT, CODE_NOT_RUN } from "../src/shared/types.ts";
import type { Result, Snapshot } from "../src/shared/types.ts";
import { chatList } from "../src/window/lib/chats.ts";
import { conversationOf } from "../src/window/lib/conversation.ts";
import { FOLLOW_UP, INITIAL_MESSAGE, installLegacyEngine } from "../testing/continuation.ts";
import { alive, script, temporary, waitFor, workspace } from "../testing/workspace.ts";

const ok = (result: Result) => {
  assert.ok(result.ok, result.ok ? "" : result.message);
  return result.stdout.trim();
};

const refused = (result: Result, code = CODE_BAD_INPUT) => {
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.code === code && result.message, JSON.stringify(result));
};

test("titles and notes that look like options stay text", async (t) => {
  const ws = workspace(t);
  for (const title of ["--help", "-x", "--to=gemini", "--", "- a list item", "a 'quoted' $(id) title"]) {
    const id = ok(await ws.engine.add({ title, to: "codex", accept: "--force", cwd: "-dir" }));
    const task = await ws.task(id);
    assert.equal(task.title, title);
    assert.equal(task.to, "codex");
    assert.equal(task.accept, "--force");
    assert.equal(task.cwd, "-dir");
  }
  ok(await ws.engine.edit("T-0001", { title: "--body=-", accept: "" }));
  assert.equal((await ws.task("T-0001")).title, "--body=-");
  assert.equal((await ws.task("T-0001")).accept, "");

  ok(await ws.engine.sendBack("T-0001", "queued", "--effort=high"));
  ok(await ws.engine.approve("T-0002", "queued", "-n"));
  ok(await ws.engine.cancel("T-0003", "queued", "--yes"));
  assert.equal((await ws.task("T-0001")).notes.at(-1)?.text, "CHANGES REQUESTED: --effort=high");
  assert.equal((await ws.task("T-0001")).effort, "medium");
  assert.equal((await ws.task("T-0002")).notes.at(-1)?.text, "APPROVED: -n");
  assert.equal((await ws.task("T-0003")).result, "--yes");
});

test("the body goes through stdin", async (t) => {
  const ws = workspace(t);
  const seen = join(ws.root, "args");
  const body = `--title=other\n-\n$(touch nothing) \`x\` "y"\ncaf\u00e9 \u6f22\u5b57\n${"long ".repeat(60000)}`;
  const id = ok(await ws.engine.add({ title: "With body", to: "codex", body }));
  assert.equal((await ws.task(id)).body, body);
  ok(await ws.engine.edit(id, { body: "-" }));
  assert.equal((await ws.task(id)).body, "-");
  ok(await ws.engine.edit(id, { body: "" }));
  assert.equal((await ws.task(id)).body, "");

  script(join(ws.home, "bin/orch"), `printf '%s\\n' "$@" > '${seen}'; cat > '${seen}.stdin'`);
  ok(await ws.engine.add({ title: "T", to: "codex", body }));
  assert.ok(!readFileSync(seen, "utf8").includes("long long"));
  assert.equal(readFileSync(`${seen}.stdin`, "utf8"), body);
});

test("sendBack needs a note and bad values never reach the engine", async (t) => {
  const ws = workspace(t);
  const id = ok(await ws.engine.add({ title: "One", to: "codex" }));
  const before = await ws.task(id);
  const log = join(ws.home, "state/events.jsonl");
  const events = readFileSync(log, "utf8");

  for (const result of [
    await ws.engine.sendBack(id, "queued", ""),
    await ws.engine.sendBack(id, "queued", "  \n "),
    await ws.engine.sendBack(id, "queued", undefined as unknown as string),
    await ws.engine.approve("--note=x", "queued"),
    await ws.engine.approve("T-1; rm -rf /", "queued"),
    await ws.engine.approve(id, "--force" as unknown as "queued"),
    await ws.engine.cancel(id, undefined as unknown as "queued"),
    await ws.engine.remove("--force"),
    await ws.engine.add({ title: " ", to: "codex" }),
    await ws.engine.add({ title: "x", to: "--from=architect" }),
    await ws.engine.add({ title: "x", to: "codex", files: ["a,b"] }),
    await ws.engine.add({ title: "x", to: "codex", deps: ["--x"] }),
    await ws.engine.add({ title: "nul\0", to: "codex" }),
    await ws.engine.setModel("codex", "high", { model: "--reset" }),
    await ws.engine.setModel("--json", "high", { reset: true }),
    await ws.engine.setConfig("worker.poll", "--reset" as unknown as number),
    await ws.engine.setArchitect({ provider: "--reset" as unknown as "codex" }),
    await ws.engine.move("--before=T-0001", { before: id }),
    await ws.engine.move(id, { before: "--after=T-0002" }),
    await ws.engine.move(id, {} as unknown as { before: string }),
    await ws.engine.move(id, { before: id, after: id } as unknown as { before: string }),
    await ws.engine.addAgent({ id: "--type=codex", type: "ollama", model: "qwen" }),
    await ws.engine.addAgent({ id: "local", type: "claude" as unknown as "ollama", model: "qwen" }),
    await ws.engine.addAgent({ id: "local", type: "ollama", model: "" }),
    await ws.engine.addAgent({ id: "local", type: "ollama", model: "--reset" }),
    await ws.engine.removeAgent("--force"),
  ]) {
    refused(result);
  }
  assert.deepEqual(await ws.task(id), before);
  assert.equal(readFileSync(log, "utf8"), events);
});

test("a change for a status that is gone is refused", async (t) => {
  const ws = workspace(t);
  const id = ok(await ws.engine.add({ title: "One", to: "codex" }));
  ok(await ws.engine.approve(id, "queued"));
  const before = await ws.task(id);

  for (const result of [
    await ws.engine.approve(id, "review"),
    await ws.engine.sendBack(id, "review", "again"),
    await ws.engine.requeue(id, "failed"),
    await ws.engine.cancel(id, "running"),
  ]) {
    refused(result, 1);
    assert.match(result.ok ? "" : result.message, /is now done, so nothing was changed/);
  }
  assert.deepEqual(await ws.task(id), before);
});

test("every action changes the board", async (t) => {
  const ws = workspace(t);
  const first = ok(await ws.engine.add({ title: "First", to: "codex", priority: 1, effort: "low" }));
  const second = ok(await ws.engine.add({ title: "Second", to: "any", deps: [first], files: ["src/a", "src/b c"] }));
  assert.deepEqual((await ws.task(second)).files, ["src/a", "src/b c"]);

  ok(await ws.engine.requeue(first, "queued", { to: "gemini", effort: "high", model: "some-model" }));
  let task = await ws.task(first);
  assert.deepEqual([task.to, task.effort, task.model_override], ["gemini", "high", "some-model"]);
  ok(await ws.engine.requeue(first, "queued", { model: "" }));
  assert.equal((await ws.task(first)).model_override, null);
  ok(await ws.engine.approve(first, "queued"));
  assert.equal((await ws.task(first)).status, "done");

  ok(await ws.engine.remove(second));
  refused(await ws.engine.approve(second, "queued"), 1);
  ok(await ws.engine.restore(second));
  ok(await ws.engine.cancel(second, "queued"));
  assert.equal((await ws.task(second)).status, "cancelled");

  ok(await ws.engine.setModel("codex", "high", { model: "model-a", effort: "xhigh" }));
  ok(await ws.engine.setModel("codex", "low", { model: "model-b" }));
  ok(await ws.engine.setModel("codex", "low", { reset: true }));
  ok(await ws.engine.setAgentEnabled("sonnet", true));
  ok(await ws.engine.setConfig("dashboard.motion", false));
  ok(await ws.engine.setConfig("worker.timeout_min", 10));
  ok(await ws.engine.setConfig("worker.poll", null));
  ok(await ws.engine.setArchitect({ provider: "codex", model: "model-c", effort: "high" }));

  const board = JSON.parse(await ws.run("snapshot", "--json")) as Snapshot;
  const codex = board.agents.find((agent) => agent.id === "codex")!;
  assert.deepEqual(codex.models.high, { model: "model-a", effort: "xhigh", source: "settings" });
  assert.equal(codex.models.low.source, "config");
  assert.equal(board.agents.find((agent) => agent.id === "sonnet")?.enabled, true);
  assert.equal(board.config["dashboard.motion"].value, false);
  assert.equal(board.config["worker.timeout_min"].value, 10);
  assert.equal(board.config["worker.poll"].source, "config");
  assert.deepEqual([board.architect.provider, board.architect.model], ["codex", "model-c"]);
  assert.ok(board.events.every((event) => event.from === "user"));

  ok(await ws.engine.setArchitect({ reset: true }));
  assert.equal(JSON.parse(await ws.run("architect", "--json")).model, null);
});

test("move, addAgent, and removeAgent update the board", async (t) => {
  const ws = workspace(t);
  const first = ok(await ws.engine.add({ title: "First", to: "codex", priority: 1 }));
  const second = ok(await ws.engine.add({ title: "Second", to: "gemini", priority: 3 }));
  const third = ok(await ws.engine.add({ title: "Third", to: "codex", priority: 2 }));

  ok(await ws.engine.move(second, { before: first }));
  assert.equal((await ws.task(second)).priority, 1);
  ok(await ws.engine.move(third, { after: second }));
  assert.equal((await ws.task(third)).priority, 1);

  const movedBoard = JSON.parse(await ws.run("snapshot", "--json")) as { tasks: Array<{ id: string; order?: number }> };
  const byId = Object.fromEntries(movedBoard.tasks.map((item) => [item.id, item]));
  assert.equal(typeof byId[second].order, "number");
  assert.equal(typeof byId[third].order, "number");
  assert.equal("order" in byId[first], false);
  assert.ok(byId[second].order! < byId[third].order! && byId[third].order! < (await ws.task(first)).created);
  refused(await ws.engine.move(first, { before: first }), 1);

  ok(await ws.engine.addAgent({ id: "local", type: "ollama", model: "qwen2.5-coder:14b" }));
  ok(await ws.engine.addAgent({ id: "studio", type: "lmstudio", model: "llama-3" }));
  let board = JSON.parse(await ws.run("snapshot", "--json")) as Snapshot;
  const local = board.agents.find((agent) => agent.id === "local");
  assert.equal(local?.type, "ollama");
  assert.equal(local?.models.medium.model, "qwen2.5-coder:14b");
  assert.equal(board.agents.find((agent) => agent.id === "studio")?.type, "lmstudio");

  ok(await ws.engine.removeAgent("local"));
  refused(await ws.engine.removeAgent("codex"), 1);
  board = JSON.parse(await ws.run("snapshot", "--json")) as Snapshot;
  assert.equal(board.agents.find((agent) => agent.id === "local"), undefined);
});

test("inherited engine variables are removed", async (t) => {
  const ws = workspace(t);
  const engine = new Engine({
    home: ws.home,
    env: { ...ws.env, LANG: "", ORCH_HOME: "/elsewhere", ORCH_AGENT: "codex", ORCH_PROJECT_ROOT: "/elsewhere" },
    path: "/usr/bin:/bin",
  });
  script(join(ws.home, "bin/orch"), "env");
  const env = ok(await engine.run([])).split("\n");
  assert.deepEqual(env.filter((line) => line.startsWith("ORCH_")).sort(), ["ORCH_AGENT=user", `ORCH_HOME=${ws.home}`]);
  assert.ok(env.includes("PATH=/usr/bin:/bin"));
  assert.ok(env.includes("LANG=en_US.UTF-8"));
});

test("a hanging call ends on time, together with what it started", async (t) => {
  const ws = workspace(t);
  const pidFile = join(ws.root, "child");
  script(join(ws.home, "bin/orch"), `sleep 30 & echo $! > '${pidFile}'; wait`);
  const started = Date.now();
  refused(await ws.engine.run(["list"], { timeoutMs: 1500 }), CODE_NOT_RUN);
  assert.ok(Date.now() - started < 8000);
  const child = Number(readFileSync(pidFile, "utf8"));
  await waitFor(() => !alive(child), "the left-over child to end");
});

test("a left-over child holding stdout does not delay a finished call", async (t) => {
  const ws = workspace(t);
  const pidFile = join(ws.root, "child");
  script(join(ws.home, "bin/orch"), `sleep 30 & echo $! > '${pidFile}'; echo done`);
  const started = Date.now();
  assert.equal(ok(await ws.engine.run([], { timeoutMs: 20000 })), "done");
  assert.ok(Date.now() - started < 8000);
  const child = Number(readFileSync(pidFile, "utf8"));
  await waitFor(() => !alive(child), "the left-over child to end");
});

test("errors are reported, not thrown", async (t) => {
  const { root } = temporary(t);
  refused(await new Engine({ home: join(root, "missing") }).run(["list"]), CODE_NOT_RUN);
  assert.equal(existsSync(join(root, "missing")), false);
});

test("continueTask runs orch continue, and reject on an engine that does not know it", async (t) => {
  const ws = workspace(t);
  const seen = join(ws.root, "calls");
  const orch = join(ws.home, "bin/orch");
  script(orch, `echo "$*" >> '${seen}'`);
  ok(await ws.engine.continueTask("T-0001", "done", "--to=x", { to: "gemini", effort: "high", model: "" }));
  assert.equal(readFileSync(seen, "utf8"),
    "continue T-0001 --if-status=done --note=--to=x --to=gemini --effort=high --model=\n");

  script(orch, `echo "$*" >> '${seen}'
[ "$1" != continue ] && exit 0
echo "usage: orch [-h] ...
orch: error: argument cmd: invalid choice: 'continue' (choose from 'add', 'reject')" >&2
exit 2`);
  writeFileSync(seen, "");
  ok(await ws.engine.continueTask("T-0001", "failed", "again", { effort: "low" }));
  assert.equal(readFileSync(seen, "utf8"), [
    "continue T-0001 --if-status=failed --note=again --effort=low",
    "reject T-0001 --if-status=failed --note=again --effort=low",
    "",
  ].join("\n"));

  // Any other refusal is the answer.
  script(orch, `echo "$*" >> '${seen}'; echo "orch: T-0001 is now queued, so nothing was changed." >&2; exit 1`);
  writeFileSync(seen, "");
  refused(await ws.engine.continueTask("T-0001", "review", "again"), 1);
  assert.equal(readFileSync(seen, "utf8").split("\n").length, 2);

  writeFileSync(seen, "");
  for (const result of [
    await ws.engine.continueTask("T-0001", "review", "  \n"),
    await ws.engine.continueTask("T-0001", "queued", "again"),
    await ws.engine.continueTask("T-0001", "running", "again"),
    await ws.engine.continueTask("--force", "done", "again"),
    await ws.engine.continueTask("T-0001", "done", "again", { to: "--from=architect" }),
  ]) {
    refused(result);
  }
  assert.equal(readFileSync(seen, "utf8"), "");
});

test("chats are titled and forgotten, and a bad id never reaches the engine", async (t) => {
  const ws = workspace(t);
  const list = async () => JSON.parse(await ws.run("architect-chat", "list", "--json")) as { id: string; title: string }[];
  assert.equal((await ws.engine.titleChat("claude", "abc", "--force it")).ok, true);
  assert.equal((await ws.engine.titleChat("claude", "abc", "another")).ok, true);
  assert.deepEqual((await list()).map((c) => [c.id, c.title]), [["abc", "--force it"]]);

  for (const id of ["--last", "../x", ""]) {
    const refused = await ws.engine.forgetChat(id);
    assert.equal(!refused.ok && refused.code, 2, id);
    assert.equal((await ws.engine.titleChat("claude", id, "x")).ok, false, id);
  }
  assert.equal((await list()).length, 1);
  assert.equal((await ws.engine.forgetChat("abc")).ok, true);
  assert.deepEqual(await list(), []);
});

test("continueTask works against the real engine and deduplicates in Conversation", async (t) => {
  const ws = workspace(t);
  const id = ok(await ws.engine.add({ title: "Current continue", to: "codex", body: INITIAL_MESSAGE }));
  ok(await ws.engine.approve(id, "queued"));

  ok(await ws.engine.continueTask(id, "done", FOLLOW_UP, { effort: "high", to: "gemini" }));
  const task = await ws.task(id);
  assert.equal(task.status, "queued");
  assert.equal(task.effort, "high");
  assert.equal(task.to, "gemini");
  assert.equal(task.finished, null);
  assert.equal(task.notes.at(-1)?.text, `FOLLOW UP: ${FOLLOW_UP}`);

  const board = JSON.parse(await ws.run("snapshot", "--json")) as Snapshot;
  const entries = conversationOf(task, board.events);
  const followUps = entries.filter((e) => e.kind === "message").filter((e) => e.label === "Follow up");
  assert.deepEqual(followUps.map((e) => e.text), [FOLLOW_UP]);

  // A stale status guard still refuses without changing anything.
  const stale = await ws.engine.continueTask(id, "done", "too late");
  refused(stale, 1);
  assert.match(stale.ok ? "" : stale.message, /is now queued, so nothing was changed/);
});

test("continueTask falls back to reject on a real older engine without continue", async (t) => {
  const ws = workspace(t);
  installLegacyEngine(ws.home);

  // An older engine with team, snapshot and --if-status is still accepted by the app.
  assert.equal(new Projects(join(ws.root, "userdata")).inspect(ws.project), "ready");

  const id = ok(await ws.engine.add({ title: "Legacy continue", to: "codex", body: INITIAL_MESSAGE }));
  ok(await ws.engine.approve(id, "queued"));

  ok(await ws.engine.continueTask(id, "done", FOLLOW_UP, { effort: "high", to: "gemini" }));
  const task = await ws.task(id);
  assert.equal(task.status, "queued");
  assert.equal(task.effort, "high");
  assert.equal(task.to, "gemini");
  assert.equal(task.finished, null);
  assert.equal(task.notes.at(-1)?.text, `CHANGES REQUESTED: ${FOLLOW_UP}`);

  const board = JSON.parse(await ws.run("snapshot", "--json")) as Snapshot;
  assert.equal("chats" in board.architect, false);
  assert.equal(chatList(board.architect), null);

  const entries = conversationOf(task, board.events);
  const messages = entries.filter((e) => e.kind === "message");
  assert.deepEqual(messages.map((e) => [e.label, e.text]), [["Sent back", FOLLOW_UP]]);

  // A stale status on the older engine fails cleanly instead of corrupting the task.
  const stale = await ws.engine.continueTask(id, "done", "too late");
  refused(stale, 1);
  assert.match(stale.ok ? "" : stale.message, /is now queued, so nothing was changed/);
});
