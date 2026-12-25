import assert from "node:assert/strict";
import { test } from "node:test";
import { trimLastLine } from "../../src/window/components/hooks.ts";
import {
  clearSentGoal,
  createTaskLock,
  GOAL_RESTORE_MS,
  LOCK_TIMEOUT_MS,
  replaceAlert,
  restoreLostGoal,
  runTaskAction,
} from "../../src/window/components/task-lock.ts";

test("runTaskAction refuses when offline without calling the engine", async () => {
  const lock = createTaskLock(50);
  let called = 0;
  const outcome = await runTaskAction("T-0001", false, lock, async () => {
    called += 1;
    return { ok: true, stdout: "" };
  });
  assert.equal(outcome.kind, "offline");
  assert.equal(called, 0);
  assert.equal(lock.isLocked("T-0001"), false);
  lock.clear();
});

test("after a success, that task stays locked until a newer snapshot arrives", async () => {
  assert.equal(LOCK_TIMEOUT_MS, 2000);
  const lock = createTaskLock(500);
  let calls = 0;
  const first = await runTaskAction("T-0001", true, lock, async () => {
    calls += 1;
    return { ok: true, stdout: "" };
  });
  assert.equal(first.kind, "ok");
  assert.equal(lock.isLocked("T-0001"), true);
  assert.equal(lock.isLocked("T-0002"), false);

  const second = await runTaskAction("T-0001", true, lock, async () => {
    calls += 1;
    return { ok: true, stdout: "" };
  });
  assert.equal(second.kind, "locked");
  assert.equal(calls, 1);

  lock.onSnapshot();
  assert.equal(lock.isLocked("T-0001"), false);
  lock.clear();
});

test("after a success without a newer snapshot, the lock expires after its timeout", async () => {
  const lock = createTaskLock(30);
  const outcome = await runTaskAction("T-0001", true, lock, async () => ({ ok: true, stdout: "" }));
  assert.equal(outcome.kind, "ok");
  assert.equal(lock.isLocked("T-0001"), true);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(lock.isLocked("T-0001"), false);
  lock.clear();
});

test("a refused or failed action unlocks the task immediately", async () => {
  const lock = createTaskLock(500);
  const outcome = await runTaskAction("T-0001", true, lock, async () => ({
    ok: false,
    code: 1,
    message: "T-0001 is now done, so nothing was changed.",
  }));
  assert.equal(outcome.kind, "failed");
  assert.equal(lock.isLocked("T-0001"), false);
  lock.clear();
});

test("replacing a question cancels the old one, and a locked quit question cannot be replaced", () => {
  let cancelledA = 0;
  let cancelledB = 0;
  let cancelledQuit = 0;
  const a = { id: 1, onCancel: () => { cancelledA += 1; } };
  const b = { id: 2, onCancel: () => { cancelledB += 1; } };
  const quit = { id: 3, locked: true, onCancel: () => { cancelledQuit += 1; } };

  const step1 = replaceAlert(a, b);
  assert.equal(step1.active, b);
  step1.cancelled?.onCancel?.();
  assert.equal(cancelledA, 1);

  const step2 = replaceAlert(b, quit);
  assert.equal(step2.active, quit);
  step2.cancelled?.onCancel?.();
  assert.equal(cancelledB, 1);

  const step3 = replaceAlert(quit, a);
  assert.equal(step3.active, quit);
  step3.cancelled?.onCancel?.();
  assert.equal(cancelledQuit, 0);
  assert.equal(cancelledA, 2);

  const step4 = replaceAlert(quit, null);
  assert.equal(step4.active, quit);
  assert.equal(step4.cancelled, null);
});

test("goal clearing keeps newly typed text and restores a failed start within 15 seconds", () => {
  assert.equal(GOAL_RESTORE_MS, 15_000);
  assert.equal(clearSentGoal("add gift cards", "add gift cards"), "");
  assert.equal(clearSentGoal("  add gift cards  ", "add gift cards"), "");
  assert.equal(clearSentGoal("something new", "add gift cards"), "something new");

  const pending = { text: "add gift cards", at: 10_000 };
  assert.equal(restoreLostGoal("", pending, { status: "ended", code: 127 }, 15_000), "add gift cards");
  assert.equal(restoreLostGoal("", pending, { status: "failed", message: "missing" }, 25_000), "add gift cards");
  assert.equal(restoreLostGoal("", pending, { status: "ended", code: 127 }, 25_001), "");
  assert.equal(restoreLostGoal("", pending, { status: "ended", code: 0 }, 12_000), "");
  assert.equal(restoreLostGoal("new draft", pending, { status: "ended", code: 127 }, 12_000), "new draft");
});

test("trimLastLine strips terminal escapes and cuts at 240 characters", () => {
  assert.equal(trimLastLine("old\r\x1b[32mnew line\x1b[0m"), "new line");
  assert.equal(trimLastLine("x".repeat(400)).length, 240);
});
