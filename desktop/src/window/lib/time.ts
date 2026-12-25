// Agent time: the sum of the time agents worked, as `orch stats` counts it.
import type { Task } from "../../shared/types.ts";

export interface AgentTime {
  seconds: number;
  runs: number;
}

export function agentTime(tasks: readonly Task[], now: number): AgentTime {
  let seconds = 0;
  let runs = 0;
  for (const task of tasks) {
    // A task from before runs were kept has only its own two times.
    const list = task.runs?.length ? task.runs : [{ started: task.started, finished: task.finished }];
    for (const run of list) {
      if (run.started == null || (run.finished == null && task.status !== "running")) continue;
      seconds += Math.max(0, (run.finished ?? now) - run.started);
      runs += 1;
    }
  }
  return { seconds: Math.floor(seconds), runs };
}

export function duration(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const two = (value: number) => String(value).padStart(2, "0");
  if (whole < 60) return `${whole}s`;
  if (whole < 3600) return `${Math.floor(whole / 60)}m ${two(whole % 60)}s`;
  if (whole < 86400) return `${Math.floor(whole / 3600)}h ${two(Math.floor(whole / 60) % 60)}m`;
  return `${Math.floor(whole / 86400)}d ${Math.floor(whole / 3600) % 24}h`;
}
