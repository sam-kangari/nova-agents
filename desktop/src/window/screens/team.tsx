// The Team screen: the architect, what needs you, and one card per agent.
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { Agent, ArchitectChat, ArchitectState } from "../../shared/types.ts";
import { focusKey } from "../components/focus.ts";
import { errorText, useNow, useNudges } from "../components/hooks.ts";
import { Bars, CliLogo, Icon, Mark, Pill } from "../components/icons.tsx";
import type { IconName } from "../components/icons.tsx";
import { useMotion } from "../components/motion.ts";
import { useOverlays } from "../components/overlays.tsx";
import { BoardProgressBar, TaskProgressBar } from "../components/progress.tsx";
import { clearSentGoal, isArchitectError, restoreLostGoal } from "../components/task-lock.ts";
import { TerminalPane } from "../components/terminal.tsx";
import type { TerminalHandle } from "../components/terminal.tsx";
import { useCalls, useShell } from "../context.ts";
import { lookOf, OFF_IN_APP } from "../lib/agents.ts";
import { chatList, chatTitle, reopenProblem } from "../lib/chats.ts";
import { plainError } from "../lib/errors.ts";
import { ago, plural, since } from "../lib/format.ts";
import { stuckReason, summaryOf } from "../lib/result.ts";
import { inStage, needsYou, STAGES } from "../lib/tasks.ts";

interface ChatRequest {
  /** A saved chat to reopen, asked for on another screen. */
  chatRequest: string | null;
  onChatRequest: () => void;
}

export function TeamScreen({ hidden, openColumn, chatRequest, onChatRequest }:
  ChatRequest & { hidden: boolean; openColumn: (stage: string) => void }) {
  const { snapshot, stale } = useShell();
  const motion = useMotion();
  const working = snapshot.tasks.filter((t) => t.status === "running").length;
  const waiting = needsYou(snapshot.tasks).length;
  const line = stale
    ? "Showing the last known state."
    : `${working ? `${plural(working, "task")} running` : "No agent is working"}. ${
        waiting ? `${plural(waiting, "task needs", "tasks need")} you.` : "Nothing needs you."}`;
  return (
    <div className="screen" hidden={hidden}>
      <div className="toolbar drag">
        <div><h1>Team</h1><p className="muted">{line}</p></div>
        <span className="grow" />
        <ol className="flow" aria-label="Where the tasks are">
          {STAGES.map((stage) => {
            const inIt = inStage(snapshot.tasks, stage.statuses);
            const count = inIt.length;
            return (
              <li key={stage.id}>
                <button type="button" className={`stage${stage.you && count ? " you" : ""}`} data-key={`stage-${stage.id}`}
                  onClick={() => openColumn(stage.id)}>
                  <Icon name={stage.id} size={14} motion={stage.id === "running" ? (count && !stale ? "loop" : undefined)
                    : inIt.some((t) => motion.arrived(t.id)) ? "once" : undefined} />
                  <span className="stage-name">{stage.label}</span>
                  <strong>{count}</strong>
                </button>
              </li>
            );
          })}
        </ol>
      </div>
      <BoardProgressBar tasks={snapshot.tasks} />
      <div className="team-grid">
        <ArchitectPanel chatRequest={chatRequest} onChatRequest={onChatRequest} />
        <div className="side">
          <Needs />
          <Agents />
        </div>
      </div>
    </div>
  );
}

function ArchitectPanel({ chatRequest, onChatRequest }: ChatRequest) {
  const shell = useShell();
  const { snapshot, bridge, team, architect: state } = shell;
  const { confirm } = useOverlays();
  const call = useCalls();
  const motion = useMotion();
  /** Counts what was sent, so that the plane flies again each time. */
  const [sent, setSent] = useState(0);
  const flew = (what: string) => {
    motion.sent(what);
    setSent((count) => count + 1);
  };
  const [nudges] = useNudges(bridge);
  const terminal = useRef<TerminalHandle>(null);
  const input = useRef<HTMLInputElement>(null);
  const [goal, setGoal] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [nudgeBusy, setNudgeBusy] = useState(false);
  const [nudgeError, setNudgeError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const starting = useRef(false);
  const focusOnRun = useRef(false);
  const startedGoal = useRef<{ text: string; at: number } | null>(null);
  const sawErrorDuringStart = useRef(false);
  const nudgeWorking = useRef(false);
  const nudgeShownAt = useRef(0);
  const seenNudges = useRef<Set<number> | null>(null);

  const running = state?.status === "running";
  const elsewhere = !running && team.status === "busy" && team.owner === "tmux";
  const heartbeat = snapshot.architect.heartbeat;
  const note = running ? heartbeat?.note || heartbeat?.status || "" : "";
  const ref = /T-\d+/.exec(note);
  const referred = ref && snapshot.tasks.some((t) => t.id === ref[0]) ? ref : null;
  const provider = state?.status === "running" ? state.provider : snapshot.architect.provider;
  const waitingNudges = nudges ?? [];
  const currentNudge = waitingNudges[0] ?? null;
  const problem = reopenProblem(state);
  // After a chat that did not open, only a new one is offered: it is still first in the list.
  const chats = problem ? null : chatList(snapshot.architect);
  const lastChat = chats?.[0] ?? null;
  const otherChats = chats ? chats.slice(1, 4) : [];
  const moreNudges = Math.max(0, waitingNudges.length - 1);

  useEffect(() => {
    if (running && focusOnRun.current) {
      focusOnRun.current = false;
      terminal.current?.focus();
    }
  }, [running]);

  useEffect(() => {
    if (!state) return;
    if (isArchitectError(state)) {
      if (starting.current) sawErrorDuringStart.current = true;
      focusOnRun.current = false;
      const pending = startedGoal.current;
      if (pending) {
        startedGoal.current = null;
        const now = Date.now();
        setGoal((cur) => restoreLostGoal(cur, pending, state, now));
      }
    } else if (state.status === "off" || (state.status === "ended" && state.code === 0)) {
      focusOnRun.current = false;
      startedGoal.current = null;
    }
  }, [state]);

  useEffect(() => {
    setNudgeError("");
    nudgeShownAt.current = Date.now();
  }, [currentNudge?.id]);

  useEffect(() => {
    if (!nudges) return;
    if (seenNudges.current === null) {
      seenNudges.current = new Set(nudges.map((n) => n.id));
      if (nudges.length > 0) {
        const who = nudges[0]!.from || "An agent";
        setAnnouncement(nudges.length > 1
          ? `${who} has a message for the architect. ${nudges.length} waiting.`
          : `${who} has a message for the architect.`);
      }
      return;
    }
    const fresh = nudges.filter((n) => !seenNudges.current!.has(n.id));
    for (const n of nudges) seenNudges.current.add(n.id);
    if (fresh.length > 0) {
      const who = fresh.at(-1)!.from || "An agent";
      setAnnouncement(nudges.length > 1
        ? `${who} has a message for the architect. ${nudges.length} waiting.`
        : `${who} has a message for the architect.`);
    } else if (!nudges.length) {
      setAnnouncement("");
    }
  }, [nudges]);

  const leaveTerminal = () => {
    const field = input.current;
    if (field && !field.disabled && field.getClientRects().length) {
      field.focus();
      return;
    }
    for (const key of ["arch-start", "arch-stop", "nav-team"]) {
      if (focusKey(key)) return;
    }
    document.getElementById("main")?.focus();
  };

  /** Starts the CLI. Returns its answer, or null when a start is already under way or threw. */
  async function start(first?: string, chat?: string): Promise<ArchitectState | null> {
    if (starting.current) return null;
    starting.current = true;
    sawErrorDuringStart.current = false;
    focusOnRun.current = true;
    startedGoal.current = first ? { text: first, at: Date.now() } : null;
    setBusy(true);
    setError("");
    terminal.current!.reset();
    try {
      const next = await bridge.architect.start(terminal.current!.size(), first, chat);
      if (next.status !== "running") {
        focusOnRun.current = false;
        startedGoal.current = null;
      } else if (running) {
        // One chat took the place of another, so `running` never changed.
        focusOnRun.current = false;
        terminal.current?.focus();
      }
      return next;
    } catch (failure) {
      focusOnRun.current = false;
      startedGoal.current = null;
      setError(errorText(failure));
      return null;
    } finally {
      starting.current = false;
      setBusy(false);
    }
  }

  /** A new chat, or a saved one when `chat` is given, with the goal if there is one. */
  async function launch(text: string, chat?: string) {
    const next = await start(text || undefined, chat);
    if (!next) return;
    if (!text) {
      // With a CLI still running, a refused chat has nowhere else to show.
      if (running && next.status === "failed") setError(next.message);
    } else if (next.status === "running" && !sawErrorDuringStart.current) {
      setGoal((cur) => clearSentGoal(cur, text));
    } else setError("The architect did not start. Your goal is still here.");
  }

  useEffect(() => {
    if (!chatRequest) return;
    onChatRequest();
    if (state?.status === "running" && state.chat === chatRequest) terminal.current?.focus();
    else void launch("", chatRequest);
  }, [chatRequest]);

  async function send(event: FormEvent) {
    event.preventDefault();
    const text = goal.trim();
    if (!text || busy || elsewhere) return;
    if (running) {
      startedGoal.current = null;
      const result = await call("goal", () => bridge.architect.sendGoal(text));
      if (!result) return;
      if (result.ok) {
        flew("goal");
        setGoal((cur) => clearSentGoal(cur, text));
        setError("");
      } else setError(plainError(result));
    } else await launch(text);
  }

  async function answerNudge(id: number, sendToCli: boolean) {
    // The next message comes up under the same buttons: a double click must not answer it unread.
    if (nudgeWorking.current || Date.now() - nudgeShownAt.current < 700) return;
    if (sendToCli && !running) return;
    nudgeWorking.current = true;
    setNudgeBusy(true);
    setNudgeError("");
    try {
      const result = await bridge.architect.answerNudge(id, sendToCli);
      if (!result.ok) setNudgeError(plainError(result));
      else if (sendToCli) flew("nudge");
    } catch (failure) {
      setNudgeError(errorText(failure));
    } finally {
      nudgeWorking.current = false;
      setNudgeBusy(false);
    }
  }

  function askStop() {
    confirm({
      title: "Stop the architect?",
      text: "Its command line closes and the conversation in it ends. Tasks on the board stay.",
      actions: [
        { label: "Keep it" },
        {
          label: "Stop architect",
          cls: "danger solid",
          run: () => void bridge.architect.stop().catch((e: Error) => setError(e.message)),
        },
      ],
    });
  }

  async function openPhone() {
    const result = await call("phone", () => bridge.architect.openPhone());
    if (!result) return;
    if (result.ok) {
      setError("");
      terminal.current?.focus();
    } else setError(plainError(result));
  }

  function askPhone() {
    confirm({
      title: "Continue on your phone?",
      text: "If Claude is asking you something in the panel, answer that first: this presses Return there. "
        + "Then Claude shows a link and a QR code. Scan it, or open the Claude app and tap Code. "
        + "The first time, Claude asks you to turn Remote Control on. This computer must stay awake with the architect running. "
        + "Messages pass through Anthropic, and the work stays on this computer. "
        + "You need to be signed in with a Claude subscription, not an API key.",
      actions: [
        { label: "Not now" },
        { label: "Show the code", cls: "primary", run: () => void openPhone() },
      ],
    });
  }

  return (
    <section className="architect" aria-labelledby="arch-title">
      <div className="term-bar">
        <Icon name="architect" />
        <h2 id="arch-title">Architect</h2>
        <span className="arch-cli muted"><CliLogo cli={provider} size={14} />{provider}</span>
        <span className="grow" />
        {running && note && (
          <span className="arch-note clip" title={note}>
            {referred ? (
              <>
                {note.slice(0, referred.index)}
                <button type="button" className="link" data-key="arch-ref" onClick={() => shell.openTask(referred[0])}>
                  {referred[0]}
                </button>
                {note.slice(referred.index + referred[0].length)}
              </>
            ) : note}
          </span>
        )}
        {running && <span className="term-keys">Ctrl Tab leaves</span>}
        {running && provider === "claude" && (
          <button type="button" className="btn small" data-key="arch-phone" title="Continue on phone" onClick={askPhone}>
            <Icon name="phone" size={13} /><span className="arch-phone-label">Continue on phone</span>
          </button>
        )}
        {running && <button type="button" className="btn small" data-key="arch-stop" onClick={askStop}>
          <Icon name="stop" size={13} />Stop
        </button>}
      </div>
      <div className="term" role="group" aria-label="Architect command line">
        <TerminalPane ref={terminal} bridge={bridge} running={running} theme={shell.theme}
          onLeave={leaveTerminal} />
        {elsewhere ? (
          <Cover icon="terminal" title="The architect is open in your terminal" text="Talk to it there." />
        ) : (!state || state.status === "off") && (
          <ArchitectStart
            hasTasks={snapshot.tasks.length > 0}
            lastChat={lastChat}
            otherChats={otherChats}
            disabled={!state || busy}
            busy={busy}
            onContinue={(id) => void launch(goal.trim(), id)}
            onNew={() => void launch("")}
            onStart={() => void start()}
          />
        )}
      </div>
      {!elsewhere && (state?.status === "ended" || state?.status === "failed") && (
        <div className="term-end" role="status">
          <Icon name={state.status === "failed" ? "warning" : "off"} />
          <div className="grow">
            <p>
              {problem
                ? <><strong>This chat could not be reopened. </strong>{problem}</>
                : state.status === "failed"
                  ? <><strong>The architect did not run. </strong>{state.message}</>
                  : <><strong>The architect ended</strong>{state.code ? ` with code ${state.code}.` : "."}</>}
            </p>
            {lastChat && <p id="last-chat" className="muted last-chat"><LastChat chat={lastChat} /></p>}
          </div>
          {lastChat ? (
            <>
              <button type="button" className="btn primary" data-key="arch-start" aria-describedby="last-chat"
                disabled={busy} onClick={() => void launch(goal.trim(), lastChat.id)}>
                <Icon name="continue" size={14} />{busy ? "Starting..." : "Continue last chat"}
              </button>
              <button type="button" className="btn" data-key="arch-new" disabled={busy} onClick={() => void launch("")}>
                <Icon name="newchat" size={14} />New chat
              </button>
            </>
          ) : (
            <button type="button" className="btn primary" data-key="arch-start" disabled={busy} onClick={() => void start()}>
              <Icon name={problem ? "newchat" : "retry"} size={14} />
              {busy ? "Starting..." : problem ? "New chat" : "Start again"}
            </button>
          )}
        </div>
      )}
      <div className="sr" role="status" aria-live="polite" aria-atomic="true">{announcement}</div>
      {currentNudge && (
        <div className="nudges" role="region" aria-label="Message for the architect">
          <div className="nudge-head">
            <Icon name="message" size={14} />
            <span className="nudge-from clip">
              {currentNudge.from || "An agent"} has a message for the architect
            </span>
            {moreNudges > 0 && <span className="nudge-more">and {moreNudges} more</span>}
            <span className="grow" />
            <button type="button" className="btn small quiet" data-key="nudge-dismiss" disabled={nudgeBusy}
              onClick={() => void answerNudge(currentNudge.id, false)}>
              <Icon name="close" size={13} />Dismiss
            </button>
            <button type="button" className="btn small primary" data-key="nudge-send" disabled={!running || nudgeBusy}
              onClick={() => void answerNudge(currentNudge.id, true)}>
              <Icon key={sent} name="send" size={13} motion={motion.justSent("nudge") ? "once" : undefined} />Send
            </button>
          </div>
          <div className="nudge-text" tabIndex={0} aria-label="Message text">{currentNudge.text}</div>
          {nudgeError && <p className="error wrap" role="alert">{nudgeError}</p>}
        </div>
      )}
      <form className="goal" onSubmit={send}>
        <label htmlFor="goal">Give the architect a goal</label>
        <div className="row">
          <input ref={input} id="goal" type="text" data-key="goal" autoComplete="off" value={goal} disabled={elsewhere}
            placeholder="For example: add gift cards to checkout" aria-describedby={error ? "goal-error" : undefined}
            onChange={(e) => { setGoal(e.target.value); setError(""); }} />
          <button type="submit" className="btn primary" data-key="goal-send" disabled={elsewhere || busy || !state}>
            <Icon key={sent} name="send" size={14} motion={motion.justSent("goal") ? "once" : undefined} />Send
          </button>
        </div>
        {error && <p className="error" id="goal-error" role="alert">{error}</p>}
        {!elsewhere && !running && lastChat && goal.trim() && (
          <p className="note-line with-icon">
            <Icon name="info" size={13} />Send starts a new chat. Continue last chat takes this goal with it.
          </p>
        )}
        {!elsewhere && (team.status === "off" || team.status === "failed") && (
          <p className="note-line with-icon"><Icon name="off" size={13} />The team is off, so tasks wait until you start it.</p>
        )}
      </form>
    </section>
  );
}

const ARCH_STEPS: readonly [string, string][] = [
  ["Type a goal below", "Describe what you want built, changed or fixed."],
  ["The architect plans it", "It breaks the goal into clear tasks for the agents."],
  ["Review and approve", "Watch the team work, then check each result."],
];

/** Start view inside the architect pane when no session is running. */
function ArchitectStart({
  hasTasks,
  lastChat,
  otherChats,
  disabled,
  busy,
  onContinue,
  onNew,
  onStart,
}: {
  hasTasks: boolean;
  lastChat: ArchitectChat | null;
  otherChats: readonly ArchitectChat[];
  disabled: boolean;
  busy: boolean;
  onContinue: (id: string) => void;
  onNew: () => void;
  onStart: () => void;
}) {
  const now = useNow();
  const subtitle = hasTasks
    ? "It plans the work, hands out tasks and checks them."
    : "Type a goal below. The architect splits it into tasks for the agents.";
  return (
    <div className="term-center">
      <div className="arch-start">
        <div className="arch-start-head">
          <span className="empty-emblem accent"><Icon name="architect" size={24} /></span>
          <div className="grow">
            <h3>The architect’s own command line runs here</h3>
            <p className="muted">{subtitle}</p>
          </div>
        </div>
        {lastChat ? (
          <>
            <div className="last-chat-card">
              <div className="last-chat-main">
                <span className="chat-card-icon"><Icon name="chat" size={18} /></span>
                <div id="last-chat" className="last-chat-copy">
                  <span className="last-chat-kicker">Last chat</span>
                  <span className="last-chat-title clip" title={chatTitle(lastChat)}>{chatTitle(lastChat)}</span>
                  <p className="muted last-chat">
                    <span className="cli-tag"><CliLogo cli={lastChat.provider} />{lastChat.provider}</span>
                    <span className="time">used {ago(lastChat.last, now)}</span>
                  </p>
                </div>
              </div>
              <div className="chat-start">
                <button type="button" className="btn primary" data-key="arch-start" aria-describedby="last-chat"
                  disabled={disabled} onClick={() => onContinue(lastChat.id)}>
                  <Icon name="continue" size={14} />{busy ? "Starting..." : "Continue last chat"}
                </button>
                <button type="button" className="btn" data-key="arch-new" disabled={disabled} onClick={onNew}>
                  <Icon name="newchat" size={14} />New chat
                </button>
              </div>
            </div>
            {otherChats.length > 0 && (
              <div className="other-chats">
                <p className="other-chats-head">Other recent chats</p>
                <ul>
                  {otherChats.map((chat) => {
                    const title = chatTitle(chat);
                    return (
                      <li key={chat.id}>
                        <button type="button" className="other-chat" data-key={`arch-chat-${chat.id}`}
                          disabled={disabled} onClick={() => onContinue(chat.id)}>
                          <Icon name="chat" size={14} />
                          <span className="other-chat-title clip" title={title}>{title}</span>
                          <span className="other-chat-meta">
                            <span className="cli-tag"><CliLogo cli={chat.provider} />{chat.provider}</span>
                            <span className="time">{ago(chat.last, now)}</span>
                          </span>
                          <span className="other-chat-go"><Icon name="continue" size={13} /></span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </>
        ) : (
          <div className="arch-steps-card">
            <ol className="arch-steps">
              {ARCH_STEPS.map(([stepTitle, stepText], i) => (
                <li key={stepTitle}>
                  <span className="num" aria-hidden="true">{i + 1}</span>
                  <span>
                    <strong>{stepTitle}</strong>
                    <span className="hint block">{stepText}</span>
                  </span>
                </li>
              ))}
            </ol>
            <div className="arch-steps-actions">
              <button type="button" className="btn primary" data-key="arch-start" disabled={disabled} onClick={onStart}>
                <Icon name="power" size={14} />{busy ? "Starting..." : "Start architect"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** Which chat "Continue last chat" opens. */
function LastChat({ chat }: { chat: ArchitectChat }) {
  const now = useNow();
  const title = chatTitle(chat);
  return (
    <>
      <span className="clip" title={title}>{title}</span>
      <span className="cli-tag"><CliLogo cli={chat.provider} />{chat.provider}</span>
      <span className="time">used {ago(chat.last, now)}</span>
    </>
  );
}

function Cover({ icon, title, text, children }: { icon: IconName; title: string; text: string; children?: React.ReactNode }) {
  return (
    <div className="term-center">
      <span className="empty-emblem"><Icon name={icon} size={26} /></span>
      <p className="term-big">{title}</p>
      <p className="muted">{text}</p>
      {children}
    </div>
  );
}

function Needs() {
  const { snapshot, openTask } = useShell();
  const motion = useMotion();
  const list = needsYou(snapshot.tasks);
  const word: Record<string, string> = { review: "Check it", blocked: "Help", failed: "Look" };
  return (
    <section className="needs" aria-labelledby="needs-title">
      <h2 id="needs-title" className="side-title">
        Needs you<span className={`count${list.length ? " you" : ""}`}>{list.length}</span>
      </h2>
      {list.length ? (
        <ul>
          {list.map((t) => (
            <li key={t.id}>
              <button type="button" className={`need ${t.status}${motion.arrived(t.id) === "review" ? " arrive" : ""}`} data-key={`need-${t.id}`} onClick={() => openTask(t.id)}>
                <span className="need-top">
                  <Pill status={t.status} motion={motion.arrived(t.id) ? "once" : undefined} />
                  <Mark id={t.to} agents={snapshot.agents} size={14} />
                  <span className="sr">{t.to}</span>
                  <span className="need-title clip">{t.title}</span>
                </span>
                <span className="need-bottom">
                  <span className="clip grow muted">{t.status === "review" ? summaryOf(t.result) : stuckReason(t)}</span>
                  <span className="need-go">{word[t.status]}<Icon name="arrow" size={12} /></span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty-note"><Icon name="check" size={18} />Nothing needs you right now.</p>
      )}
    </section>
  );
}

function Agents() {
  const { snapshot, go, offInApp } = useShell();
  const busy = (a: Agent) => snapshot.tasks.some((t) => t.status === "running" && t.to === a.id);
  const shown = snapshot.agents.filter((a) => a.enabled || busy(a));
  const off = snapshot.agents.length - shown.length;
  return (
    <section className="agents" aria-labelledby="agents-title">
      <h2 id="agents-title" className="side-title">
        Agents<span className="grow" />
        <button type="button" className="link small" data-key="manage" onClick={() => go("agents")}>
          {off ? `${plural(off, "agent")} off` : "Change"}
        </button>
      </h2>
      <ul>{shown.map((a) => <AgentCard key={a.id} agent={a} excluded={offInApp(a) && !busy(a)} />)}</ul>
    </section>
  );
}

function AgentCard({ agent, excluded }: { agent: Agent; excluded: boolean }) {
  const { snapshot, stale, team, lines, openTask } = useShell();
  const task = snapshot.tasks.find((t) => t.status === "running" && t.to === agent.id);
  const now = useNow();
  const on = team.status === "running" || team.status === "busy";
  const working = !stale && task !== undefined;
  const effort = task?.effort ?? "medium";
  const model = task?.model ?? agent.models[effort].model;

  let pill;
  if (stale) pill = <span className="pill"><Icon name="offline" size={13} />Unknown</span>;
  else if (working) pill = <span className="pill working"><Bars />Working</span>;
  else if (excluded || !on) pill = <span className="pill"><Icon name="off" size={13} />Off</span>;
  else pill = <span className="pill"><Icon name="free" size={13} />Free</span>;

  const body = (
    <>
      <span className="agent-head">
        <Mark id={agent.id} agents={snapshot.agents} size={26} />
        <span className="agent-name clip">{agent.id}</span>
        {pill}
        <span className="grow" />
        {working && task.started && <span className="muted time">{since(task.started, now)}</span>}
      </span>
      {excluded ? (
        <span className="off-note">{OFF_IN_APP}</span>
      ) : (
        <>
          <span className={`agent-task clip${task ? "" : " muted"}`}>
            {task ? task.title : team.status === "off" || team.status === "failed" ? "Team is stopped" : "Waiting for a task"}
          </span>
          {task && <TaskProgressBar task={task} compact showTime={false} />}
          <span className="agent-meta">
            {model && <span className="model">{model}</span>}
            <span className="line mono clip">{working ? lines[agent.id] ?? agent.heartbeat?.note ?? "" : ""}</span>
          </span>
        </>
      )}
    </>
  );
  return (
    <li>
      {task ? (
        <button type="button" className={`agent a-${lookOf(agent.id, snapshot.agents).tone}${working ? " working" : ""}`} data-key={`agent-${agent.id}`}
          onClick={() => openTask(task.id)}>{body}</button>
      ) : (
        <div className="agent idle">{body}</div>
      )}
    </li>
  );
}
