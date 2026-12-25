// The things a user can do to a task or the team, with their questions and messages.
import { useRef } from "react";
import type { Effort, Result, Task } from "../shared/types.ts";
import { Who } from "./components/icons.tsx";
import { useOverlays } from "./components/overlays.tsx";
import { OFFLINE_MESSAGE, runTaskAction, useTaskLock } from "./components/task-lock.ts";
import { useCalls, useShell } from "./context.ts";
import { agentName, OFF_IN_APP_TASK } from "./lib/agents.ts";
import { dependentsIn, plainError } from "./lib/errors.ts";
import { capital, plural } from "./lib/format.ts";
import { applyPlace, byQueueOrder, queued } from "./lib/queue.ts";
import type { Place } from "./lib/queue.ts";

export function useActions() {
  const shell = useShell();
  const { toast, confirm } = useOverlays();
  const call = useCalls();
  const taskLock = useTaskLock();
  // Questions are answered later, when the board may have moved on.
  const fresh = useRef(shell);
  fresh.current = shell;

  /** Runs a change and says how it went. */
  async function change(key: string, run: () => Promise<Result>, done?: string): Promise<boolean> {
    if (!fresh.current.canWrite) {
      toast(OFFLINE_MESSAGE, { bad: true });
      return false;
    }
    const result = await call(key, run);
    if (!result) return false;
    if (!result.ok) toast(plainError(result), { bad: true });
    else if (done) toast(done);
    return result.ok;
  }

  /** Runs a change on one task and locks its buttons after success until a newer snapshot arrives. */
  async function changeTask(taskId: string, run: () => Promise<Result>, done?: string): Promise<boolean> {
    const outcome = await runTaskAction(taskId, fresh.current.canWrite, taskLock, run);
    if (outcome.kind === "offline") {
      toast(OFFLINE_MESSAGE, { bad: true });
      return false;
    }
    if (outcome.kind === "locked") return false;
    if (outcome.kind === "failed") {
      toast(plainError(outcome.result), { bad: true });
      return false;
    }
    if (done) toast(done);
    return true;
  }

  const { bridge } = shell;
  const act = bridge.actions;

  async function remove(task: Task, force = false): Promise<void> {
    const outcome = await runTaskAction(
      task.id,
      fresh.current.canWrite,
      taskLock,
      () => act.remove(task.id, force ? { force } : undefined),
    );
    if (outcome.kind === "offline") return toast(OFFLINE_MESSAGE, { bad: true });
    if (outcome.kind === "locked") return;
    if (outcome.kind === "failed") {
      const waiting = dependentsIn(outcome.result.message);
      if (!waiting || force) return toast(plainError(outcome.result), { bad: true });
      return confirm({
        title: `Remove ${task.id}?`,
        text: `${waiting.join(", ")} ${waiting.length === 1 ? "waits" : "wait"} for it. Removing it also drops that link, and Undo does not bring the link back.`,
        actions: [
          { label: "Keep task" },
          { label: "Remove task", cls: "danger solid", run: () => void remove(task, true) },
        ],
      });
    }
    if (fresh.current.open?.id === task.id) fresh.current.closeTask();
    toast(`Removed ${task.id}`, {
      action: { label: "Undo", run: () => void change(`restore ${task.id}`, () => act.restore(task.id), `Restored ${task.id}`) },
    });
  }

  return {
    remove,
    change,

    approve(task: Task) {
      const expected = task.status;
      return changeTask(task.id, () => act.approve(task.id, expected), `Approved ${task.id}`);
    },

    requeue(task: Task) {
      const expected = task.status;
      return changeTask(task.id, () => act.requeue(task.id, expected), `${task.id} is in the queue again`);
    },

    askStop(task: Task) {
      if (!fresh.current.canWrite) return toast(OFFLINE_MESSAGE, { bad: true });
      if (taskLock.isLocked(task.id)) return;
      const expected = task.status;
      const running = expected === "running";
      confirm({
        title: `${running ? "Stop" : "Cancel"} ${task.id}?`,
        text: running
          ? `${task.to} stops now. Files it already changed stay as they are. You can queue the task again later.`
          : "It will not run. You can queue it again later.",
        actions: [
          { label: running ? "Keep running" : "Keep task" },
          {
            label: running ? "Stop task" : "Cancel task",
            cls: "danger solid",
            run: () => void changeTask(task.id, () => act.cancel(task.id, expected),
              `${running ? "Stopped" : "Cancelled"} ${task.id}`),
          },
        ],
      });
    },

    setEffort: (task: Task, effort: Effort) =>
      task.effort === effort
        ? Promise.resolve(true)
        : changeTask(task.id, () => act.edit(task.id, { effort }), `${task.id} effort is ${capital(effort)}`),

    assign(task: Task, to: string) {
      if (task.to === to) return;
      if (fresh.current.offInApp(fresh.current.snapshot.agents.find((a) => a.id === to))) {
        return toast(OFF_IN_APP_TASK, { bad: true });
      }
      void changeTask(task.id, () => act.edit(task.id, { to }),
        `${task.id} now goes to ${to === "any" ? "any agent" : agentName(to)}`);
    },

    async move(id: string, place: Place | null) {
      if (!place) return;
      if (!fresh.current.canWrite) return toast(OFFLINE_MESSAGE, { bad: true });
      const tasks = fresh.current.snapshot.tasks;
      const anchor = tasks.find((t) => t.id === ("before" in place ? place.before : place.after));
      const moved = tasks.find((t) => t.id === id);
      if (!anchor || !moved) return;
      const ids = applyPlace(queued(tasks).map((t) => t.id), id, place);
      const priority = moved.priority === anchor.priority ? ""
        : `, with ${["", "high", "normal", "low"][anchor.priority]} priority`;
      // One move at a time: the next is worked out from the order this one leaves.
      if (!taskLock.begin(id)) return;
      const result = await call("move", () => act.move(id, place));
      if (!result) {
        taskLock.fail(id);
        return;
      }
      if (!result.ok) {
        taskLock.fail(id);
        toast(plainError(result), { bad: true });
        return;
      }
      taskLock.succeed(id);
      toast(`${id} is now number ${ids.indexOf(id) + 1} in the queue${priority}`);
    },

    startTeam() {
      void bridge.team.start().then((state) => {
        if (state.status === "failed") toast(`The team did not start: ${state.message}`, { bad: true });
      }, (error: Error) => toast(`The team did not start: ${error.message}`, { bad: true }));
    },

    askStopTeam() {
      const stop = () => void bridge.team.stop().catch((error: Error) => toast(`The team did not stop: ${error.message}`, { bad: true }));
      const running = fresh.current.snapshot.tasks.filter((t) => t.status === "running").sort(byQueueOrder);
      if (!running.length) return stop();
      confirm({
        title: "Stop the team?",
        text: `${plural(running.length, "task is", "tasks are")} running. ${running.length === 1 ? "It goes" : "They go"} back to Queued.`,
        list: (
          <ul className="alert-list">
            {running.map((t) => (
              <li className="row" key={t.id}>
                <Who id={t.to} agents={fresh.current.snapshot.agents} /><span className="clip grow">{t.title}</span>
              </li>
            ))}
          </ul>
        ),
        actions: [{ label: "Keep running" }, { label: "Stop team", cls: "danger solid", run: stop }],
      });
    },
  };
}
