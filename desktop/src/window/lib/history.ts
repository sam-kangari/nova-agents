// What happened to one task, from the board's events and the task itself.
// The snapshot only carries the newest events, so runs fill in older starts.
import type { BoardEvent, Task } from "../../shared/types.ts";

export interface HistoryItem {
  ts: number;
  text: string;
}

const WORDS: Record<string, string> = {
  claim: "started work",
  submit: "sent it for review",
  done: "finished it",
  block: "is blocked",
  fail: "failed",
  reject: "sent it back",
  approve: "approved it",
  cancel: "stopped it",
  requeue: "queued it again",
  edit: "changed it",
  move: "moved it in the queue",
  note: "added a note",
  msg: "wrote",
  restore: "restored it",
};
const WITH_DETAIL = new Set(["reject", "block", "note", "msg"]);

export function nameOf(who: string | null): string {
  if (who === "user" || who === "you") return "You";
  return who ?? "Someone";
}

export function historyOf(task: Task, events: readonly BoardEvent[]): HistoryItem[] {
  const items: HistoryItem[] = [{ ts: task.created, text: `${nameOf(task.from)} added it` }];
  const claims: number[] = [];
  for (const event of events) {
    const words = WORDS[event.type];
    if (event.task !== task.id || !words) continue;
    if (event.type === "claim") claims.push(event.ts);
    const who = nameOf(event.from);
    const verb = event.type === "block" && who === "You" ? "blocked it" : words;
    const detail = WITH_DETAIL.has(event.type) && event.text ? `: ${event.text}` : "";
    items.push({ ts: event.ts, text: `${who} ${verb}${detail}` });
  }
  const runs = task.runs ?? [];
  const starts = runs.length
    ? runs.map((run) => ({ ts: run.started, who: run.agent }))
    : task.started ? [{ ts: task.started, who: task.to }] : [];
  for (const start of starts) {
    if (!claims.some((ts) => Math.abs(ts - start.ts) < 5)) {
      items.push({ ts: start.ts, text: `${start.who} started work` });
    }
  }
  return items.sort((a, b) => a.ts - b.ts);
}
