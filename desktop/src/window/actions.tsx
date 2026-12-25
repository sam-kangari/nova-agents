// The things a user can do to a task or the team, with their questions and messages.
import { useRef } from "react";
import type { Effort, Result, Task } from "../shared/types.ts";
import { Who } from "./components/icons.tsx";
import { useOverlays } from "./components/overlays.tsx";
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
  // Questions are answered later, when the board may have moved on.
  const fresh = useRef(shell);
  fresh.current = shell;

  /** Runs a change and says how it went. */
  async function change(key: string, run: () => Promise<Result>, done?: string): Promise<boolean> {
    const result = await call(key, run);
    if (!result) return false;
    if (!result.ok) toast(plainError(result), { bad: true });
    else if (done) toast(done);
    return result.ok;
  }

  const { bridge } = shell;
  const act = bridge.actions;

  async function remove(task: Task, force = false): Promise<void> {
    const result = await call(`remove ${task.id}`, () => act.remove(task.id, force ? { force } : undefined));
    if (!result) return;
    if (!result.ok) {
      const waiting = dependentsIn(result.message);
      if (!waiting || force) return toast(plainError(result), { bad: true });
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

    approve: (task: Task) => change(`approve ${task.id}`, () => act.approve(task.id), `Approved ${task.id}`),

    requeue: (task: Task) =>
      change(`requeue ${task.id}`, () => act.requeue(task.id), `${task.id} is in the queue again`),

    askStop(task: Task) {
      const running = task.status === "running";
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
            run: () => void change(`cancel ${task.id}`, () => act.cancel(task.id),
              `${running ? "Stopped" : "Cancelled"} ${task.id}`),
          },
        ],
      });
    },

    setEffort: (task: Task, effort: Effort) =>
      task.effort === effort
        ? Promise.resolve(true)
        : change(`effort ${task.id}`, () => act.edit(task.id, { effort }), `${task.id} effort is ${capital(effort)}`),

    assign(task: Task, to: string) {
      if (task.to === to) return;
      if (fresh.current.offInApp(fresh.current.snapshot.agents.find((a) => a.id === to))) {
        return toast(OFF_IN_APP_TASK, { bad: true });
      }
      void change(`assign ${task.id}`, () => act.edit(task.id, { to }),
        `${task.id} now goes to ${to === "any" ? "any agent" : agentName(to)}`);
    },

    async move(id: string, place: Place | null) {
      if (!place) return;
      const tasks = fresh.current.snapshot.tasks;
      const anchor = tasks.find((t) => t.id === ("before" in place ? place.before : place.after));
      const moved = tasks.find((t) => t.id === id);
      if (!anchor || !moved) return;
      const ids = applyPlace(queued(tasks).map((t) => t.id), id, place);
      const priority = moved.priority === anchor.priority ? ""
        : `, with ${["", "high", "normal", "low"][anchor.priority]} priority`;
      // One move at a time: the next is worked out from the order this one leaves.
      await change("move", () => act.move(id, place), `${id} is now number ${ids.indexOf(id) + 1} in the queue${priority}`);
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
