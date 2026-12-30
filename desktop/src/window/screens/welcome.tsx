// Welcome: pick a project, and see which tools this computer has.
import { useEffect, useRef, useState } from "react";
import type { Bridge, Discovery, ProjectStatus, RecentProject } from "../../shared/types.ts";
import { Brand, Icon } from "../components/icons.tsx";
import { useOverlays } from "../components/overlays.tsx";
import { setupSteps, TOOLS } from "../lib/setup.ts";

interface Setup {
  path: string;
  status: Exclude<ProjectStatus, "ready">;
}

const STEPS: [string, string][] = [
  ["Give a goal", "The architect splits it into tasks."],
  ["Agents work", "You see who does what, live."],
  ["You approve", "Check the result, or send it back."],
];

export function Welcome({ bridge, onOpened }: { bridge: Bridge; onOpened: () => void }) {
  const { toast } = useOverlays();
  const [recent, setRecent] = useState<RecentProject[] | null>(null);
  const [tools, setTools] = useState<Discovery | null>(null);
  const [checking, setChecking] = useState(false);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [error, setError] = useState("");
  const busy = useRef(false);
  const steps = setup && setupSteps(setup.status, setup.path);

  const reload = () => bridge.projects.list().then(setRecent, (e: Error) => setError(e.message));
  const check = () => {
    setChecking(true);
    bridge.tools.discover().then(setTools, (e: Error) => setError(e.message)).finally(() => setChecking(false));
  };
  useEffect(() => {
    void reload();
    check();
    document.querySelector<HTMLElement>('[data-key="choose"]')?.focus();
  }, []);

  /** Runs one choice at a time and shows what went wrong. */
  async function attempt(run: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setError("");
    try {
      await run();
    } catch (e) {
      setError((e as Error).message);
    }
    busy.current = false;
  }

  async function use(folder: string, status: ProjectStatus) {
    if (status !== "ready") return setSetup({ path: folder, status });
    setSetup(null);
    const opened = await bridge.projects.open(folder);
    if (!opened.ok) return setError(opened.message);
    onOpened();
  }

  const choose = () => attempt(async () => {
    const chosen = await bridge.projects.choose();
    if (chosen) {
      await use(chosen.path, chosen.status);
      await reload();
    }
  });

  const copy = () => bridge.app.copy(steps!.commands.join("\n")).then(
    () => toast("Copied", { icon: "copy" }),
    () => toast("Could not copy. Select the text and copy it.", { bad: true }),
  );

  return (
    <main className="welcome" id="main" tabIndex={-1}>
      <div className="welcome-drag drag" />
      <div className="welcome-inner">
        <header>
          <Brand size={44} />
          <h1>Welcome to Nova Agents</h1>
          <p className="muted">A small team of coding agents. You give a goal, they do the work, you approve it.</p>
        </header>
        <ol className="steps">
          {STEPS.map(([title, text], i) => (
            <li key={title}>
              <span className="num" aria-hidden="true">{i + 1}</span>
              <span><strong>{title}</strong><span className="hint block">{text}</span></span>
            </li>
          ))}
        </ol>
        <div className="welcome-cols">
          <section aria-labelledby="w-project">
            <h2 id="w-project">Your project</h2>
            <button type="button" className="btn primary big wide" data-key="choose" onClick={choose}>
              <Icon name="folder" />Choose project folder
            </button>
            <p className="hint">Pick a folder that uses git, so you can undo any change.</p>
            {error && <p className="error wrap" role="alert">{error}</p>}
            {steps && (
              <div className="setup" role="region" aria-labelledby="setup-title">
                <h3 id="setup-title">{steps.title}</h3>
                <p className="hint wrap">{steps.text} The app does not do it for you.</p>
                <pre tabIndex={0} aria-label="Commands">{steps.commands.join("\n")}</pre>
                <div className="row">
                  <button type="button" className="btn" data-key="copy" onClick={copy}><Icon name="copy" size={14} />Copy</button>
                  <button type="button" className="btn primary" data-key="setup-check"
                    onClick={() => void attempt(async () => {
                      const status = await bridge.projects.inspect(setup.path);
                      if (status !== "ready") toast("Not ready yet. Run the steps, then check again.", { icon: "info" });
                      await use(setup.path, status);
                    })}><Icon name="retry" size={14} />Check again</button>
                  <span className="grow" />
                  <button type="button" className="btn quiet" data-key="setup-close" onClick={() => setSetup(null)}>Close</button>
                </div>
              </div>
            )}
            <h3>Recent</h3>
            {recent && !recent.length && (
              <p className="empty-note"><Icon name="folder" size={16} />Nothing yet. Choose a folder to begin.</p>
            )}
            <ul>
              {recent?.map((project) => (
                <li key={project.path} className="recent-row">
                  <button type="button" className="recent" data-key={`recent-${project.path}`} disabled={project.missing}
                    onClick={() => void attempt(async () => use(project.path, await bridge.projects.inspect(project.path)))}>
                    <Icon name="folder" size={18} />
                    <span className="grow">
                      <strong className="block clip">{project.name}</strong>
                      <span className="mono muted block clip" title={project.path}>{project.path}</span>
                      {project.missing && <span className="error block">The folder is not there any more.</span>}
                    </span>
                    {!project.missing && <Icon name="arrow" size={14} />}
                  </button>
                  <button type="button" className="btn quiet icon" data-key={`forget-${project.path}`}
                    aria-label={`Remove ${project.name} from this list`} title="Remove from this list"
                    onClick={() => void attempt(async () => {
                      await bridge.projects.remove(project.path);
                      await reload();
                    })}>
                    <Icon name="close" size={13} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
          <section aria-labelledby="w-tools">
            <div className="row">
              <h2 id="w-tools" className="grow">Tools on this computer</h2>
              <button type="button" className="btn quiet" data-key="check" disabled={checking} onClick={check}>
                <Icon name="retry" size={14} />{checking ? "Checking..." : "Check again"}
              </button>
            </div>
            <ul className="clis">
              {TOOLS.map((tool) => {
                const found = tools?.clis[tool.bin];
                return (
                  <li className="cli" key={tool.bin}>
                    <div className="row">
                      <strong className="mono cli-name">{tool.bin}</strong>
                      <span className="muted grow clip">for {tool.used}</span>
                      {!tools ? <span className="pill"><Icon name="starting" size={13} />Checking</span>
                        : found ? <span className="pill done" title={found}><Icon name="check" size={13} />Installed</span>
                        : <span className="pill"><Icon name="missing" size={13} />Not found</span>}
                    </div>
                    {found && tool.login && (
                      <p className="hint">
                        Not signed in? In Terminal, run <code>{tool.login.run}</code>
                        {tool.login.then && <>, then <code>{tool.login.then}</code></>}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
            {tools && !tools.fromShell && (
              <p className="hint with-icon">
                <Icon name="warning" size={13} />Your shell did not answer, so only the usual folders were searched.
              </p>
            )}
            <p className="hint with-icon">
              <Icon name="info" size={13} />Nova Agents never asks for a password. You sign in inside each tool.
            </p>
          </section>
        </div>
      </div>
    </main>
  );
}
