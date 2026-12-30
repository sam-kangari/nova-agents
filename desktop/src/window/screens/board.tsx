// The Board screen: columns, drag and drop, right-click menu, search and filter.
import { useLayoutEffect, useRef, useState } from "react";
import type { DragEvent, KeyboardEvent } from "react";
import type { Effort, Task } from "../../shared/types.ts";
import { useActions } from "../actions.tsx";
import { TimeSpent } from "../components/agent-time.tsx";
import { focusKey, focusLost } from "../components/focus.ts";
import { useNow } from "../components/hooks.ts";
import { Brand, Icon, Mark, Pill, Who } from "../components/icons.tsx";
import { useMotion } from "../components/motion.ts";
import { useOverlays } from "../components/overlays.tsx";
import type { MenuItem } from "../components/overlays.tsx";
import { BoardProgressBar, TaskProgressBar } from "../components/progress.tsx";
import { useTaskLock } from "../components/task-lock.ts";
import { useShell } from "../context.ts";
import { agentName } from "../lib/agents.ts";
import { ago, capital, plural } from "../lib/format.ts";
import { placeForDrop, placeForStep, placeForTop, queued } from "../lib/queue.ts";
import { stuckReason } from "../lib/result.ts";
import { actionKey } from "../lib/shortcuts.ts";
import { inStage, matches, STAGES, STATUS_WORDS, waitingOn } from "../lib/tasks.ts";
import type { Stage } from "../lib/tasks.ts";
import { duration } from "../lib/time.ts";

export interface BoardView {
  search: string;
  filter: string;
  cancelled: boolean;
}

interface Props {
  view: BoardView;
  setView: (view: BoardView) => void;
  onGiveGoal: () => void;
}

interface Drag {
  id: string;
  /** The card it would land above, null for the end of Queued. */
  slot?: string | null;
  /** The agent name it is over. */
  over?: string;
}

export function BoardScreen({ view, setView, onGiveGoal }: Props) {
  const shell = useShell();
  const { snapshot, canWrite } = shell;
  const actions = useActions();
  const { menu } = useOverlays();
  const taskLock = useTaskLock();
  const motion = useMotion();
  const dragged = useRef<string | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const empty = !snapshot.tasks.length;
  const queue = queued(snapshot.tasks);
  const ids = queue.map((t) => t.id);
  /** The task whose menu was opened last, and the status it had then. */
  const menuFor = useRef<{ id: string; status: Task["status"]; returnKey: string } | null>(null);
  const agentIds = snapshot.agents.filter((a) => a.enabled).map((a) => a.id).concat("any");
  const assignable = snapshot.agents.filter((a) => a.enabled && !shell.offInApp(a)).map((a) => a.id).concat("any");

  const endDrag = () => {
    dragged.current = null;
    setDrag(null);
  };

  // A menu offers what made sense when it opened: close it once that is over.
  useLayoutEffect(() => {
    const open = menuFor.current;
    if (!open || snapshot.tasks.some((t) => t.id === open.id && t.status === open.status)) return;
    menuFor.current = null;
    const shownMenu = document.querySelector(`.menu[aria-label="Actions for ${CSS.escape(open.id)}"]`);
    if (!shownMenu) return;
    const hadFocus = shownMenu.contains(document.activeElement);
    menu(null);
    if (hadFocus && !focusKey(open.returnKey)) focusKey("nav-board");
  }, [snapshot.tasks]);

  function taskMenu(task: Task, x: number, y: number, returnKey: string) {
    const off = !canWrite;
    const items: MenuItem[] = [{ label: "Open", icon: "open", run: () => shell.openTask(task.id) }];
    const first = ids.indexOf(task.id) === 0;
    const last = ids.indexOf(task.id) === ids.length - 1;
    if (task.status === "review") {
      items.push(
        { label: "Approve", icon: "approved", off, run: () => void actions.approve(task) },
        { label: "Send back", icon: "sentback", off, run: () => shell.openTask(task.id, { tab: "result", mode: "sendBack" }) });
    }
    if (task.status === "queued") {
      items.push(
        { sep: true },
        { label: "Move up", icon: "up", off: off || first, run: () => void actions.move(task.id, placeForStep(ids, task.id, -1)) },
        { label: "Move down", icon: "down", off: off || last, run: () => void actions.move(task.id, placeForStep(ids, task.id, 1)) },
        { label: "Move to top", icon: "top", off: off || first, run: () => void actions.move(task.id, placeForTop(ids, task.id)) },
        { head: "Give to" });
      for (const id of assignable) {
        items.push({ label: agentName(id), mark: id, checked: task.to === id, off, run: () => actions.assign(task, id) });
      }
    }
    // Effort is what the next run uses, so only tasks that can still run have it.
    if (["queued", "blocked", "failed", "cancelled"].includes(task.status)) {
      items.push({ sep: true }, { head: "Effort" });
      for (const level of ["low", "medium", "high"] as Effort[]) {
        items.push({ label: capital(level), icon: `effort-${level}`, checked: task.effort === level, off, run: () => void actions.setEffort(task, level) });
      }
    }
    items.push({ sep: true });
    if (task.status !== "running") {
      items.push({ label: "Edit", icon: "edit", off, run: () => shell.openTask(task.id, { tab: "brief", mode: "edit" }) });
    }
    if (["blocked", "failed", "cancelled"].includes(task.status)) {
      items.push({ label: "Queue again", icon: "retry", off, run: () => void actions.requeue(task) });
    }
    if (task.status === "running") items.push({ label: "Stop", icon: "stop", off, run: () => actions.askStop(task) });
    if (["queued", "blocked", "failed"].includes(task.status)) {
      items.push({ label: "Cancel task", icon: "cancelled", off, run: () => actions.askStop(task) });
    }
    if (["done", "cancelled"].includes(task.status)) {
      items.push({ label: "Remove", icon: "trash", off, run: () => void actions.remove(task) });
    }
    menuFor.current = { id: task.id, status: task.status, returnKey };
    menu({ items, x, y, returnKey, label: `Actions for ${task.id}`, agents: snapshot.agents });
  }

  /** A card that was acted on leaves its column: go to its neighbour, or the column's name. */
  function leaveAfter(card: HTMLElement, done: Promise<boolean>) {
    const column = card.closest<HTMLElement>(".column")!;
    const cards = [...column.querySelectorAll<HTMLElement>(".card-open")];
    const at = cards.indexOf(card);
    const next = (cards[at + 1] ?? cards[at - 1])?.dataset.key;
    void done.then((ok) => {
      if (!ok || (document.activeElement !== card && !focusLost())) return;
      if (!focusKey(next)) document.getElementById(`col-${column.dataset.col}`)?.focus();
    });
  }

  /** `a` and `r` on a card, off when the same buttons in the panel would be. */
  function cardAction(card: HTMLElement, task: Task, key: "a" | "r") {
    if (!canWrite || taskLock.isLocked(task.id)) return;
    if (task.status === "review" && key === "a") leaveAfter(card, actions.approve(task));
    else if (task.status === "review") shell.openTask(task.id, { tab: "result", mode: "sendBack" });
    else if ((task.status === "blocked" || task.status === "failed") && key === "r") leaveAfter(card, actions.requeue(task));
  }

  function cardKeys(event: KeyboardEvent<HTMLButtonElement>, task: Task) {
    const card = event.currentTarget;
    const key = actionKey(event.nativeEvent);
    if (key) {
      event.preventDefault();
      return cardAction(card, task, key);
    }
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      const box = card.getBoundingClientRect();
      return taskMenu(task, box.left + 24, box.top + 24, `card-${task.id}`);
    }
    if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      if (task.status === "queued" && canWrite) {
        void actions.move(task.id, placeForStep(ids, task.id, event.key === "ArrowUp" ? -1 : 1));
      }
      return;
    }
    if (!event.key.startsWith("Arrow") || event.altKey || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    const columns = [...document.querySelectorAll(".column")].map((c) => [...c.querySelectorAll<HTMLElement>(".card-open")]);
    let column = columns.findIndex((list) => list.includes(card));
    let row = columns[column]!.indexOf(card);
    if (event.key === "ArrowUp") row -= 1;
    if (event.key === "ArrowDown") row += 1;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const direction = event.key === "ArrowLeft" ? -1 : 1;
      let next = column + direction;
      while (columns[next] && !columns[next]!.length) next += direction;
      if (!columns[next]) return;
      column = next;
    }
    const list = columns[column]!;
    list[Math.max(0, Math.min(row, list.length - 1))]?.focus();
  }

  /** The card under the pointer's upper half decides where a drop goes. */
  const slotAt = (list: Element, y: number): string | null => {
    for (const card of list.querySelectorAll<HTMLElement>(".card")) {
      const box = card.getBoundingClientRect();
      if (y < box.top + box.height / 2) return card.dataset.id!;
    }
    return null;
  };

  function column(stage: Stage) {
    const all = inStage(snapshot.tasks, stage.statuses);
    const match = (t: Task) => matches(t, view.filter, view.search);
    const shown = all.filter(match);
    const cancelled = stage.id === "done" ? inStage(snapshot.tasks, ["cancelled"]).filter(match) : [];
    const isQueue = stage.id === "queued";
    const lastShown = shown.at(-1)?.id ?? null;
    // The line that shows where a drop lands is only drawn where it does something.
    const lands = isQueue && drag?.slot !== undefined && placeForDrop(queue, drag.id, drag.slot, lastShown) !== null;
    const card = (task: Task) => (
      <Card key={task.id} task={task} position={ids.indexOf(task.id) + 1}
        dropBefore={lands && drag?.slot === task.id}
        onOpen={() => shell.openTask(task.id)}
        onKeys={(e) => cardKeys(e, task)}
        onMenu={(x, y, key) => taskMenu(task, x, y, key)}
        onDragStart={(e) => {
          dragged.current = task.id;
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", task.id);
          // Changing the page inside dragstart can cancel the drag.
          setTimeout(() => { if (dragged.current) setDrag({ id: dragged.current }); });
        }}
        onDragEnd={endDrag} />
    );
    const drop = isQueue ? {
      onDragOver: (e: DragEvent<HTMLElement>) => {
        if (!dragged.current) return;
        e.preventDefault();
        const slot = slotAt(e.currentTarget, e.clientY);
        if (drag?.slot !== slot || drag.over) setDrag({ id: dragged.current, slot });
      },
      onDragLeave: (e: DragEvent<HTMLElement>) => {
        if (dragged.current && !e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag({ id: dragged.current });
      },
      onDrop: (e: DragEvent<HTMLElement>) => {
        e.preventDefault();
        const id = dragged.current;
        const slot = slotAt(e.currentTarget, e.clientY);
        endDrag();
        if (id) void actions.move(id, placeForDrop(queue, id, slot, lastShown));
      },
    } : {};
    return (
      <section key={stage.id} className={`column${stage.you ? " you" : ""}${stage.you && all.length ? " active" : ""}`}
        data-col={stage.id} aria-labelledby={`col-${stage.id}`} {...drop}>
        <h2 id={`col-${stage.id}`} tabIndex={-1}>
          <Icon name={stage.id} size={14} motion={stage.id === "running" ? (all.length && !shell.stale ? "loop" : undefined)
            : all.some((t) => motion.arrived(t.id)) ? "once" : undefined} />
          <span className="clip">{stage.label}</span>
          <span className={`count${stage.you && all.length ? " you" : ""}`}>{all.length}</span>
        </h2>
        <ul className={`cards${lands && drag?.slot === null ? " drop-end" : ""}`}>
          {!shown.length && <li className="col-empty">{all.length ? "No match" : stage.empty}</li>}
          {shown.map(card)}
          {cancelled.length > 0 && (
            <li className="more-row">
              <button type="button" className="link" data-key="cancelled" aria-expanded={view.cancelled}
                onClick={() => setView({ ...view, cancelled: !view.cancelled })}>
                {view.cancelled ? "Hide" : "Show"} {cancelled.length} cancelled
              </button>
            </li>
          )}
          {view.cancelled && cancelled.map(card)}
        </ul>
      </section>
    );
  }

  function chip(id: string) {
    const pressed = view.filter === id;
    const drop = id === "all" ? {} : {
      onDragOver: (e: DragEvent) => {
        if (!dragged.current) return;
        e.preventDefault();
        if (drag?.over !== id) setDrag({ id: dragged.current, over: id });
      },
      onDragLeave: () => { if (dragged.current) setDrag({ id: dragged.current }); },
      onDrop: (e: DragEvent) => {
        e.preventDefault();
        const task = snapshot.tasks.find((t) => t.id === dragged.current);
        endDrag();
        if (task) actions.assign(task, id);
      },
    };
    return (
      <button type="button" key={id} className={`chip${drag?.over === id ? " drop-over" : ""}`} data-key={`chip-${id}`}
        aria-pressed={pressed} onClick={() => setView({ ...view, filter: pressed || id === "all" ? "all" : id })} {...drop}>
        {id !== "all" && <Mark id={id} agents={snapshot.agents} size={16} />}
        {id === "all" && <Icon name="filter" size={13} />}
        {id === "all" ? "All" : id}
      </button>
    );
  }

  return (
    <div className={`screen${drag ? " is-dragging" : ""}`}>
      <div className="toolbar drag">
        <div>
          <h1>Board</h1>
          <p className="muted">
            {empty ? "No tasks yet." : `${plural(snapshot.tasks.length, "task")} in ${snapshot.project.name}`}
            <TimeSpent tasks={snapshot.tasks}>
              {({ seconds, runs }) => runs > 0 && <span className="time"> · {duration(seconds)} agent time</span>}
            </TimeSpent>
          </p>
        </div>
        <span className="grow" />
        <div className="search">
          <Icon name="search" size={15} />
          <input type="search" data-key="search" aria-label="Search tasks" placeholder="Search tasks  /" value={view.search}
            onChange={(e) => setView({ ...view, search: e.target.value })} />
        </div>
        <div className="chips" role="group" aria-label="Show one agent">{["all", ...agentIds].map(chip)}</div>
      </div>
      <BoardProgressBar tasks={snapshot.tasks} />
      <p id="board-help" className="board-help muted">
        <span className="help-idle"><Icon name="info" size={13} />Drag a queued task to change its order, or drop it on an agent above. Right-click for more. With keys: Alt and arrows move it, Shift F10 opens the menu.</span>
        <span className="help-drag"><Icon name="info" size={13} />Drop in Queued to set the order. Drop on an agent name to hand it over.</span>
      </p>
      {empty ? (
        <div className="blank">
          <span className="empty-emblem"><Brand size={30} /></span>
          <h2>No tasks yet</h2>
          <p className="muted">Give the architect a goal and it fills this board. You can also add one task yourself.</p>
          <div className="row">
            <button type="button" className="btn primary" data-key="go-goal" onClick={onGiveGoal}>
              <Icon name="send" />Give a goal
            </button>
            <button type="button" className="btn" data-key="blank-new" onClick={shell.newTask}>
              <Icon name="plus" />New task
            </button>
          </div>
        </div>
      ) : (
        <div className="columns">{STAGES.map(column)}</div>
      )}
    </div>
  );
}

export function focusColumn(stage: string): void {
  const column = document.querySelector(`.column[data-col="${stage}"]`);
  const target = column?.querySelector<HTMLElement>(".card-open") ?? column?.querySelector<HTMLElement>("h2");
  if (target) target.focus();
  else focusKey("nav-board");
}

interface CardProps {
  task: Task;
  position: number;
  dropBefore: boolean;
  onOpen: () => void;
  onKeys: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onMenu: (x: number, y: number, returnKey: string) => void;
  onDragStart: (event: DragEvent) => void;
  onDragEnd: () => void;
}

function Card(props: CardProps) {
  const { task } = props;
  const { snapshot, canWrite } = useShell();
  const motion = useMotion();
  const draggable = task.status === "queued" && canWrite;
  const stuck = task.status === "blocked" || task.status === "failed";
  return (
    <li className={`card ${task.status}${draggable ? " movable" : ""}${props.dropBefore ? " drop-before" : ""}${
      motion.arrived(task.id) === "review" ? " arrive" : ""}`}
      data-id={task.id} draggable={draggable} onDragStart={props.onDragStart} onDragEnd={props.onDragEnd}
      onContextMenu={(e) => {
        e.preventDefault();
        props.onMenu(e.clientX, e.clientY, `card-${task.id}`);
      }}>
      <button type="button" className="card-open" data-key={`card-${task.id}`} onClick={props.onOpen} onKeyDown={props.onKeys}
        aria-describedby={draggable ? "board-help" : undefined}
        aria-keyshortcuts={task.status === "review" ? "a r" : stuck ? "r" : undefined}>
        <span className="card-title">{task.title}</span>
        <span className="card-facts">
          <span className="card-id">{task.status === "queued" ? `${props.position}. ${task.id}` : task.id}</span>
          {(stuck || task.status === "cancelled") && <Pill status={task.status} />}
          {task.priority === 1 && <span className="priority" title="High priority"><Icon name="priority" size={13} />High</span>}
        </span>
        <span className="card-who"><Who id={task.to} agents={snapshot.agents} /><span className="muted effort"><Icon name={`effort-${task.effort}`} size={13} />{task.effort}</span></span>
        <CardNote task={task} />
      </button>
      <button type="button" className="card-more" data-key={`more-${task.id}`} aria-label={`More actions for ${task.id}`}
        aria-haspopup="menu" onClick={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          props.onMenu(box.left, box.bottom + 4, `more-${task.id}`);
        }}>
        <Icon name="more" size={14} />
      </button>
    </li>
  );
}

function FinishedNote({ task }: { task: Task }) {
  const now = useNow();
  const motion = useMotion();
  return (
    <span className="card-note">
      <Icon name={task.status} size={13} motion={motion.arrived(task.id) ? "once" : undefined} />{STATUS_WORDS[task.status]} {ago(task.finished ?? task.updated, now)}
    </span>
  );
}

function CardNote({ task }: { task: Task }) {
  const { snapshot, offInApp } = useShell();
  const motion = useMotion();
  if (task.status === "running") {
    return (
      <span className="card-note run card-progress">
        <TaskProgressBar task={task} compact showBars />
      </span>
    );
  }
  if (task.status === "queued") {
    const agent = snapshot.agents.find((a) => a.id === task.to);
    const bad = (text: string, icon: "warning" | "off" = "off") =>
      <span className="card-note bad"><Icon name={icon} size={13} />{text}</span>;
    if (task.to !== "any" && !agent) return bad(`There is no agent ${task.to}`, "warning");
    if (agent && offInApp(agent)) return bad("Off in this app");
    if (agent && !agent.enabled) return bad(`${task.to} is turned off`);
    const waits = waitingOn(task, snapshot.tasks);
    return waits.length
      ? <span className="card-note"><Icon name="lock" size={13} />Waits for {waits.map((w) => w.id).join(", ")}</span>
      : <span className="card-note"><Icon name="queued" size={13} />Ready to start</span>;
  }
  if (task.status === "blocked" || task.status === "failed") {
    return <span className="card-note bad"><span className="clamp2">{stuckReason(task)}</span></span>;
  }
  if (task.status === "review") {
    return (
      <span className="card-note turn">
        <Icon name="review" size={13} motion={motion.arrived(task.id) ? "once" : undefined} />Waiting for you
      </span>
    );
  }
  return <FinishedNote task={task} />;
}
