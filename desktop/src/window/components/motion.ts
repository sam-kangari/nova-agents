// The record of what just changed, one for each open project.
import { useShell } from "../context.ts";
import { createMotionLog } from "../lib/motion.ts";
import type { MotionLog } from "../lib/motion.ts";

/** Keyed by the project's drafts, which live as long as its window does. */
const logs = new WeakMap<object, MotionLog>();

/** Up to date with the board being drawn, whichever part of the window asks first. */
export function useMotion(): MotionLog {
  const { drafts, snapshot, screen, open } = useShell();
  let log = logs.get(drafts);
  if (!log) logs.set(drafts, log = createMotionLog());
  log.see(snapshot.tasks, `${screen} ${open?.id ?? ""}`);
  return log;
}
