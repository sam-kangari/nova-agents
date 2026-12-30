import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Board } from "../src/core/board.ts";
import type { Snapshot } from "../src/shared/types.ts";
import { conversationOf } from "../src/window/lib/conversation.ts";
import { pastGroups } from "../src/window/lib/past.ts";
import { boardProgress, taskProgress } from "../src/window/lib/progress.ts";
import {
  architectChatFakes,
  FIRST_RESULT,
  FOLLOW_UP,
  INITIAL_MESSAGE,
  progressWorker,
  SECOND_RESULT,
} from "../testing/continuation.ts";
import { alive, waitFor, workspace } from "../testing/workspace.ts";

test("progressWorker drives real worker progress, history, continuation prompt, and Conversation order", async (t) => {
  const ws = workspace(t);
  await ws.run("init");
  const pidFile = join(ws.root, "worker-cli-pids");
  const worker = progressWorker(join(ws.fakeBin, "codex"), ws.root, pidFile);

  const board = new Board(ws.engine, { debounceMs: 30, pollMs: 150 });
  ws.defer(() => board.stop());
  await board.start();

  const proc = spawn(join(ws.home, "bin/worker"), ["codex"], {
    cwd: ws.project,
    env: { ...ws.env, ORCH_WATCH_TICK: "1", ORCH_POLL: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  ws.defer(async () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      proc.kill("SIGTERM");
      await waitFor(() => proc.exitCode !== null || proc.signalCode !== null, "worker process exit", 5000).catch(() => {
        proc.kill("SIGKILL");
      });
    }
    for (const pid of ws.pids()) if (alive(pid)) process.kill(pid, "SIGKILL");
  });

  const added = await ws.engine.add({ title: "Progress and continue check", to: "codex", body: INITIAL_MESSAGE });
  assert.equal(added.ok, true, added.ok ? "" : added.message);
  const taskId = /T-\d+/.exec(added.stdout)![0];

  const currentTask = () => board.current.snapshot?.tasks.find((item) => item.id === taskId);

  await waitFor(() => worker.started(1) && currentTask()?.status === "running", "run 1 running on board");
  assert.deepEqual(taskProgress(currentTask()!), { determinate: false });
  assert.match(boardProgress(board.current.snapshot!.tasks)?.label ?? "", /1 running/);

  worker.progress(1);
  await waitFor(() => {
    const progress = currentTask() ? taskProgress(currentTask()!) : null;
    return progress?.determinate && progress.label === "Step 2 of 5: writing the checks";
  }, "reported step on running task");
  const reported = taskProgress(currentTask()!)!;
  assert.equal(reported.determinate, true);
  assert.equal(reported.done, 1);
  assert.equal(reported.total, 5);

  worker.finish(1);
  await waitFor(() => currentTask()?.status === "review", "run 1 submitted for review");
  assert.equal(readFileSync(join(ws.project, "first-pass.txt"), "utf8"), "pass 1\n");

  const approved = await ws.engine.approve(taskId, "review");
  assert.equal(approved.ok, true, approved.ok ? "" : approved.message);
  await waitFor(() => currentTask()?.status === "done", "task approved");

  const groups = pastGroups(
    board.current.snapshot!.tasks,
    { search: "original files", agent: "all", outcome: "done" },
    board.current.snapshot!.now,
  );
  const item = groups.flatMap((g) => g.items).find((entry) => entry.task.id === taskId);
  assert.ok(item, "approved task must appear in History");
  assert.equal(item.summary, FIRST_RESULT);

  const continued = await ws.engine.continueTask(taskId, "done", FOLLOW_UP);
  assert.equal(continued.ok, true, continued.ok ? "" : continued.message);

  await waitFor(() => worker.started(2), "run 2 started");
  const prompt2 = worker.prompt(2);
  assert.ok(prompt2.includes("# THIS TASK CONTINUES"));
  assert.ok(prompt2.includes(FIRST_RESULT));
  assert.ok(prompt2.includes(FOLLOW_UP));
  assert.ok(prompt2.includes(INITIAL_MESSAGE));
  assert.ok(prompt2.indexOf(FIRST_RESULT) < prompt2.indexOf(FOLLOW_UP));

  worker.progress(2);
  worker.finish(2);
  await waitFor(
    () => currentTask()?.status === "review" && (currentTask()?.runs.length ?? 0) === 2,
    "run 2 submitted for review",
  );
  assert.equal(readFileSync(join(ws.project, "first-pass.txt"), "utf8"), "pass 1\npass 2\n");

  const snapshot = board.current.snapshot!;
  const entries = conversationOf(currentTask()!, snapshot.events);
  const summary = entries.map((entry) => {
    if (entry.kind === "brief") return `brief:${entry.text}`;
    if (entry.kind === "run") return `run${entry.number}:${entry.result.includes(FIRST_RESULT) ? FIRST_RESULT : entry.result.includes(SECOND_RESULT) ? SECOND_RESULT : entry.result}`;
    if (entry.kind === "message") return `${entry.label}:${entry.text}`;
    if (entry.kind === "event") return `event:${entry.text}`;
    return entry.kind;
  });
  assert.deepEqual(summary, [
    `brief:${INITIAL_MESSAGE}`,
    `run1:${FIRST_RESULT}`,
    "event:You approved it",
    `Follow up:${FOLLOW_UP}`,
    `run2:${SECOND_RESULT}`,
  ]);
});

test("architectChatFakes save, resume by id, and simulate gone chats on real bin/architect", async (t) => {
  const ws = workspace(t);
  await ws.run("init");
  const pidFile = join(ws.root, "arch-cli-pids");
  const archLog = join(ws.root, "arch-input.log");
  const fakes = architectChatFakes(ws.fakeBin, ws.root, pidFile, archLog);

  const runArchitect = (args: string[], extraEnv: Record<string, string> = {}) => {
    try {
      const stdout = execFileSync(join(ws.home, "bin/architect"), args, {
        cwd: ws.project,
        env: { ...ws.env, ORCH_FRONTEND: "app", ...extraEnv },
        input: "",
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
      });
      return { code: 0, stdout, stderr: "" };
    } catch (error) {
      const err = error as { status?: number; stdout?: string; stderr?: string };
      return { code: err.status ?? 1, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
    }
  };

  const first = runArchitect(["run-1", "Plan the release"]);
  assert.equal(first.code, 0, first.stderr);
  assert.match(first.stdout, /ARCH_READY/);

  const snap = JSON.parse(await ws.run("snapshot", "--json")) as Snapshot;
  assert.equal(snap.architect.chats?.length, 1);
  const saved = snap.architect.chats![0]!;
  assert.equal(saved.provider, "claude");
  assert.equal(saved.title, "Plan the release");
  assert.equal(fakes.calls().at(-1)?.argv[fakes.calls().at(-1)!.argv.indexOf("--session-id") + 1], saved.id);

  const resumed = runArchitect(["run-2"], { ORCH_ARCHITECT_RESUME: saved.id });
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.match(resumed.stdout, new RegExp(`ARCH_RESUMED:${saved.id}`));
  const resumeCall = fakes.calls().at(-1)!;
  assert.equal(resumeCall.argv[resumeCall.argv.indexOf("--resume") + 1], saved.id);
  assert.equal(resumeCall.argv.includes("--session-id"), false);

  fakes.markGone(saved.id);
  const gone = runArchitect(["run-3"], { ORCH_ARCHITECT_RESUME: saved.id });
  assert.equal(gone.code, 1);
  assert.match(gone.stderr, new RegExp(`No conversation found with session ID: ${saved.id}`));
});
