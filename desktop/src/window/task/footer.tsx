// The buttons under the task panel. Only what makes sense in the task's state.
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { Task } from "../../shared/types.ts";
import { useActions } from "../actions.tsx";
import { Icon, KeyCap } from "../components/icons.tsx";
import type { IconName } from "../components/icons.tsx";
import { useOverlays } from "../components/overlays.tsx";
import { OFFLINE_MESSAGE, runTaskAction, useTaskLock, useTaskLocked } from "../components/task-lock.ts";
import { useDraft, useShell } from "../context.ts";
import type { DrawerMode } from "../context.ts";
import { plainError } from "../lib/errors.ts";
import { needsYou } from "../lib/tasks.ts";
import { NEXT_NOTE } from "./conversation.tsx";
import { editKey } from "./panels.tsx";

export function Footer({ task, mode }: { task: Task; mode: DrawerMode }) {
  const shell = useShell();
  const actions = useActions();
  const locked = useTaskLocked(task.id);
  const off = !shell.canWrite || locked;
  const view = () => shell.setOpen({ id: task.id, tab: "brief", mode: "view" });
  const offHint = !shell.canWrite ? <p className="hint">{OFFLINE_MESSAGE}</p> : null;

  if (mode === "sendBack") return <SendBack task={task} />;

  if (mode === "edit") {
    return (
      <div className="drawer-foot">
        {offHint}
        <div className="row end">
          <button type="button" className="btn big" data-key="edit-cancel" onClick={() => {
            shell.drafts.delete(editKey(task.id));
            view();
          }}>Cancel</button>
          <button type="submit" form="edit-form" className="btn primary big" data-key="edit-save"
            disabled={off || task.status === "running"}><Icon name="check" size={14} />Save</button>
        </div>
      </div>
    );
  }

  // `shortcut` is also how the panel's key finds the button to press.
  const button = (key: string, label: string, icon: IconName, cls: string, run: () => void, shortcut?: "a" | "r") => (
    <button type="button" key={key} className={`btn ${cls}`} data-key={key} disabled={off} aria-keyshortcuts={shortcut}
      onClick={run}>
      <Icon name={icon} size={14} />{label}{shortcut && <KeyCap>{shortcut.toUpperCase()}</KeyCap>}
    </button>
  );
  const edit = button("act-edit", "Edit", "edit", "", () => {
    shell.setOpen({ id: task.id, tab: "brief", mode: "edit" });
    setTimeout(() => document.getElementById("edit-title")?.focus());
  });
  const cancel = button("act-cancel", "Cancel task", "cancelled", "danger", () => actions.askStop(task));
  const requeue = (cls: string, shortcut?: "r") =>
    button("act-requeue", "Queue again", "retry", cls, () => void actions.requeue(task), shortcut);
  // Opens the message box at the end of the conversation.
  const goOn = (cls: string) => button("act-continue", "Continue", "continue", cls, () => {
    shell.setOpen({ id: task.id, tab: "history", mode: "view" });
    setTimeout(() => document.getElementById(NEXT_NOTE)?.focus());
  });
  let left;
  let right;
  if (task.status === "review") {
    left = edit;
    right = [
      button("act-back", "Send back", "sentback", "big", () => {
        shell.setOpen({ id: task.id, tab: "result", mode: "sendBack" });
        setTimeout(() => document.getElementById("note")?.focus());
      }, "r"),
      button("act-approve", "Approve", "approved", "primary big", () => void actions.approve(task), "a"),
    ];
  } else if (task.status === "running") {
    right = button("act-stop", "Stop", "stop", "danger big", () => actions.askStop(task));
  } else if (task.status === "queued") {
    left = cancel;
    right = edit;
  } else if (task.status === "blocked" || task.status === "failed") {
    left = cancel;
    right = [task.status === "failed" && goOn("big"), edit, requeue("primary big", "r")];
  } else {
    left = button("act-remove", "Remove", "trash", "danger", () => void actions.remove(task));
    right = [goOn(""), edit, requeue("")];
  }
  const next = ["queued", "done", "cancelled"].includes(task.status)
    ? needsYou(shell.snapshot.tasks).find((t) => t.id !== task.id)
    : undefined;

  return (
    <div className="drawer-foot">
      {next && (
        <button type="button" className="next" data-key="next" onClick={() => shell.openTask(next.id)}>
          <span className="muted">Next for you</span>
          <span className="clip grow">{next.id} {next.title}</span>
          <Icon name="arrow" size={14} />
        </button>
      )}
      {offHint}
      <div className="row">{left}<span className="grow" />{right}</div>
    </div>
  );
}

function SendBack({ task }: { task: Task }) {
  const shell = useShell();
  const { toast } = useOverlays();
  const taskLock = useTaskLock();
  const locked = useTaskLocked(task.id);
  const [expected] = useState(task.status);
  const [note, setNote, clear] = useDraft(`back ${task.id}`, () => "");
  const [error, setError] = useState("");
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const close = () => {
    shell.setOpen({ id: task.id, tab: "result", mode: "view" });
    document.getElementById("drawer-title")?.focus();
  };

  async function send(event: FormEvent) {
    event.preventDefault();
    if (!shell.canWrite) {
      setError(OFFLINE_MESSAGE);
      return;
    }
    const text = note.trim();
    if (!text) return;
    const outcome = await runTaskAction(
      task.id,
      shell.canWrite,
      taskLock,
      () => shell.bridge.actions.sendBack(task.id, expected, text),
    );
    if (outcome.kind === "offline") {
      if (mounted.current) setError(OFFLINE_MESSAGE);
      else toast(OFFLINE_MESSAGE, { bad: true });
      return;
    }
    if (outcome.kind === "locked") return;
    if (outcome.kind === "failed") {
      const message = plainError(outcome.result);
      if (mounted.current) setError(message);
      else toast(message, { bad: true });
      return;
    }
    clear();
    toast(`Sent back ${task.id}. It is in the queue again.`, { icon: "sentback" });
    if (mounted.current) close();
  }

  return (
    <form className="drawer-foot send-back" onSubmit={send}>
      <div className="field">
        <label htmlFor="note">What should {task.to} change?</label>
        <textarea id="note" data-key="note" rows={3} value={note} aria-describedby="note-hint"
          placeholder="For example: show the card error under the field, not at the top"
          onChange={(e) => { setNote(e.target.value); setError(""); }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              if (!shell.canWrite) setError(OFFLINE_MESSAGE);
              else if (note.trim() && !locked) e.currentTarget.form!.requestSubmit();
            }
          }} />
        <span id="note-hint" className="hint">A note is needed. {document.documentElement.dataset.platform === "darwin" ? "Command" : "Ctrl"} and Return sends it.</span>
        {!shell.canWrite && !error && <span className="hint">{OFFLINE_MESSAGE}</span>}
        {error && <span className="error" role="alert">{error}</span>}
      </div>
      <div className="row end">
        <button type="button" className="btn" data-key="note-cancel" onClick={() => { clear(); close(); }}>Cancel</button>
        <button type="submit" className="btn primary" data-key="note-send" disabled={!note.trim() || !shell.canWrite || locked}>
          <Icon name="sentback" size={14} />Send back
        </button>
      </div>
    </form>
  );
}
