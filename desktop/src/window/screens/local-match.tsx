// The local model finder: which Ollama model suits this computer. It downloads nothing.
import { useEffect, useRef, useState } from "react";
import type { LocalMatch, ModelMatch } from "../../shared/types.ts";
import { focusKey, focusLost } from "../components/focus.ts";
import { Icon } from "../components/icons.tsx";
import { useOverlays } from "../components/overlays.tsx";
import { useShell } from "../context.ts";
import {
  checkedText, CONTEXT_TOKENS, diskProblem, DOWNLOAD_URL, FITS, gb, groupModels, listedOn, machineFacts, noBestText,
  pullCommand, SERVE_COMMAND, sizeText, tokens, tooBigSummary, blockedReason,
} from "../lib/local-match.ts";

interface Props {
  onUse: (model: string) => void;
  onClose: () => void;
}

export function LocalMatchPanel({ onUse, onClose }: Props) {
  const { snapshot, bridge, canWrite } = useShell();
  const { toast } = useOverlays();
  const [match, setMatch] = useState<LocalMatch | null>(null);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState("");
  const asked = useRef(0);
  const pressed = useRef("");
  const blocked = blockedReason(snapshot.agents.length, canWrite);

  const check = () => {
    const turn = ++asked.current;
    setChecking(true);
    bridge.tools.matchLocal().then(
      (found) => {
        if (turn !== asked.current) return;
        setMatch(found);
        setError("");
        setChecking(false);
      },
      (problem: Error) => {
        if (turn !== asked.current) return;
        setError(problem.message);
        setChecking(false);
      },
    );
  };
  const recheck = (model = "") => {
    if (checking) return;
    pressed.current = model;
    check();
  };

  useEffect(() => {
    document.getElementById("match-title")?.focus();
    check();
    return () => void asked.current++;
  }, []);

  // The pressed button can be gone after a check, such as when its model is installed now.
  useEffect(() => {
    if (checking || !focusLost()) return;
    if (!focusKey(`use-${pressed.current}`)) focusKey("match-title");
  }, [checking]);

  const copy = (text: string) => bridge.app.copy(text).then(
    () => toast("Copied", { icon: "copy" }),
    () => toast("Could not copy. Select the text and copy it.", { bad: true }),
  );

  const command = (text: string, key: string, what: string) => (
    <div className="match-command">
      <code className="mono">{text}</code>
      <button type="button" className="btn" data-key={key} onClick={() => void copy(text)}>
        <Icon name="copy" size={14} />Copy<span className="sr"> {what}</span>
      </button>
    </div>
  );

  const again = (key: string, what: string, model = "") => (
    <button type="button" className="btn quiet" data-key={key} aria-disabled={checking} onClick={() => recheck(model)}>
      <Icon name="retry" size={14} />{checking ? "Checking..." : "Check again"}<span className="sr"> {what}</span>
    </button>
  );

  const card = (model: ModelMatch, suggested = false) => {
    const fit = FITS[model.fit];
    const disk = diskProblem(model, match!.machine.freeDiskGb);
    return (
      <div className={`match-model${suggested ? " is-best" : ""}`}>
        <div className="match-model-head">
          <h4>{model.name}</h4>
          <span className={`pill ${fit.pill}`}><Icon name={fit.icon} size={13} />{fit.word}</span>
          {model.installed && <span className="pill"><Icon name="check" size={13} />Installed</span>}
        </div>
        <p>{model.about}</p>
        <p className="hint">{sizeText(model)}</p>
        {disk && <p className="error with-icon"><Icon name="warning" size={13} />{disk}</p>}
        {model.installed ? (
          <div className="row">
            <button type="button" className={`btn${suggested ? " primary" : ""}`} data-key={`use-${model.model}`}
              disabled={blocked !== null} aria-describedby={blocked ? "match-blocked" : undefined}
              onClick={() => onUse(model.model)}>
              <Icon name="plus" size={14} />Use this model<span className="sr">: {model.name}</span>
            </button>
          </div>
        ) : model.fit !== "no" && (
          <div className="match-get">
            {command(pullCommand(model.model), `copy-${model.model}`, `the command for ${model.name}`)}
            {again(`check-${model.model}`, `for ${model.name}`, model.model)}
          </div>
        )}
      </div>
    );
  };

  const list = (models: ModelMatch[]) => (
    <ul className="match-list">
      {models.map((model) => <li key={model.model}>{card(model)}</li>)}
    </ul>
  );

  const groups = match && groupModels(match);

  return (
    <section className="local-match" aria-labelledby="match-title" aria-busy={checking}
      onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) onClose(); }}>
      <div className="match-head">
        <div className="grow">
          <h2 id="match-title" data-key="match-title" tabIndex={-1}>Find a model for this computer</h2>
          <p className="hint">The app never downloads a model by itself. You run the command.</p>
        </div>
        <button type="button" className="btn quiet icon" data-key="match-close" aria-label="Close the model finder" onClick={onClose}>
          <Icon name="close" size={13} />
        </button>
      </div>

      <p className="sr" role="status">{checking ? "Checking this computer" : match && !error ? checkedText(match) : ""}</p>

      {!match && !error && (
        <p className="empty-note"><Icon name="starting" size={16} />Checking this computer...</p>
      )}
      {error && (
        <div className="match-error" role="alert">
          <p className="error wrap">Could not check this computer. {error}</p>
          <button type="button" className="btn" data-key="match-retry" aria-disabled={checking} onClick={() => recheck()}>
            <Icon name="retry" size={14} />{checking ? "Checking..." : "Try again"}
          </button>
        </div>
      )}

      {match && groups && (
        <>
          <dl className="match-machine" aria-label="This computer">
            {machineFacts(match.machine).map(([name, value]) => (
              <div key={name}><dt>{name}</dt><dd>{value}</dd></div>
            ))}
          </dl>

          {match.ollama === "missing" && (
            <div className="match-notice">
              <h3 className="with-icon"><Icon name="missing" size={14} />Ollama is not installed</h3>
              <p className="hint">Get it from this address, install it, then check again.</p>
              {command(DOWNLOAD_URL, "copy-ollama-url", "the download address")}
              <div className="row">{again("check-ollama", "for Ollama")}</div>
            </div>
          )}
          {match.ollama === "off" && (
            <div className="match-notice">
              <h3 className="with-icon"><Icon name="offline" size={14} />Ollama is not running</h3>
              <p className="hint">Open the Ollama app, or run this command. Until then the app cannot see which models are installed.</p>
              {command(SERVE_COMMAND, "copy-ollama-serve", "the command that starts Ollama")}
              <div className="row">{again("check-ollama", "for Ollama")}</div>
            </div>
          )}

          {blocked && <p className="match-blocked with-icon" id="match-blocked"><Icon name="info" size={13} />{blocked}</p>}

          <h3>Suggested for this computer</h3>
          {groups.best ? card(groups.best, true) : (
            <div className="match-notice">
              <p>{noBestText(match)}</p>
              <div className="row">{again("check-none", "this computer")}</div>
            </div>
          )}

          {groups.others.length > 0 && (
            <>
              <h3>Other models that run here</h3>
              {list(groups.others)}
            </>
          )}
          {groups.tooBig.length > 0 && (
            <details className="match-too-big">
              <summary data-key="match-too-big">{tooBigSummary(groups.tooBig.length)}</summary>
              {list(groups.tooBig)}
            </details>
          )}

          <p className="hint">
            Memory numbers are estimates. About {gb(match.usableGb)} of memory can go to a model here.
            Model list checked on {listedOn(match.listDate)}.
          </p>
        </>
      )}

      <div className="match-context">
        <h3 className="with-icon"><Icon name="info" size={14} />Set the context size first</h3>
        <p>
          Coding agents need a context of about {tokens(match?.contextTokens ?? CONTEXT_TOKENS)} tokens. Ollama starts
          with 4,000 on computers with less than 24 GB of graphics memory.
        </p>
        <p>Move the context slider in the Ollama app, or start Ollama with this command:</p>
        {command(`OLLAMA_CONTEXT_LENGTH=${match?.contextTokens ?? CONTEXT_TOKENS} ${SERVE_COMMAND}`, "copy-context", "the context command")}
      </div>
    </section>
  );
}
