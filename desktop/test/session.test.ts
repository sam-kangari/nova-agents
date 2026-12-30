import assert from "node:assert/strict";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Session, type SessionTools } from "../src/main/session.ts";
import type { ArchitectNudge, OpenProject } from "../src/shared/types.ts";
import { fakePty } from "../testing/fake-pty.ts";
import { waitFor, workspace } from "../testing/workspace.ts";

function open(t: Parameters<typeof workspace>[0], tools: SessionTools = {}) {
  const ws = workspace(t);
  process.env.HOME = ws.env.HOME;
  const pty = fakePty();
  const opened: Array<OpenProject | null> = [];
  const nudges: ArchitectNudge[][] = [];
  /** The environment of every CLI that was started. */
  const envs: Array<Record<string, string>> = [];
  const spawnPty = ((file, args, options) => {
    envs.push((options as { env: Record<string, string> }).env);
    return pty.spawn(file, args, options);
  }) as typeof pty.spawn;
  const session = new Session(
    join(ws.root, "userdata"),
    {
      isWindowLive: () => true,
      onBoardChange: () => {},
      onTeamState: () => {},
      onTeamEvent: () => {},
      onArchitectData: () => {},
      onArchitectState: () => {},
      onNudges: (list) => nudges.push(list),
      onProjectOpen: (project) => opened.push(project),
    },
    { discover: async () => ({ path: ws.env.PATH!, fromShell: true, clis: {} }), spawnPty, ...tools },
  );
  session.allowFolder(ws.project);
  ws.defer(() => session.stopAll());
  return { ws, session, pty, opened, nudges, envs };
}

test("matchLocal rechecks Ollama and shares installed tags with localModels", async (t) => {
  let ollama: string | null = null;
  let code = 1;
  let stdout = "NAME   ID   SIZE   MODIFIED\r\n";
  const { session } = open(t, {
    discover: async () => ({ path: "/bin", fromShell: true, clis: { ollama } }),
    readMachine: async () => ({ chip: "CPU", arch: "x64", memoryGb: 16, gpu: null, freeDiskGb: 0 }),
    run: async (file, args, options) => {
      assert.equal(file, "/bin/ollama");
      assert.deepEqual(args, ["list"]);
      assert.equal(options.timeoutMs, 3000);
      return { code, stdout, stderr: "", problem: null };
    },
  });
  assert.equal((await session.matchLocal()).ollama, "missing");
  assert.deepEqual(await session.localModels(), []);
  ollama = "/bin/ollama";
  assert.equal((await session.matchLocal()).ollama, "off");
  assert.deepEqual(await session.localModels(), []);
  code = 0;
  assert.equal((await session.matchLocal()).ollama, "ready");
  assert.deepEqual(await session.localModels(), []);
  stdout += "qwen3.5:4b   abcd  4 GB   yesterday\r\n\nother:latest  efgh  5 GB  today\n";
  const match = await session.matchLocal();
  assert.equal(match.best, "qwen3.5:4b");
  assert.equal(match.models[0].installed, true);
  assert.deepEqual(await session.localModels(), ["qwen3.5:4b", "other:latest"]);
});

test("one project is opened or closed at a time", async (t) => {
  const { ws, session, opened } = open(t);
  const results = await Promise.all([session.openProject(ws.project), session.openProject(ws.project)]);
  assert.deepEqual(results.map((r) => r.ok), [true, false]);
  assert.equal(opened.length, 1);

  const closing = session.closeProject();
  assert.equal((await session.openProject(ws.project)).ok, false);
  assert.equal((await closing).ok, true);
  assert.equal((await session.openProject(ws.project)).ok, true);
});

test("nothing opens once the app is stopping", async (t) => {
  const { ws, session, opened } = open(t);
  const opening = session.openProject(ws.project);
  await session.stopAll();
  assert.equal((await opening).ok, false);
  assert.equal(session.currentProject(), null);
  assert.deepEqual(opened, []);
});

test("nudges wait for the person, and only while this app runs the team", async (t) => {
  const { ws, session, pty, nudges } = open(t);
  assert.equal((await session.openProject(ws.project)).ok, true);
  const log = join(ws.home, "state/events.jsonl");
  mkdirSync(join(ws.home, "state"), { recursive: true });
  const write = (line: string) => appendFileSync(log, `${line}\n`);

  write(JSON.stringify({ type: "nudge", from: "codex", to: "architect", text: "before the team runs" }));
  await ws.run("add", "--title=Wake the board", "--to=gemini");
  await waitFor(() => session.boardCurrent().snapshot?.tasks.length === 1, "the board to read the file");
  assert.equal((await session.teamStart()).status, "running");
  assert.equal(session.architectStart({ cols: 80, rows: 24 }).status, "running");

  for (const line of ["null", '{"type":"nudge"}', '{"type":"nudge","to":"architect","text":5}', "{"]) write(line);
  await ws.run("nudge", "architect", "!touch nothing");
  await waitFor(() => session.nudges().length > 0, "the nudge");
  assert.deepEqual(session.nudges().map((n) => [n.from, n.text]), [["user", "!touch nothing"]]);
  assert.deepEqual(pty.written, [], "nothing is typed on its own");

  assert.equal((await session.answerNudge(session.nudges()[0]!.id, true)).ok, true);
  assert.deepEqual(pty.written, ["\x1b[200~[message from user] !touch nothing\x1b[201~", "\r"]);
  assert.deepEqual(session.nudges(), []);

  await ws.run("nudge", "architect", "left over");
  await waitFor(() => session.nudges().length === 1, "the second nudge");
  await session.teamStop();
  assert.equal((await session.closeProject()).ok, true);
  assert.deepEqual(session.nudges(), []);
  assert.deepEqual(nudges.at(-1), []);
});

const SIZE = { cols: 80, rows: 24 };
const chatsOf = (session: Session) => session.boardCurrent().snapshot?.architect.chats ?? [];

test("only a chat from the current list is reopened", async (t) => {
  const { ws, session, envs } = open(t);
  await ws.run("architect-chat", "save", "--provider=codex", "--id=chat-1", "--title=Old work");
  assert.equal((await session.openProject(ws.project)).ok, true);

  assert.deepEqual(session.architectStart(SIZE, undefined, "chat-2"),
    { status: "failed", message: "That chat is no longer in the list.", reopenFailed: true });
  assert.equal(envs.length, 0, "no new chat takes its place");

  assert.deepEqual(session.architectStart(SIZE, undefined, "chat-1"),
    { status: "running", provider: "codex", chat: "chat-1" });
  assert.equal(envs[0]!.ORCH_ARCHITECT_RESUME, "chat-1");

  assert.equal((await session.runAction((engine) => engine.forgetChat("chat-1"))).ok, true);
  await waitFor(() => chatsOf(session).length === 0, "the removed chat to leave the board");
});

test("a new chat gets the first goal sent to it as its title", async (t) => {
  const { ws, session } = open(t);
  await ws.run("architect-chat", "save", "--provider=claude", "--id=untitled-old");
  assert.equal((await session.openProject(ws.project)).ok, true);

  assert.equal(session.architectStart(SIZE).status, "running");
  assert.equal((await session.architectSendGoal("add gift\ncards to checkout")).ok, true);
  assert.equal((await session.architectSendGoal("and coupons")).ok, true);
  // The architect's first board call saves the chat, some time later.
  await ws.run("architect-chat", "save", "--provider=claude", "--id=brand-new");
  const title = (id: string) => chatsOf(session).find((c) => c.id === id)?.title;
  await waitFor(() => title("brand-new") === "add gift cards to checkout", "the title");
  assert.equal(title("untitled-old"), "");

  // A reopened chat is never titled from here.
  assert.equal(session.architectStart(SIZE, undefined, "untitled-old").status, "running");
  assert.equal((await session.architectSendGoal("something else")).ok, true);
  await ws.run("architect-chat", "save", "--provider=claude", "--id=not-ours");
  await waitFor(() => title("not-ours") === "", "the other chat");
  await session.closeProject();
  const saved = JSON.parse(await ws.run("architect-chat", "list", "--json")) as { id: string; title: string }[];
  assert.deepEqual(saved.filter((c) => c.title).map((c) => c.id), ["brand-new"]);
});

test("continuing on a phone types the command and never titles the chat", async (t) => {
  const { ws, session, pty } = open(t);
  assert.equal((await session.architectOpenPhone()).ok, false, "no project is open");
  assert.equal((await session.openProject(ws.project)).ok, true);
  assert.equal((await session.architectOpenPhone()).ok, false, "nothing is running");
  assert.deepEqual(pty.written, []);

  assert.equal(session.architectStart(SIZE).status, "running");
  assert.equal((await session.architectOpenPhone()).ok, true);
  assert.deepEqual(pty.written, ["\x1b[200~/remote-control\x1b[201~", "\r"]);
  assert.equal((await session.architectSendGoal("add gift cards")).ok, true);
  await ws.run("architect-chat", "save", "--provider=claude", "--id=brand-new");
  await waitFor(() => chatsOf(session).find((c) => c.id === "brand-new")?.title === "add gift cards", "the title");
});
