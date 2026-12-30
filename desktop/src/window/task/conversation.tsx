// The Conversation tab: what was asked, what each run handed in and what was
// said, oldest first, with a box to continue the task at the end.
import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode, RefObject } from "react";
import type { Effort, Retry, Status, Task } from "../../shared/types.ts";
import { useNow } from "../components/hooks.ts";
import { Icon, Who } from "../components/icons.tsx";
import type { IconMotion, IconName } from "../components/icons.tsx";
import { useOverlays } from "../components/overlays.tsx";
import { OFFLINE_MESSAGE, runTaskAction, useTaskLock, useTaskLocked } from "../components/task-lock.ts";
import { useDraft, useShell } from "../context.ts";
import { agentName, OFF_IN_APP_TASK } from "../lib/agents.ts";
import { conversationOf } from "../lib/conversation.ts";
import type { Entry, MessageLabel, RunEntry } from "../lib/conversation.ts";
import { plainError } from "../lib/errors.ts";
import { ago, capital } from "../lib/format.ts";
import { parseResult, summaryOf } from "../lib/result.ts";
import { waitingOn } from "../lib/tasks.ts";
import { duration } from "../lib/time.ts";
import { ResultParts } from "./panels.tsx";

const CONTINUABLE: Status[] = ["review", "done", "failed", "blocked", "cancelled"];

export const canContinue = (task: Task): boolean => CONTINUABLE.includes(task.status);

/** The id of the message box, so that the footer can focus it. */
export const NEXT_NOTE = "next-note";

export function ConversationPanel({ task, scroller }: { task: Task; scroller: RefObject<HTMLDivElement | null> }) {
  const { snapshot } = useShell();
  const entries = useMemo(() => conversationOf(task, snapshot.events), [task, snapshot.events]);
  const atEnd = useRef(true);
  const newest = entries.at(-1)?.key;

  // Opens at the newest, and stays there while the reader is at the end. The
  // parent's ref is attached by the time a passive effect runs.
  useEffect(() => {
    const element = scroller.current!;
    const remember = () => { atEnd.current = element.scrollHeight - element.clientHeight - element.scrollTop < 40; };
    element.addEventListener("scroll", remember);
    return () => element.removeEventListener("scroll", remember);
  }, []);
  useEffect(() => {
    const element = scroller.current;
    if (element && atEnd.current) element.scrollTop = element.scrollHeight;
  }, [entries.length, newest]);

  return (
    <>
      <ol className="convo" aria-label="Conversation">
        {entries.map((entry) => <Turn key={entry.key} entry={entry} />)}
      </ol>
      {canContinue(task) && <Composer task={task} />}
    </>
  );
}

function When({ ts }: { ts: number }) {
  const now = useNow();
  const date = new Date(ts * 1000);
  return <time className="turn-when" dateTime={date.toISOString()} title={date.toLocaleString("en-US")}>{ago(ts, now)}</time>;
}

function Speaker({ from }: { from: string }) {
  const { snapshot } = useShell();
  if (from === "user" || from === "you") return <strong>You</strong>;
  return from ? <Who id={from} agents={snapshot.agents} /> : <strong>Someone</strong>;
}

type TurnKind = "brief" | "run" | "result" | "message";

function Bubble({ from, kind, tone, tag, ts, children }: {
  from: string;
  kind: TurnKind;
  tone?: string;
  tag?: ReactNode;
  ts?: number;
  children: ReactNode;
}) {
  const mine = from === "user" || from === "you";
  return (
    <li className={`turn ${mine ? "mine" : "theirs"} is-${kind}${tone ? ` tone-${tone}` : ""}`}>
      <div className="bubble">
        <p className="turn-head"><Speaker from={from} />{tag}{ts !== undefined && <When ts={ts} />}</p>
        {children}
      </div>
    </li>
  );
}

const LABELS: Record<MessageLabel, [tone: string, icon: IconName]> = {
  "Sent back": ["turn-tone", "sentback"], "Follow up": ["accent-tone", "followup"], Blocked: ["bad-tone", "blocked"],
  Approved: ["ok-tone", "approved"], Note: ["", "note"], Message: ["", "message"],
};

/** What kind of entry this is: always an icon and a word. */
function Tag({ tone = "", icon, motion, children }: { tone?: string; icon: IconName; motion?: IconMotion; children: string }) {
  return <span className={`tag ${tone}`}><Icon name={icon} size={13} motion={motion} />{children}</span>;
}

function Turn({ entry }: { entry: Entry }) {
  if (entry.kind === "brief") return <Brief from={entry.from} ts={entry.ts} text={entry.text} />;
  if (entry.kind === "run") return <Run run={entry} />;
  if (entry.kind === "result") {
    return (
      <Bubble from={entry.from} kind="result" tag={<Tag icon="result">Result</Tag>} ts={entry.ts}>
        <Handed text={entry.text} />
      </Bubble>
    );
  }
  if (entry.kind === "message") {
    return (
      <Bubble from={entry.from} kind="message" tag={<Tag tone={LABELS[entry.label][0]} icon={LABELS[entry.label][1]}>{entry.label}</Tag>} ts={entry.ts}>
        <p className="wrap pre">{entry.text}</p>
      </Bubble>
    );
  }
  return (
    <li className="turn quiet">
      <p className="wrap">{entry.text} <When ts={entry.ts} /></p>
    </li>
  );
}

function Brief({ from, ts, text }: { from: string; ts: number; text: string }) {
  const [all, setAll] = useState(false);
  const long = text.length > 220 || text.split("\n").length > 4;
  return (
    <Bubble from={from} kind="brief" tag={<Tag icon="brief">Brief</Tag>} ts={ts}>
      {text
        ? <p id="brief-text" className={`wrap pre${long && !all ? " clamp4" : ""}`}>{text}</p>
        : <p className="muted">No description.</p>}
      {long && (
        <button type="button" className="link" data-key="brief-more" aria-expanded={all} aria-controls="brief-text"
          onClick={() => setAll(!all)}>{all ? "Show less" : "Show the whole brief"}</button>
      )}
    </Bubble>
  );
}

const OUTCOMES: Record<string, [string, string, IconName]> = {
  review: ["Sent for review", "turn-tone", "review"],
  done: ["Finished", "ok-tone", "done"],
  failed: ["Failed", "bad-tone", "failed"],
  blocked: ["Blocked", "bad-tone", "blocked"],
  cancelled: ["Stopped", "", "stop"],
  requeued: ["Put back in the queue", "", "retry"],
};

function Run({ run }: { run: RunEntry }) {
  const { stale } = useShell();
  const [outcome, tone, icon]: [string, string, IconName] = run.live ? ["Working now", "run-tone", "running"]
    : OUTCOMES[run.outcome ?? ""] ?? ["No outcome recorded", "", "info"];
  const tag = <Tag tone={tone} icon={icon} motion={run.live && !stale ? "loop" : undefined}>{outcome}</Tag>;
  return (
    <Bubble from={run.agent} kind="run" tone={tone} tag={tag} ts={run.finished ?? run.started}>
      <p className="turn-facts">
        <span>Run {run.number}</span>
        <span className="wrap">{run.model ?? "Default model"}{run.effort && `, ${run.effort} effort`}</span>
        {run.live
          ? <LiveTime started={run.started} />
          : run.finished != null && <span>Time spent {duration(run.finished - run.started)}</span>}
      </p>
      {run.result && <Handed text={run.result} />}
    </Bubble>
  );
}

function LiveTime({ started }: { started: number }) {
  const { stale, snapshot } = useShell();
  const now = useNow();
  return <span>Time spent {duration((stale ? snapshot.now : now) - started)}</span>;
}

/** What a run handed in: the summary first, the rest behind a click. */
function Handed({ text }: { text: string }) {
  const parsed = parseResult(text);
  const summary = parsed?.parts.find((part) => part.name === "Summary");
  const lines = summary?.lines.length ? summary.lines : [summaryOf(text)];
  const rest = parsed?.parts.filter((part) => part !== summary) ?? [];
  const more = parsed ? rest.length > 0 || parsed.before !== "" : text.trim() !== lines[0];
  return (
    <>
      {lines.map((line, i) => <p key={i} className="wrap">{line}</p>)}
      {more && (
        <details className="turn-more">
          <summary>Full result</summary>
          {parsed
            ? <ResultParts parts={rest} before={parsed.before} />
            : <p className="wrap pre">{text}</p>}
        </details>
      )}
    </>
  );
}

interface NextDraft {
  note: string;
  /** Empty keeps the task's agent. */
  to: string;
  /** Empty keeps the task's effort. */
  effort: Effort | "";
}

function Composer({ task }: { task: Task }) {
  const shell = useShell();
  const { toast } = useOverlays();
  const taskLock = useTaskLock();
  const locked = useTaskLocked(task.id);
  const [draft, setDraft, clear] = useDraft<NextDraft>(`next ${task.id}`, () => ({ note: "", to: "", effort: "" }));
  const [error, setError] = useState("");
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const change = (next: Partial<NextDraft>) => {
    setDraft({ ...draft, ...next });
    setError("");
  };
  const usable = shell.snapshot.agents.filter((a) => a.enabled && !shell.offInApp(a));
  const others = usable.filter((a) => a.id !== task.to).map((a) => a.id);
  if (task.to !== "any") others.push("any");
  // A chosen agent that was turned off since is not chosen any more.
  const to = others.includes(draft.to) ? draft.to : "";
  const will = willHappen(shell, task, to || task.to);
  const off = !shell.canWrite || locked;

  async function send(event: FormEvent) {
    event.preventDefault();
    if (!shell.canWrite) return setError(OFFLINE_MESSAGE);
    const note = draft.note.trim();
    if (!note) return;
    const retry: Retry = {};
    if (to) {
      retry.to = to;
      // A model picked for one agent means nothing to another.
      if (task.model_override) retry.model = "";
    }
    if (draft.effort && draft.effort !== task.effort) retry.effort = draft.effort;
    const outcome = await runTaskAction(
      task.id,
      shell.canWrite,
      taskLock,
      () => shell.bridge.actions.continueTask(task.id, task.status, note, Object.keys(retry).length ? retry : undefined),
    );
    if (outcome.kind === "locked") return;
    if (outcome.kind !== "ok") {
      const message = outcome.kind === "offline" ? OFFLINE_MESSAGE : plainError(outcome.result);
      if (mounted.current) setError(message);
      else toast(message, { bad: true });
      return;
    }
    clear();
    toast(`Continued ${task.id}. It is in the queue again.`, { icon: "continue" });
  }

  const command = document.documentElement.dataset.platform === "darwin" ? "Command" : "Ctrl";
  return (
    <form className="composer" onSubmit={send} aria-label="Continue this task">
      <div className="field">
        <label htmlFor={NEXT_NOTE}>What should happen next?</label>
        <textarea id={NEXT_NOTE} data-key={NEXT_NOTE} rows={2} value={draft.note}
          aria-describedby={`${will ? "next-will " : ""}next-hint`}
          placeholder="For example: also handle an expired card, and add a test for it"
          onChange={(e) => change({ note: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              if (!shell.canWrite) setError(OFFLINE_MESSAGE);
              else if (draft.note.trim() && !locked) e.currentTarget.form!.requestSubmit();
            }
          }} />
      </div>
      <div className="composer-row">
        <label>
          <span>Agent</span>
          <select data-key="next-to" value={to} onChange={(e) => change({ to: e.target.value })}>
            <option value="">{task.to === "any" ? "Any agent" : `Same: ${task.to}`}</option>
            {others.map((id) => <option key={id} value={id}>{agentName(id)}</option>)}
          </select>
        </label>
        <label>
          <span>Effort</span>
          <select data-key="next-effort" value={draft.effort} onChange={(e) => change({ effort: e.target.value as Effort | "" })}>
            <option value="">Same: {capital(task.effort)}</option>
            {(["low", "medium", "high"] as Effort[]).filter((level) => level !== task.effort)
              .map((level) => <option key={level} value={level}>{capital(level)}</option>)}
          </select>
        </label>
        <span className="grow" />
        <button type="submit" className="btn primary" data-key="next-send" disabled={!draft.note.trim() || off}>
          <Icon name="continue" size={14} />Continue task
        </button>
      </div>
      {will && <p id="next-will" className="composer-will"><Icon name="warning" size={14} /><span>{will}</span></p>}
      <p id="next-hint" className="hint">
        The task goes back to the queue with your message. Files stay as they are. {command} and Return sends it.
      </p>
      {!shell.canWrite && !error && <p className="hint">{OFFLINE_MESSAGE}</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </form>
  );
}

/** Why a continued task would not start right away. Empty when nothing is in its way. */
function willHappen(shell: ReturnType<typeof useShell>, task: Task, to: string): string {
  const { snapshot, team } = shell;
  const agent = snapshot.agents.find((a) => a.id === to);
  if (to !== "any") {
    if (!agent) return `There is no agent called ${to}. The task will wait until you pick another one.`;
    if (shell.offInApp(agent)) return `${OFF_IN_APP_TASK} Until then it waits in the queue.`;
    if (!agent.enabled) return `${to} is turned off. The task will wait in the queue until you turn it on or pick another agent.`;
  } else if (!snapshot.agents.some((a) => a.enabled && !shell.offInApp(a))) {
    return "No agent is on. The task will wait in the queue until you turn one on.";
  }
  if (team.status === "off" || team.status === "failed") {
    return "The team is off. The task will wait in the queue until you start the team.";
  }
  const waits = waitingOn(task, snapshot.tasks);
  return waits.length ? `It will start after ${waits.map((w) => w.id).join(", ")} ${waits.length > 1 ? "are" : "is"} done.` : "";
}
