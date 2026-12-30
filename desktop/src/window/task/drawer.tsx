// The task panel. It slides over the current screen so you keep your place.
import { useEffect, useRef } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import type { Effort, Task } from "../../shared/types.ts";
import { useActions } from "../actions.tsx";
import { TimeSpent } from "../components/agent-time.tsx";
import { useNow } from "../components/hooks.ts";
import { Icon, Pill, Who } from "../components/icons.tsx";
import type { IconName } from "../components/icons.tsx";
import { useMotion } from "../components/motion.ts";
import { Modal } from "../components/overlays.tsx";
import { TaskProgressBar } from "../components/progress.tsx";
import { useShell } from "../context.ts";
import type { OpenTask, Tab } from "../context.ts";
import { OFF_IN_APP_TASK } from "../lib/agents.ts";
import { ago, capital, plural } from "../lib/format.ts";
import { stuckReason } from "../lib/result.ts";
import { actionKey, isTyping } from "../lib/shortcuts.ts";
import { taskProgress } from "../lib/progress.ts";
import { waitingOn } from "../lib/tasks.ts";
import { duration } from "../lib/time.ts";
import { ConversationPanel } from "./conversation.tsx";
import { Footer } from "./footer.tsx";
import { BriefPanel, ChangesPanel, LogPanel, ResultPanel } from "./panels.tsx";

const TABS: [Tab, string, IconName][] = [
  ["brief", "Brief", "brief"], ["log", "Live log", "log"], ["changes", "Changes", "changes"], ["result", "Result", "result"],
  ["history", "Conversation", "chat"],
];

export const defaultTab = (task: Task): Tab =>
  (({ review: "result", running: "log", done: "result" }) as Partial<Record<Task["status"], Tab>>)[task.status] ?? "brief";

export function Drawer({ task, open }: { task: Task; open: OpenTask }) {
  const shell = useShell();
  const motion = useMotion();
  const panel = useRef<HTMLDivElement>(null);
  const { tab } = open;
  const mode = open.mode === "sendBack" && task.status !== "review" ? "view" : open.mode;

  const show = (next: Tab) => shell.setOpen({ id: open.id, tab: next, mode: next === "brief" && mode === "edit" ? "edit" : "view" });

  // A button that was used may be gone now: keep focus inside the panel.
  useEffect(() => {
    const dialog = panel.current?.closest("dialog");
    if (!dialog || dialog.contains(document.activeElement) || document.querySelector("dialog.alert")) return;
    const next = dialog.querySelector<HTMLElement>(".drawer-foot .btn.primary:not(:disabled), .drawer-foot .next");
    (next ?? dialog.querySelector<HTMLElement>("#drawer-title"))?.focus();
  });

  // A key presses the footer's own button, so it is off exactly when the button is.
  useEffect(() => {
    const keys = (event: globalThis.KeyboardEvent) => {
      const key = actionKey(event);
      if (!key || event.defaultPrevented || isTyping(event.target)) return;
      if (document.querySelector("[role=menu], dialog[open]:not(.drawer)")) return;
      const button = panel.current?.closest("dialog")
        ?.querySelector<HTMLButtonElement>(`.drawer-foot [aria-keyshortcuts="${key}"]`);
      if (!button || button.disabled) return;
      // Send back moves focus to the note, which must not get this letter.
      event.preventDefault();
      button.focus();
      button.click();
    };
    document.addEventListener("keydown", keys);
    return () => document.removeEventListener("keydown", keys);
  }, []);

  function tabKeys(event: KeyboardEvent) {
    const at = TABS.findIndex(([id]) => id === tab);
    const next = ({ ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: TABS.length - 1 } as Record<string, number>)[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const id = TABS[(next + TABS.length) % TABS.length]![0];
    show(id);
    document.getElementById(`tab-${id}`)?.focus();
  }

  function escape() {
    if (mode === "view") return shell.closeTask();
    shell.setOpen({ ...open, mode: "view" });
    document.getElementById("drawer-title")?.focus();
  }

  const initialFocus = open.focus ?? (mode === "sendBack" ? "#note" : mode === "edit" ? "#edit-title" : "#drawer-title");
  return (
    <Modal className="drawer" labelledBy="drawer-title" initialFocus={initialFocus} onClose={escape} closeOnBackdrop>
      <div className="drawer-head">
        <div className="row">
          <span className="mono muted">{task.id}</span>
          <Pill status={task.status} motion={motion.arrived(task.id) ? "once" : undefined} />
          <Who id={task.to} agents={shell.snapshot.agents} />
          <span className="grow" />
          <button type="button" className="btn quiet icon" data-key="close" aria-label="Close task" title="Close (Esc)"
            onClick={shell.closeTask}><Icon name="close" /></button>
        </div>
        <h2 id="drawer-title" className="wrap" tabIndex={-1}>{task.title}</h2>
        <StatusBox task={task} />
        <EffortRow task={task} />
      </div>
      <div className="tabs" role="tablist" aria-label="Task details" onKeyDown={tabKeys}>
        {TABS.map(([id, label, icon]) => (
          <button type="button" key={id} role="tab" id={`tab-${id}`} data-key={`tab-${id}`} aria-selected={tab === id}
            aria-controls="tab-panel" tabIndex={tab === id ? 0 : -1} onClick={() => show(id)}>
            <Icon name={icon} size={13} />{label}
          </button>
        ))}
      </div>
      <div ref={panel} key={tab} className="tab-panel" id="tab-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} tabIndex={0}
        data-key="panel">
        {tab === "brief" && <BriefPanel task={task} editing={mode === "edit"} />}
        {tab === "log" && <LogPanel task={task} scroller={panel} />}
        {tab === "changes" && <ChangesPanel task={task} />}
        {tab === "result" && <ResultPanel task={task} />}
        {tab === "history" && <ConversationPanel task={task} scroller={panel} />}
      </div>
      <Footer task={task} mode={mode} />
    </Modal>
  );
}

function StatusBox({ task }: { task: Task }) {
  const shell = useShell();
  const motion = useMotion();
  const now = useNow();
  const { snapshot } = shell;
  const who = task.to === "any" ? "An agent" : task.to;
  const agent = snapshot.agents.find((a) => a.id === task.to);
  let kind = "";
  /** The icon of the state, unless something else is the point. */
  let icon: IconName = task.status;
  let head: string;
  let text: ReactNode;
  const waits = task.status === "queued" ? waitingOn(task, snapshot.tasks) : [];

  if (task.status === "review") {
    [kind, head, text] = ["turn", "Your turn", `${who} says it is finished. Check it, then approve or send it back.`];
  } else if (task.status === "running") {
    [kind, head, text] = ["run", "Working",
      `${who} started ${task.started ? ago(task.started, now) : "just now"}. You can watch the live log or stop it.`];
  } else if (task.status === "blocked") {
    [kind, head, text] = ["bad", "Blocked", `${stuckReason(task).replace(/\.$/, "")}. Fix this, then queue it again.`];
  } else if (task.status === "failed") {
    [kind, head, text] = ["bad", "Failed", `${stuckReason(task).replace(/\.$/, "")}. Queue it again, maybe with more effort.`];
  } else if (task.status === "done") {
    [kind, head, text] = ["ok", "Done", `This task was approved ${ago(task.finished ?? task.updated, now)}.`];
  } else if (task.status === "cancelled") {
    [head, text] = ["Cancelled", "This task does not run. You can queue it again."];
  } else if (agent && shell.offInApp(agent)) {
    [icon, kind, head, text] = ["off", "bad", "Queued", OFF_IN_APP_TASK];
  } else if (task.to !== "any" && !agent) {
    [icon, kind, head, text] = ["warning", "bad", "Queued", `There is no agent called ${task.to}. Give the task to another agent.`];
  } else if (agent && !agent.enabled) {
    [icon, kind, head, text] = ["off", "bad", "Queued", `${task.to} is turned off. Turn it on, or give the task to another agent.`];
  } else if (waits.length) {
    [icon, head] = ["lock", "Waiting"];
    text = (
      <>
        It starts after{" "}
        {waits.map((w, i) => (
          <span key={w.id}>
            {i > 0 && ", "}
            <button type="button" className="link" data-key={`dep-${w.id}`} onClick={() => shell.openTask(w.id)}>
              {w.id} {w.title}
            </button>
          </span>
        ))}
        {waits.length > 1 ? " are done." : " is done."}
      </>
    );
  } else if (shell.team.status === "off" || shell.team.status === "failed") {
    [head, text] = ["Queued", "Start the team to run it."];
  } else {
    [head, text] = ["Queued", `It starts when ${task.to === "any" ? "an agent" : task.to} is free.`];
  }
  // The icon moves only where the bar below does not: one moving thing is enough.
  const looping = !shell.stale && taskProgress(task)?.determinate;
  return (
    <div className={`status-box ${kind}`}>
      <Icon name={icon} size={18} motion={looping ? "loop" : motion.arrived(task.id) ? "once" : undefined} />
      <div className="status-body">
        <p><strong>{head}. </strong>{text}</p>
        {task.status === "running" && <TaskProgressBar task={task} />}
      </div>
    </div>
  );
}

function EffortRow({ task }: { task: Task }) {
  const { snapshot, canWrite } = useShell();
  const actions = useActions();
  const agent = snapshot.agents.find((a) => a.id === task.to);
  const open = ["queued", "blocked", "failed", "cancelled"].includes(task.status);
  // A finished or running task shows the model it used; a waiting one the model it will use.
  const model = open ? task.model_override ?? agent?.models[task.effort].model : task.model;
  const says = model ?? (task.to === "any" ? "Model depends on the agent" : "Default model");
  return (
    <div className="effort-row">
      <span id="effort-label" className="label">Effort</span>
      {open ? (
        <div className="seg" role="group" aria-labelledby="effort-label">
          {(["low", "medium", "high"] as Effort[]).map((level) => (
            <button type="button" key={level} data-key={`effort-${level}`} aria-pressed={task.effort === level}
              disabled={!canWrite} onClick={() => void actions.setEffort(task, level)}>
              <Icon name={`effort-${level}`} size={13} />{capital(level)}
            </button>
          ))}
        </div>
      ) : (
        <span className="effort"><Icon name={`effort-${task.effort}`} size={13} />{capital(task.effort)}</span>
      )}
      <span className="muted clip">{says}</span>
      <TimeSpent tasks={[task]}>
        {({ seconds, runs }) => runs > 0 && (
          <span className="spent">
            <span className="label">Time</span> {duration(seconds)}
            {runs > 1 && <span className="muted"> in {plural(runs, "run")}</span>}
          </span>
        )}
      </TimeSpent>
    </div>
  );
}
