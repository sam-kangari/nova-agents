// Time spent. Only what has a running task redraws every second.
import type { ReactNode } from "react";
import type { Task } from "../../shared/types.ts";
import { useShell } from "../context.ts";
import { agentTime } from "../lib/time.ts";
import type { AgentTime } from "../lib/time.ts";
import { useNow } from "./hooks.ts";

interface Props {
  tasks: readonly Task[];
  children: (time: AgentTime) => ReactNode;
}

export function TimeSpent(props: Props) {
  const { stale, snapshot } = useShell();
  if (!stale && props.tasks.some((t) => t.status === "running")) return <Ticking {...props} />;
  return props.children(agentTime(props.tasks, snapshot.now));
}

function Ticking({ tasks, children }: Props) {
  return children(agentTime(tasks, useNow()));
}
