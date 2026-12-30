// The words for what happened to a task, as the board's events record it.
import type { BoardEvent } from "../../shared/types.ts";

const WORDS: Record<string, string> = {
  // The engine writes "task" for a new one.
  task: "added it",
  add: "added it",
  claim: "started work",
  submit: "sent it for review",
  done: "finished it",
  block: "is blocked",
  fail: "failed",
  reject: "sent it back",
  continue: "continued it",
  approve: "approved it",
  cancel: "stopped it",
  requeue: "queued it again",
  edit: "changed it",
  move: "moved it in the queue",
  restore: "restored it",
};

export function nameOf(who: string | null): string {
  if (who === "user" || who === "you") return "You";
  return who ?? "Someone";
}

/** One line such as "You queued it again". Null for an event that has no words. */
export function eventLine(event: BoardEvent): string | null {
  const words = WORDS[event.type];
  if (!words) return null;
  const who = nameOf(event.from);
  const verb = event.type === "block" && who === "You" ? "blocked it" : words;
  const reason = cancelReason(event);
  return `${who} ${verb}${reason && `: ${reason}`}`;
}

/** Why a task was stopped, when the event says. The engine writes "cancelled: why". */
export function cancelReason(event: BoardEvent): string {
  return event.type === "cancel" ? (event.text ?? "").replace(/^cancelled(: |$)/, "") : "";
}
