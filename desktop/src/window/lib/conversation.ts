// One task as a conversation: the brief, each run with what it handed in, each
// message, and the small events between them, oldest first. A message is kept
// both as a note and as an event, and is shown once.
import type { BoardEvent, Note, Task, TaskRun } from "../../shared/types.ts";
import { cancelReason, eventLine } from "./history.ts";

export type MessageLabel = "Sent back" | "Follow up" | "Blocked" | "Approved" | "Note" | "Message";

export interface RunEntry {
  kind: "run";
  key: string;
  ts: number;
  /** Counts from 1. */
  number: number;
  agent: string;
  model: string | null;
  effort: string;
  started: number;
  finished: number | null;
  outcome: string | null;
  /** Empty when the run handed nothing in. */
  result: string;
  /** The run an agent is working on now. */
  live: boolean;
}

export type Entry =
  | { kind: "brief"; key: string; ts: number; from: string; text: string }
  | RunEntry
  /** A result with no run to put it in, from a very old board. */
  | { kind: "result"; key: string; ts: number; from: string; text: string }
  | { kind: "message"; key: string; ts: number; from: string; label: MessageLabel; text: string }
  | { kind: "event"; key: string; ts: number; text: string };

const PREFIXES: [string, MessageLabel][] = [
  ["CHANGES REQUESTED:", "Sent back"],
  ["FOLLOW UP:", "Follow up"],
  ["BLOCKED:", "Blocked"],
  ["APPROVED:", "Approved"],
];

/** The events that say again what a note says. */
const NOTE_EVENTS: Record<string, MessageLabel> = {
  reject: "Sent back", continue: "Follow up", block: "Blocked", approve: "Approved", note: "Note",
};

/** An agent hands in a result when its run ends one of these ways. */
const HANDS_IN = new Set(["review", "done", "failed"]);

/** Note and event are written together, so their times are this close. */
const SAME_MOMENT = 10;

export function splitNote(text: string): { label: MessageLabel; text: string } {
  for (const [prefix, label] of PREFIXES) {
    if (text.startsWith(prefix)) return { label, text: text.slice(prefix.length).trim() };
  }
  return { label: "Note", text: text.trim() };
}

/** The engine cuts a long run result and ends it with a line "(cut)". */
function isCutFrom(part: string, whole: string): boolean {
  const kept = part.trimEnd();
  return kept.endsWith("(cut)") && whole.startsWith(kept.slice(0, -"(cut)".length).trimEnd());
}

/** Runs as the engine kept them, or one made from the task's own times. */
function runsOf(task: Task): TaskRun[] {
  if (task.runs?.length) return task.runs;
  if (!task.started) return [];
  const running = task.status === "running";
  return [{
    agent: task.to, model: task.model, effort: task.effort, started: task.started,
    finished: running ? null : task.finished ?? task.updated,
    outcome: running ? null : task.status,
  }];
}

/**
 * The text each run handed in. Older engines keep only `task.result`, which
 * belongs to the last run that handed something in.
 */
function resultsOf(task: Task, runs: readonly TaskRun[], reasonInResult: boolean): string[] {
  const results = runs.map((run) => run.result ?? "");
  const last = task.result?.trim() ?? "";
  if (!last || reasonInResult) return results;
  for (let i = runs.length - 1; i >= 0; i--) {
    if (results[i]!.trim() === last) return results;
    if (isCutFrom(results[i]!, last)) {
      results[i] = task.result;
      return results;
    }
  }
  const done = runs.map((run, i) => ({ run, i })).filter(({ run }) => run.finished != null);
  const target = done.findLast(({ run }) => HANDS_IN.has(run.outcome ?? "")) ?? done.at(-1);
  if (target && !results[target.i]) results[target.i] = task.result;
  return results;
}

export function conversationOf(task: Task, events: readonly BoardEvent[]): Entry[] {
  const mine = events.filter((event) => event.task === task.id);
  const entries: Entry[] = [{ kind: "brief", key: "brief", ts: task.created, from: task.from, text: task.body }];

  const runs = runsOf(task);
  // Stopping with a reason puts the reason in `result`, and the stopped line
  // shows it. Only a stop known to have no reason leaves the result alone.
  const stop = mine.findLast((event) => event.type === "cancel");
  const reasonInResult = task.status === "cancelled" && (!stop || cancelReason(stop) !== "");
  const results = resultsOf(task, runs, reasonInResult);
  runs.forEach((run, i) => {
    const live = task.status === "running" && i === runs.length - 1 && run.finished == null;
    entries.push({
      // A finished run sits where it ended, after what was said while it ran.
      kind: "run", key: `run ${i} ${run.started}`, ts: run.finished ?? (live ? Infinity : run.started),
      number: i + 1, agent: run.agent, model: run.model, effort: run.effort, started: run.started,
      finished: run.finished, outcome: run.outcome, result: results[i]!, live,
    });
  });
  if (!runs.length && task.result && !reasonInResult) {
    entries.push({ kind: "result", key: "result", ts: task.finished ?? task.updated, from: task.to, text: task.result });
  }

  const notes: (Note & { label: MessageLabel; said: string; matched: boolean })[] = (task.notes ?? []).map((note) => {
    const { label, text } = splitNote(note.text);
    return { ...note, label, said: text, matched: false };
  });
  notes.forEach((note, i) => entries.push({
    kind: "message", key: `note ${i} ${note.ts}`, ts: note.ts, from: note.from, label: note.label, text: note.said,
  }));

  // Runs say when work started and ended, so those events only count without them.
  const covered = new Set(runs.length ? ["claim", "submit", "done", "fail"] : []);
  let added = false;
  mine.forEach((event, i) => {
    const key = `event ${i} ${event.ts}`;
    if (event.type === "add" || event.type === "task") added = true;
    if (covered.has(event.type)) return;
    const label = NOTE_EVENTS[event.type];
    const said = splitNote(event.text ?? "").text;
    if (label) {
      const note = notes.find((n) => !n.matched && (event.type === "note" || n.label === label) && n.said === said
        && Math.abs(n.ts - event.ts) < SAME_MOMENT);
      if (note) {
        note.matched = true;
        return;
      }
    }
    // Approving without a note leaves only the word "approved".
    if (event.type === "msg" || (label && said && !(event.type === "approve" && said === "approved"))) {
      if (said) entries.push({ kind: "message", key, ts: event.ts, from: event.from ?? "", label: label ?? "Message", text: said });
      return;
    }
    const text = eventLine(event);
    if (text) entries.push({ kind: "event", key, ts: event.ts, text });
  });
  // The snapshot only carries the newest events.
  if (!added) entries.push({ kind: "event", key: "added", ts: task.created, text: eventLine(addedBy(task))! });

  // The brief comes first, whatever the clocks say.
  return [entries[0]!, ...entries.slice(1).sort((a, b) => (a.ts === b.ts ? 0 : a.ts < b.ts ? -1 : 1))];
}

const addedBy = (task: Task): BoardEvent =>
  ({ ts: task.created, type: "add", from: task.from, to: task.to, text: task.title, task: task.id });
