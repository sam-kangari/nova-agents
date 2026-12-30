// Agents and models: who is on, which model each uses, and adding local models.
import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import type { Agent, Effort, NewAgent, Provider } from "../../shared/types.ts";
import { useActions } from "../actions.tsx";
import { focusSoon } from "../components/focus.ts";
import { Icon, Mark } from "../components/icons.tsx";
import { ModelPicker } from "../components/model-picker.tsx";
import { useOverlays } from "../components/overlays.tsx";
import { useCalls, useDraft, useShell } from "../context.ts";
import { isClaudeWorker, MAX_AGENTS, modelsFor, newAgentProblems, OFF_IN_APP } from "../lib/agents.ts";
import { plainError } from "../lib/errors.ts";
import { capital } from "../lib/format.ts";
import { LocalMatchPanel } from "./local-match.tsx";

const LEVELS: Effort[] = ["low", "medium", "high"];
const RUNTIMES: Record<NewAgent["type"], string> = { ollama: "Ollama", lmstudio: "LM Studio" };

export function AgentsScreen() {
  const shell = useShell();
  const { snapshot, bridge, canWrite, drafts } = shell;
  const actions = useActions();
  const [local, setLocal] = useState<string[]>([]);
  const [adding, setAdding] = useDraft("agent form open", () => false);
  const [finding, setFinding] = useDraft("model finder open", () => false);
  const full = snapshot.agents.length >= MAX_AGENTS;

  // The form and the finder take turns at the top of the page.
  const showForm = (open: boolean) => {
    setAdding(open);
    if (open) setFinding(false);
  };
  const showFinder = (open: boolean) => {
    setFinding(open);
    if (open) setAdding(false);
    else focusSoon("find-model");
  };
  const use = (model: string) => {
    const draft = drafts.get("agent") as { id: string } | undefined;
    drafts.set("agent", { id: draft?.id ?? "", type: "ollama", model, tried: false });
    showForm(true);
  };

  // Asked again each time the screen or the form opens: models get installed.
  useEffect(() => {
    bridge.tools.localModels().then(setLocal, () => setLocal([]));
  }, [adding]);

  return (
    <div className="screen">
      <div className="toolbar drag agents-toolbar">
        <div>
          <h1>Agents and models</h1>
          <p className="muted">Turn agents on or off, and pick the model for each effort level.</p>
        </div>
        <div className="agents-actions">
          {full && <span className="hint">8 agents is the most.</span>}
          <button type="button" className="btn" data-key="find-model" aria-expanded={finding}
            onClick={() => showFinder(!finding)}>
            <Icon name="search" size={14} />Find a model for this computer
          </button>
          <button type="button" className={`btn${adding || finding ? "" : " primary"}`} data-key="add-local" aria-expanded={adding} disabled={!canWrite || full}
            onClick={() => showForm(!adding)}>
            <Icon name="plus" size={14} />Add local model
          </button>
        </div>
      </div>
      <div className="agents-page">
        {finding && <LocalMatchPanel onUse={use} onClose={() => showFinder(false)} />}
        {adding && !full && <AddAgent local={local} onDone={() => setAdding(false)} onFind={() => showFinder(true)} />}
        <div className="agent-row arch-row">
          <div className="agent-row-head">
            <span className="arch-mark"><Icon name="architect" size={18} /></span>
            <div className="grow">
              <h2>Architect</h2>
              <p className="hint">Plans the work and checks it. A change counts the next time it starts.</p>
            </div>
            <label className="row">Runs
              <select data-key="architect" value={snapshot.architect.provider} disabled={!canWrite} onChange={(e) =>
                void actions.change("architect",
                  () => bridge.actions.setArchitect({ provider: e.target.value as Provider }),
                  `The architect is ${e.target.value} the next time it starts`)}>
                {(["claude", "codex", "gemini"] as const).map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </label>
          </div>
        </div>
        <ul className="agent-rows">
          {snapshot.agents.map((agent) => <AgentRow key={agent.id} agent={agent} local={local} />)}
        </ul>
        <p className="hint with-icon"><Icon name="info" size={13} />A model change counts from the next task.</p>
      </div>
    </div>
  );
}

function describe(agent: Agent): string {
  if (agent.type === "ollama" || agent.type === "lmstudio") return `Runs on this computer with ${RUNTIMES[agent.type]}`;
  if (agent.type === "custom") return `Runs your own command: ${agent.command}`;
  return `${capital(agent.role)}, uses the ${agent.bin} tool`;
}

function AgentRow({ agent, local }: { agent: Agent; local: string[] }) {
  const shell = useShell();
  const { snapshot, bridge, canWrite } = shell;
  const actions = useActions();
  const { confirm } = useOverlays();
  const busy = snapshot.tasks.some((t) => t.status === "running" && t.to === agent.id);
  const held = snapshot.tasks.some((t) => t.to === agent.id && ["queued", "blocked", "running"].includes(t.status));
  const excluded = shell.offInApp(agent) && isClaudeWorker(agent);
  const options = modelsFor(snapshot, agent.type, local);

  const toggle = () => {
    const on = !agent.enabled;
    void actions.change(`enable ${agent.id}`, () => bridge.actions.setAgentEnabled(agent.id, on),
      `${agent.id}${on ? " is on" : busy ? " stops after its task" : " is off"}`);
  };
  const remove = () => confirm({
    title: `Remove ${agent.id}?`,
    text: "The agent leaves the team. The model stays installed on this computer.",
    actions: [
      { label: "Keep agent" },
      {
        label: "Remove agent",
        cls: "danger solid",
        run: () => void actions.change(`remove ${agent.id}`, () => bridge.actions.removeAgent(agent.id), `Removed ${agent.id}`)
          .then((ok) => { if (ok) focusSoon("add-local"); }),
      },
    ],
  });

  return (
    <li className={`agent-row${agent.enabled ? "" : " is-off"}`}>
      <div className="agent-row-head">
        <Mark id={agent.id} agents={snapshot.agents} size={30} />
        <div className="grow">
          <h2>{agent.id}</h2>
          <p className="hint clip" title={describe(agent)}>
            {describe(agent)}
            {busy && !agent.enabled ? ". Finishes its task, then stops." : busy ? ". Working now." : ""}
          </p>
        </div>
        {!agent.builtin && (
          <button type="button" className="btn quiet danger" data-key={`remove-${agent.id}`} disabled={!canWrite || held}
            title={held ? "It still has tasks. Give them to another agent first." : undefined} onClick={remove}>
            <Icon name="trash" size={14} />Remove<span className="sr"> {agent.id}</span>
          </button>
        )}
        {/* An excluded agent reads as off: turning it on would change nothing here. */}
        <button type="button" className="switch" role="switch" aria-checked={agent.enabled && !excluded}
          aria-label={`${agent.id} on`} aria-describedby={excluded ? `off-${agent.id}` : undefined}
          data-key={`switch-${agent.id}`} disabled={!canWrite || excluded} onClick={toggle}>
          <span className="track" aria-hidden="true" />
          <span aria-hidden="true">{agent.enabled && !excluded ? "On" : "Off"}</span>
        </button>
      </div>
      {excluded && <p className="agent-row-note" id={`off-${agent.id}`}>{OFF_IN_APP}</p>}
      <div className="models">
        {LEVELS.map((level) => {
          const cell = agent.models[level];
          const id = `model-${agent.id}-${level}`;
          return (
            <div className="field" key={level}>
              <div className="row">
                <Icon name={`effort-${level}`} size={13} />
                <label htmlFor={id}>{capital(level)} effort<span className="sr"> model for {agent.id}</span></label>
                <span className="grow" />
                {agent.builtin && cell.source === "settings" && (
                  <button type="button" className="link small" data-key={`reset-${id}`} disabled={!canWrite}
                    onClick={() => void actions.change(id, () => bridge.actions.setModel(agent.id, level, { reset: true }),
                      `${agent.id} ${level} is back to the default`)}>
                    Reset<span className="sr"> {level} for {agent.id}</span>
                  </button>
                )}
              </div>
              <ModelPicker id={id} dataKey={id} value={cell.model ?? ""} options={options} disabled={!canWrite}
                onCommit={(model) =>
                  actions.change(id, () => bridge.actions.setModel(agent.id, level, { model }), `Saved model for ${agent.id}`)} />
            </div>
          );
        })}
      </div>
    </li>
  );
}

function AddAgent({ local, onDone, onFind }: { local: string[]; onDone: () => void; onFind: () => void }) {
  const shell = useShell();
  const { snapshot, canWrite } = shell;
  const { toast } = useOverlays();
  const call = useCalls();
  const [draft, setDraft, clear] = useDraft<NewAgent & { tried: boolean }>("agent", () => ({
    id: "", type: "ollama", model: "", tried: false,
  }));
  const [error, setError] = useState("");
  const set = (change: Partial<typeof draft>) => {
    setDraft({ ...draft, ...change });
    setError("");
  };
  const problems = draft.tried ? newAgentProblems(draft.id, draft.model.trim(), snapshot.agents) : {};

  useEffect(() => {
    document.getElementById("agent-id")?.focus();
  }, []);

  const hide = () => {
    onDone();
    focusSoon("add-local");
  };
  const cancel = () => {
    clear();
    hide();
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    const agent: NewAgent = { id: draft.id.trim(), type: draft.type, model: draft.model.trim() };
    const found = newAgentProblems(agent.id, agent.model, snapshot.agents);
    if (found.id || found.model) {
      set({ tried: true });
      document.getElementById(found.id ? "agent-id" : "agent-model")?.focus();
      return;
    }
    const result = await call("add agent", () => shell.bridge.actions.addAgent(agent));
    if (!result) return;
    if (!result.ok) return setError(plainError(result));
    clear();
    onDone();
    focusSoon(`switch-${agent.id}`);
    toast(`Added ${agent.id}`);
  }

  return (
    <form className="add-agent" aria-labelledby="add-title" onSubmit={submit} noValidate
      onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) hide(); }}>
      <div>
        <h2 id="add-title">Add a local model</h2>
        <p className="hint">It runs on this computer and becomes one more agent on the team.</p>
        <button type="button" className="link find-link" data-key="find-link" onClick={onFind}>
          Not sure which? Find a model for this computer
        </button>
      </div>
      <div className="models">
        <div className="field">
          <label htmlFor="agent-id">Agent name</label>
          <input id="agent-id" type="text" data-key="agent-id" value={draft.id} spellCheck={false} autoComplete="off"
            autoCapitalize="off" placeholder="local" aria-invalid={Boolean(problems.id)}
            aria-describedby={problems.id ? "agent-id-error" : undefined} onChange={(e) => set({ id: e.target.value })} />
          {problems.id && <span className="error" id="agent-id-error">{problems.id}</span>}
        </div>
        <div className="field">
          <label htmlFor="agent-type">Runs with</label>
          <select id="agent-type" data-key="agent-type" value={draft.type}
            onChange={(e) => set({ type: e.target.value as NewAgent["type"], model: "" })}>
            {Object.entries(RUNTIMES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="agent-model">Model</label>
          <ModelPicker key={draft.type} id="agent-model" dataKey="agent-model" value={draft.model}
            options={modelsFor(snapshot, draft.type, local)} onChange={(model) => set({ model })} />
          {problems.model && <span className="error">{problems.model}</span>}
          {draft.type === "ollama" && !local.length && (
            <span className="hint">No Ollama models found. Is Ollama running? You can still type a name.</span>
          )}
        </div>
      </div>
      {error && <p className="error wrap" role="alert">{error}</p>}
      <div className="row end">
        <button type="button" className="btn" data-key="agent-cancel" onClick={cancel}>Cancel</button>
        <button type="submit" className="btn primary" data-key="agent-add" disabled={!canWrite}>
          <Icon name="plus" size={14} />Add agent
        </button>
      </div>
    </form>
  );
}
