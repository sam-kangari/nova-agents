// The Team screen: the architect, what needs you, and one card per agent.
import { useRef, useState } from "react";
import type { FormEvent } from "react";
import type { Agent, ArchitectState } from "../../shared/types.ts";
import { useActions } from "../actions.tsx";
import { useNow } from "../components/hooks.ts";
import { Bars, Icon, Mark, Pill } from "../components/icons.tsx";
import type { IconName } from "../components/icons.tsx";
import { useOverlays } from "../components/overlays.tsx";
import { TerminalPane } from "../components/terminal.tsx";
import type { TerminalHandle } from "../components/terminal.tsx";
import { useCalls, useShell } from "../context.ts";
import { lookOf, OFF_IN_APP } from "../lib/agents.ts";
import { plainError } from "../lib/errors.ts";
import { plural, since } from "../lib/format.ts";
import { stuckReason, summaryOf } from "../lib/result.ts";
import { inStage, needsYou, STAGES } from "../lib/tasks.ts";

export function TeamScreen({ hidden, openColumn }: { hidden: boolean; openColumn: (stage: string) => void }) {
  const { snapshot, stale } = useShell();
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
            const count = inStage(snapshot.tasks, stage.statuses).length;
            return (
              <li key={stage.id}>
                <button type="button" className={`stage${stage.you && count ? " you" : ""}`} data-key={`stage-${stage.id}`}
                  onClick={() => openColumn(stage.id)}>
                  <Icon name={stage.id === "help" ? "blocked" : stage.id} size={14} />
                  <span className="stage-name">{stage.label}</span>
                  <strong>{count}</strong>
                </button>
              </li>
            );
          })}
        </ol>
      </div>
      <div className="team-grid">
        <ArchitectPanel />
        <div className="side">
          <Needs />
          <Agents />
        </div>
      </div>
    </div>
  );
}

function ArchitectPanel() {
  const shell = useShell();
  const { snapshot, bridge, team, architect: state } = shell;
  const { confirm } = useOverlays();
  const call = useCalls();
  const terminal = useRef<TerminalHandle>(null);
  const input = useRef<HTMLInputElement>(null);
  const [goal, setGoal] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const starting = useRef(false);

  const running = state?.status === "running";
  const elsewhere = !running && team.status === "busy" && team.owner === "tmux";
  const heartbeat = snapshot.architect.heartbeat;
  const note = running ? heartbeat?.note || heartbeat?.status || "" : "";
  const ref = /T-\d+/.exec(note);
  const referred = ref && snapshot.tasks.some((t) => t.id === ref[0]) ? ref : null;
  const provider = state?.status === "running" ? state.provider : snapshot.architect.provider;

  /** The new state, or null when a start is already under way. */
  async function start(first?: string): Promise<ArchitectState | null> {
    if (starting.current) return null;
    starting.current = true;
    setBusy(true);
    setError("");
    terminal.current!.reset();
    let next: ArchitectState;
    try {
      next = await bridge.architect.start(terminal.current!.size(), first);
    } catch (failure) {
      next = { status: "failed", message: (failure as Error).message };
    }
    shell.applyArchitect(next);
    starting.current = false;
    setBusy(false);
    if (next.status === "running") terminal.current?.focus();
    return next;
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    const text = goal.trim();
    if (!text || busy || elsewhere) return;
    if (running) {
      const result = await call("goal", () => bridge.architect.sendGoal(text));
      if (!result) return;
      if (result.ok) {
        setGoal("");
        setError("");
      } else setError(plainError(result));
    } else {
      const next = await start(text);
      if (next?.status === "running") setGoal("");
      else if (next) setError("The architect did not start. Your goal is still here.");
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
          run: () => void bridge.architect.stop().then(shell.applyArchitect, (e: Error) => setError(e.message)),
        },
      ],
    });
  }

  return (
    <section className="architect" aria-labelledby="arch-title">
      <div className="term-bar">
        <Icon name="terminal" />
        <h2 id="arch-title">Architect</h2>
        <span className="muted">{provider}</span>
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
        {running && <button type="button" className="btn small" data-key="arch-stop" onClick={askStop}>Stop</button>}
      </div>
      <div className="term" role="group" aria-label="Architect command line">
        <TerminalPane ref={terminal} bridge={bridge} running={running} theme={shell.theme}
          onLeave={() => input.current?.focus()} />
        {elsewhere ? (
          <Cover icon="terminal" title="The architect is open in your terminal" text="Talk to it there." />
        ) : (!state || state.status === "off") && (
          <Cover icon="terminal" title="The architect’s own command line runs here"
            text={snapshot.tasks.length
              ? "It plans the work, hands out tasks and checks them."
              : "Type a goal below. The architect splits it into tasks for the agents."}>
            <button type="button" className="btn primary" data-key="arch-start" disabled={!state || busy} onClick={() => void start()}>
              {busy ? "Starting..." : "Start architect"}
            </button>
          </Cover>
        )}
      </div>
      {!elsewhere && (state?.status === "ended" || state?.status === "failed") && (
        <div className="term-end" role="status">
          <Icon name={state.status === "failed" ? "failed" : "blocked"} />
          <p className="grow">
            {state.status === "failed"
              ? <><strong>The architect did not run. </strong>{state.message}</>
              : <><strong>The architect ended</strong>{state.code ? ` with code ${state.code}.` : "."}</>}
          </p>
          <button type="button" className="btn primary" data-key="arch-start" disabled={busy} onClick={() => void start()}>
            {busy ? "Starting..." : "Start again"}
          </button>
        </div>
      )}
      <form className="goal" onSubmit={send}>
        <label htmlFor="goal">Give the architect a goal</label>
        <div className="row">
          <input ref={input} id="goal" type="text" data-key="goal" autoComplete="off" value={goal} disabled={elsewhere}
            placeholder="For example: add gift cards to checkout" aria-describedby={error ? "goal-error" : undefined}
            onChange={(e) => { setGoal(e.target.value); setError(""); }} />
          <button type="submit" className="btn primary" data-key="goal-send" disabled={elsewhere || busy || !state}>
            <Icon name="send" size={14} />Send
          </button>
        </div>
        {error && <p className="error" id="goal-error" role="alert">{error}</p>}
        {!elsewhere && (team.status === "off" || team.status === "failed") && (
          <p className="note-line">The team is off, so tasks wait until you start it.</p>
        )}
      </form>
    </section>
  );
}

function Cover({ icon, title, text, children }: { icon: IconName; title: string; text: string; children?: React.ReactNode }) {
  return (
    <div className="term-center">
      <Icon name={icon} size={30} />
      <p className="term-big">{title}</p>
      <p className="muted">{text}</p>
      {children}
    </div>
  );
}

function Needs() {
  const { snapshot, openTask } = useShell();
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
              <button type="button" className={`need ${t.status}`} data-key={`need-${t.id}`} onClick={() => openTask(t.id)}>
                <span className="need-top">
                  <Pill status={t.status} />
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
        <p className="empty-note"><Icon name="done" size={18} />Nothing needs you right now.</p>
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
  else if (excluded || !on) pill = <span className="pill"><Icon name="blocked" size={13} />Off</span>;
  else pill = <span className="pill"><Icon name="queued" size={13} />Free</span>;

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
