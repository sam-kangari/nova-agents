// The New task sheet. What was typed stays until it is added or cancelled.
import { useState } from "react";
import type { FormEvent, ReactElement } from "react";
import type { Effort } from "../../shared/types.ts";
import { focusSoon } from "../components/focus.ts";
import { Icon, Mark } from "../components/icons.tsx";
import { Modal, useOverlays } from "../components/overlays.tsx";
import { useCalls, useDraft, useShell } from "../context.ts";
import { plainError } from "../lib/errors.ts";
import { capital, splitList } from "../lib/format.ts";

interface Draft {
  title: string;
  body: string;
  to: string;
  effort: Effort;
  priority: "1" | "2" | "3";
  files: string;
  cwd: string;
  accept: string;
  dep: string;
  more: boolean;
  tried: boolean;
}

const blank = (): Draft => ({
  title: "", body: "", to: "any", effort: "medium", priority: "2", files: "", cwd: "", accept: "", dep: "",
  more: false, tried: false,
});

const EFFORTS: [Effort, string][] = [["low", "Quick and cheap"], ["medium", "Normal work"], ["high", "Slow and careful"]];

export function NewTaskSheet({ onClose }: { onClose: () => void }) {
  const shell = useShell();
  const { snapshot } = shell;
  const { toast } = useOverlays();
  const call = useCalls();
  const [draft, setDraft, clear] = useDraft("new task", blank);
  const [error, setError] = useState("");
  const set = <K extends keyof Draft>(name: K, value: Draft[K]) => {
    setDraft({ ...draft, [name]: value });
    setError("");
  };
  const agents = snapshot.agents.filter((a) => a.enabled && !shell.offInApp(a));
  // The chosen agent may have been turned off since.
  const to = agents.some((a) => a.id === draft.to) ? draft.to : "any";
  const agent = snapshot.agents.find((a) => a.id === to);
  const open = snapshot.tasks.filter((t) => t.status !== "done" && t.status !== "cancelled");
  const dep = open.some((t) => t.id === draft.dep) ? draft.dep : "";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft.title.trim() || !draft.body.trim()) {
      set("tried", true);
      document.getElementById(draft.title.trim() ? "new-body" : "new-title")?.focus();
      return;
    }
    const result = await call("add", () => shell.bridge.actions.add({
      title: draft.title.trim(), body: draft.body.trim(), to, effort: draft.effort,
      priority: Number(draft.priority) as 1 | 2 | 3, files: splitList(draft.files), cwd: draft.cwd.trim(),
      accept: draft.accept.trim(), deps: dep ? [dep] : [],
    }));
    if (!result) return;
    if (!result.ok) return setError(plainError(result));
    const id = /T-\d+/.exec(result.stdout)?.[0];
    clear();
    onClose();
    shell.go("board");
    if (!id) return toast("Task added");
    focusSoon(`card-${id}`);
    toast(`Added ${id}`, { action: { label: "Open", run: () => shell.openTask(id) } });
  }

  const need = (name: "title" | "body", label: string, hint: string, control: (props: object) => ReactElement) => {
    const bad = draft.tried && !draft[name].trim();
    return (
      <div className="field">
        <label htmlFor={`new-${name}`}>{label}</label>
        <span className="hint" id={`new-${name}-hint`}>{hint}</span>
        {control({
          id: `new-${name}`, "data-key": `new-${name}`, value: draft[name], "aria-invalid": bad, "aria-required": true,
          "aria-describedby": `new-${name}-hint${bad ? ` new-${name}-error` : ""}`,
          onChange: (e: { target: { value: string } }) => set(name, e.target.value),
        })}
        {bad && <span className="error" id={`new-${name}-error`}>Please fill this in.</span>}
      </div>
    );
  };

  return (
    <Modal className="sheet" labelledBy="sheet-title" initialFocus="#new-title" onClose={onClose}>
      <form className="sheet-form" onSubmit={submit} noValidate>
        <div className="dialog-head">
          <div className="grow">
            <h2 id="sheet-title">New task</h2>
            <p className="muted">One clear piece of work for one agent.</p>
          </div>
          <button type="button" className="btn quiet icon" data-key="sheet-close" aria-label="Close" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <div className="dialog-body new-form">
          {need("title", "Title", "A short name for the work.", (p) => <input type="text" autoComplete="off" {...p} />)}
          {need("body", "What to do", 'Say it like you would to a teammate. Add what "finished" looks like.',
            (p) => <textarea rows={4} {...p} />)}
          <fieldset>
            <legend>Agent</legend>
            <div className="choices">
              {[...agents.map((a) => a.id), "any"].map((id) => (
                <label className="choice" key={id}>
                  <input type="radio" name="to" data-key={`to-${id}`} checked={to === id} onChange={() => set("to", id)} />
                  <span className="choice-box">
                    <Mark id={id} agents={snapshot.agents} size={22} />
                    <span>{id === "any" ? "Any free" : id}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend>Effort</legend>
            <div className="choices">
              {EFFORTS.map(([level, says]) => (
                <label className="choice" key={level}>
                  <input type="radio" name="effort" data-key={`effort-new-${level}`} checked={draft.effort === level}
                    onChange={() => set("effort", level)} />
                  <span className="choice-box">
                    <Icon name={`effort-${level}`} />
                    <span><strong>{capital(level)}</strong><span className="hint block">{says}</span></span>
                  </span>
                </label>
              ))}
            </div>
            <p className="hint">
              {agent ? `Uses model ${agent.models[draft.effort].model ?? "of the tool's own choice"}` : "The model depends on which agent takes it."}
            </p>
          </fieldset>
          <details open={draft.more} onToggle={(e) => {
            const more = e.currentTarget.open;
            if (more !== draft.more) set("more", more);
          }}>
            <summary data-key="new-more">More options</summary>
            <div className="more-grid">
              <div className="field"><label htmlFor="new-priority">Priority</label>
                <select id="new-priority" data-key="new-priority" value={draft.priority}
                  onChange={(e) => set("priority", e.target.value as Draft["priority"])}>
                  <option value="1">High</option><option value="2">Normal</option><option value="3">Low</option>
                </select></div>
              <div className="field"><label htmlFor="new-dep">Start after</label>
                <select id="new-dep" data-key="new-dep" value={dep} onChange={(e) => set("dep", e.target.value)}>
                  <option value="">Nothing, start when free</option>
                  {open.map((t) => <option key={t.id} value={t.id}>{t.id} {t.title}</option>)}
                </select></div>
              <div className="field"><label htmlFor="new-files">Files it may change</label>
                <input id="new-files" type="text" data-key="new-files" placeholder="web/checkout/**" value={draft.files}
                  onChange={(e) => set("files", e.target.value)} /></div>
              <div className="field"><label htmlFor="new-cwd">Folder to work in</label>
                <input id="new-cwd" type="text" data-key="new-cwd" placeholder="project root" value={draft.cwd}
                  onChange={(e) => set("cwd", e.target.value)} /></div>
              <div className="field wide"><label htmlFor="new-accept">Done when</label>
                <input id="new-accept" type="text" data-key="new-accept" placeholder="npm test passes" value={draft.accept}
                  onChange={(e) => set("accept", e.target.value)} /></div>
            </div>
          </details>
          {error && <p className="error wrap" role="alert">{error}</p>}
          {!shell.canWrite && <p className="hint">Adding is off while the connection is lost.</p>}
        </div>
        <div className="dialog-foot">
          <button type="button" className="btn" data-key="new-cancel" onClick={() => { clear(); onClose(); }}>Cancel</button>
          <button type="submit" className="btn primary" data-key="new-add" disabled={!shell.canWrite}>
            <Icon name="plus" size={14} />Add task
          </button>
        </div>
      </form>
    </Modal>
  );
}
