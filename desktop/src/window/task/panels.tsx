// What each tab of the task panel shows. All task text is shown as text.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, RefObject } from "react";
import type { Task, TaskChanges, TaskChangesView } from "../../shared/types.ts";
import { useNow } from "../components/hooks.ts";
import { Icon } from "../components/icons.tsx";
import type { IconName } from "../components/icons.tsx";
import { useOverlays } from "../components/overlays.tsx";
import { useCalls, useDraft, useShell } from "../context.ts";
import { agentName } from "../lib/agents.ts";
import { parseDiff } from "../lib/diff.ts";
import type { DiffFile } from "../lib/diff.ts";
import { plainError } from "../lib/errors.ts";
import { ago, plural, splitList } from "../lib/format.ts";
import { historyOf } from "../lib/history.ts";
import { keepSame, lineKind, newestLines, waitFor } from "../lib/log.ts";
import { parseResult } from "../lib/result.ts";

function Empty({ icon, children }: { icon: IconName; children: string }) {
  return <p className="empty-note"><Icon name={icon} size={18} />{children}</p>;
}

export function BriefPanel({ task, editing }: { task: Task; editing: boolean }) {
  const now = useNow();
  if (editing) return <EditForm task={task} />;
  const notes = task.notes.filter((n) => n.text.startsWith("CHANGES REQUESTED:"));
  return (
    <>
      {notes.map((n) => (
        <div className="note" key={n.ts}>
          <strong>Sent back by {n.from === "user" ? "you" : n.from}, {ago(n.ts, now)}</strong>
          <p className="wrap pre">{n.text.slice("CHANGES REQUESTED:".length).trim()}</p>
        </div>
      ))}
      {task.body ? <p className="body wrap pre">{task.body}</p> : <Empty icon="edit">No description.</Empty>}
      <dl className="facts">
        <dt>Done when</dt><dd className="wrap">{task.accept || "Not set"}</dd>
        <dt>Files</dt><dd className="wrap mono">{task.files.length ? task.files.join(", ") : "Not set"}</dd>
        <dt>Folder</dt><dd className="wrap mono">{task.cwd || "project root"}</dd>
        <dt>Priority</dt><dd>{["", "High", "Normal", "Low"][task.priority]}</dd>
        <dt>Added by</dt><dd>{task.from === "user" ? "you" : task.from}</dd>
      </dl>
    </>
  );
}

interface EditDraft {
  title: string;
  body: string;
  to: string;
  accept: string;
  files: string;
}

const draftOf = (task: Task): EditDraft => ({
  title: task.title, body: task.body, to: task.to, accept: task.accept, files: task.files.join(", "),
});

export const editKey = (id: string) => `edit ${id}`;

function EditForm({ task }: { task: Task }) {
  const shell = useShell();
  const { toast } = useOverlays();
  const call = useCalls();
  // `base` is the task as it was when editing began: only what the user changed is saved.
  const [draft, setDraft, clear] = useDraft(editKey(task.id), () => ({ base: draftOf(task), now: draftOf(task) }));
  const [error, setError] = useState("");
  const now = draft.now;
  const set = (name: keyof EditDraft, value: string) => {
    setDraft({ ...draft, now: { ...now, [name]: value } });
    setError("");
  };
  const done = () => {
    clear();
    shell.setOpen({ id: task.id, tab: "brief", mode: "view" });
    document.getElementById("drawer-title")?.focus();
  };

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!now.title.trim() || !now.body.trim()) return setError('Title and "What to do" cannot be empty.');
    const base = draft.base;
    const changes: TaskChanges = {};
    if (now.title.trim() !== base.title) changes.title = now.title.trim();
    if (now.body !== base.body) changes.body = now.body;
    if (now.to !== base.to) changes.to = now.to;
    if (now.accept !== base.accept) changes.accept = now.accept;
    if (now.files !== base.files) changes.files = splitList(now.files);
    if (!Object.keys(changes).length) return done();
    const result = await call("edit", () => shell.bridge.actions.edit(task.id, changes));
    if (!result) return;
    if (!result.ok) return setError(plainError(result));
    toast(`Saved ${task.id}`);
    done();
  }

  const agents = shell.snapshot.agents.filter((a) => (a.enabled && !shell.offInApp(a)) || a.id === now.to);
  return (
    <form className="edit" id="edit-form" onSubmit={save} noValidate>
      {task.status === "running" && (
        <p className="error" role="alert">An agent just started this task. Stop it to save your changes. Your text stays here.</p>
      )}
      <div className="field"><label htmlFor="edit-title">Title</label>
        <input id="edit-title" type="text" data-key="edit-title" value={now.title} onChange={(e) => set("title", e.target.value)} /></div>
      <div className="field"><label htmlFor="edit-body">What to do</label>
        <textarea id="edit-body" data-key="edit-body" rows={8} value={now.body} onChange={(e) => set("body", e.target.value)} /></div>
      <div className="field"><label htmlFor="edit-to">Agent</label>
        <select id="edit-to" data-key="edit-to" value={now.to} onChange={(e) => set("to", e.target.value)}>
          {agents.map((a) => <option key={a.id} value={a.id}>{a.id}</option>)}
          {now.to !== "any" && !agents.some((a) => a.id === now.to) && <option value={now.to}>{now.to}</option>}
          <option value="any">{agentName("any")}</option>
        </select></div>
      <div className="field"><label htmlFor="edit-accept">Done when</label>
        <input id="edit-accept" type="text" data-key="edit-accept" value={now.accept} onChange={(e) => set("accept", e.target.value)} /></div>
      <div className="field"><label htmlFor="edit-files">Files, with commas between</label>
        <input id="edit-files" type="text" data-key="edit-files" value={now.files} onChange={(e) => set("files", e.target.value)} /></div>
      {error && <p className="error" role="alert">{error}</p>}
    </form>
  );
}

/**
 * Reads something about a task, again at most every 2 seconds while it runs and
 * the window is visible. A change of `stamp` reads once more.
 */
function usePolled<T>(read: () => Promise<T>, running: boolean, stamp: string) {
  const [value, setValue] = useState<{ data: T } | { problem: string } | null>(null);
  const last = useRef(0);
  const latest = useRef(read);
  latest.current = read;

  useEffect(() => {
    let gone = false;
    let reading = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const plan = () => {
      clearTimeout(timer);
      if (!document.hidden && !gone && !reading) timer = setTimeout(load, waitFor(last.current, Date.now()));
    };
    const load = async () => {
      reading = true;
      last.current = Date.now();
      try {
        const data = await latest.current();
        if (!gone) {
          setValue((old) => {
            const before = old && "data" in old ? old.data : null;
            const kept = keepSame(before as object | null, data as object) as T;
            return old && kept === before ? old : { data: kept };
          });
        }
      } catch (error) {
        if (!gone) setValue({ problem: (error as Error).message });
      }
      reading = false;
      if (running) plan();
    };
    const visible = () => plan();
    document.addEventListener("visibilitychange", visible);
    plan();
    return () => {
      gone = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [running, stamp]);
  return value;
}

export function LogPanel({ task, scroller }: { task: Task; scroller: RefObject<HTMLDivElement | null> }) {
  const { bridge } = useShell();
  const log = usePolled(() => bridge.task.log(task.id), task.status === "running", `${task.status} ${task.updated}`);
  const atEnd = useRef(true);

  useEffect(() => {
    const element = scroller.current!;
    const remember = () => { atEnd.current = element.scrollHeight - element.clientHeight - element.scrollTop < 40; };
    element.addEventListener("scroll", remember);
    return () => element.removeEventListener("scroll", remember);
  }, []);
  // New lines pull the view along only while the reader is at the end.
  useLayoutEffect(() => {
    // Not set yet on the first draw: the parent's ref is attached after this runs.
    const element = scroller.current;
    if (element && atEnd.current) element.scrollTop = element.scrollHeight;
  }, [log]);

  const text = log && "data" in log ? log.data.text : "";
  const { lines, earlier } = useMemo(() => newestLines(text), [text]);
  // Numbered from the start of the text, so a line keeps its element as the window slides.
  const rows = useMemo(
    () => lines.map((line, i) => <li key={earlier + i} className={lineKind(line)}>{line || " "}</li>),
    [lines, earlier],
  );

  if (!log) return <Empty icon="terminal">Reading the log...</Empty>;
  if ("problem" in log) return <Empty icon="failed">{`The log could not be read: ${log.problem}`}</Empty>;
  if (!lines.length) {
    return <Empty icon="terminal">{task.status === "running"
      ? "No output yet. It shows here as the agent works."
      : "No log for this task. It shows here while the task runs."}</Empty>;
  }
  return (
    <>
      {(log.data.truncated || earlier > 0) && (
        <p className="hint">This log is long. Earlier lines are left out and only the newest are shown.</p>
      )}
      <ol className="log" aria-label="Live log">{rows}</ol>
    </>
  );
}

export function ChangesPanel({ task }: { task: Task }) {
  const { bridge } = useShell();
  const view = usePolled<TaskChangesView>(() => bridge.task.changes(task.id), task.status === "running",
    `${task.status} ${task.updated}`);
  const text = view && "data" in view ? view.data.diff : "";
  const parsed = useMemo(() => parseDiff(text), [text]);
  const boxes = useMemo(() => parsed.files.map((file, i) => <DiffBox key={`${i} ${file.path}`} file={file} />), [parsed]);
  const guess = (
    <p className="guess">
      <Icon name="failed" />
      <span><strong>This is a best guess. </strong>It shows the uncommitted changes in the files this task lists. All agents
        share one folder, so some lines may come from another task.</span>
    </p>
  );
  if (!view) return <>{guess}<Empty icon="edit">Looking for changes...</Empty></>;
  if ("problem" in view) return <>{guess}<Empty icon="failed">{`The changes could not be read: ${view.problem}`}</Empty></>;
  const { truncated, problem } = view.data;
  if (problem) return <>{guess}<Empty icon="edit">{problem}</Empty></>;
  if (!parsed.files.length) {
    return <>{guess}<Empty icon="edit">{task.files.length
      ? `No changes to show in ${task.files.join(", ")}.`
      : "No changes to show."}</Empty></>;
  }
  return (
    <>
      {guess}
      {(truncated || parsed.hidden > 0) && (
        <p className="hint">
          These changes are long. Only the first part is shown.
          {parsed.hiddenFiles > 0 && ` ${truncated ? "At least " : ""}${plural(parsed.hiddenFiles, "more file is", "more files are")} not shown.`}
        </p>
      )}
      {boxes}
    </>
  );
}

function DiffBox({ file }: { file: DiffFile }) {
  return (
    <div className="diff">
      <div className="diff-head">
        <span className="mono wrap grow">{file.path || "Changes"}</span>
        <span className="good">+{file.added} added</span>
        <span className="bad">−{file.removed} removed</span>
      </div>
      <ol tabIndex={0} aria-label={`Changes in ${file.path}`}>
        {file.lines.map((line, at) => (
          <li key={at} className={line.kind}>
            <span className="sign" aria-hidden="true">{line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}</span>
            {(line.kind === "add" || line.kind === "del") && <span className="sr">{line.kind === "add" ? "Added: " : "Removed: "}</span>}
            <code>{line.text}</code>
          </li>
        ))}
      </ol>
    </div>
  );
}

const RESULT_NAMES: Record<string, string> = {
  Status: "Agent says", Verify: "Checks it ran", "Notes for architect": "Notes",
};

export function ResultPanel({ task }: { task: Task }) {
  if (!task.result) return <Empty icon="queued">No result yet. The agent writes one when it finishes.</Empty>;
  const parsed = parseResult(task.result);
  if (!parsed) return <p className="body wrap pre">{task.result}</p>;
  return (
    <>
      <dl className="result">
        {parsed.parts.map((part, i) => (
          <div key={i} style={{ display: "contents" }}>
            <dt>{RESULT_NAMES[part.name] ?? part.name}</dt>
            <dd className={`wrap${part.name === "Files changed" || part.name === "Verify" ? " mono" : ""}`}>
              {part.name === "Verify" && <p className="hint">As the agent reported it. The app did not check this.</p>}
              {part.lines.map((line, at) => <p key={at}>{line}</p>)}
            </dd>
          </div>
        ))}
      </dl>
      {parsed.before && (
        <div className="preamble">
          <p className="hint">The agent also wrote</p>
          <p className="body wrap pre">{parsed.before}</p>
        </div>
      )}
    </>
  );
}

export function HistoryPanel({ task }: { task: Task }) {
  const { snapshot } = useShell();
  const now = useNow();
  return (
    <>
      <ol className="history">
        {historyOf(task, snapshot.events).map((item, i) => (
          <li key={i}>
            <span className="muted when">{ago(item.ts, now)}</span>
            <span className="wrap">{item.text}</span>
          </li>
        ))}
      </ol>
      {task.attempts > 1 && <p className="hint">{plural(task.attempts, "attempt")} so far.</p>}
    </>
  );
}
