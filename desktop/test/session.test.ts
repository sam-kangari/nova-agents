import assert from "node:assert/strict";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Session } from "../src/main/session.ts";
import type { ArchitectNudge, OpenProject } from "../src/shared/types.ts";
import { fakePty } from "../testing/fake-pty.ts";
import { waitFor, workspace } from "../testing/workspace.ts";

function open(t: Parameters<typeof workspace>[0]) {
  const ws = workspace(t);
  process.env.HOME = ws.env.HOME;
  const pty = fakePty();
  const opened: Array<OpenProject | null> = [];
  const nudges: ArchitectNudge[][] = [];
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
    { discover: async () => ({ path: ws.env.PATH!, fromShell: true, clis: {} }), spawnPty: pty.spawn },
  );
  session.allowFolder(ws.project);
  ws.defer(() => session.stopAll());
  return { ws, session, pty, opened, nudges };
}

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
