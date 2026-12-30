// The left rail and the banners above the content.
import { useActions } from "../actions.tsx";
import { useShell } from "../context.ts";
import type { Screen } from "../context.ts";
import { needsYou } from "../lib/tasks.ts";
import { errorText } from "./hooks.ts";
import type { Theme } from "./hooks.ts";
import { Brand, Icon, KeyCap } from "./icons.tsx";
import type { IconName } from "./icons.tsx";
import { useOverlays } from "./overlays.tsx";
import { showShortcuts } from "./shortcuts.tsx";

const NAV: { id: Screen; label: string; icon: IconName; key: string }[] = [
  { id: "team", label: "Team", icon: "team", key: "1" },
  { id: "board", label: "Board", icon: "board", key: "2" },
  { id: "history", label: "History", icon: "history", key: "3" },
  { id: "agents", label: "Agents", icon: "agents", key: "4" },
];
const THEMES: Theme[] = ["system", "light", "dark"];
const THEME_NAMES: Record<Theme, string> = { system: "Auto", light: "Light", dark: "Dark" };

export function Rail() {
  const shell = useShell();
  const waiting = needsYou(shell.snapshot.tasks).length;
  const nextTheme = THEMES[(THEMES.indexOf(shell.theme) + 1) % THEMES.length]!;
  return (
    <header className="rail">
      <div className="lights-room drag" />
      <div className="brand"><Brand size={22} /><span>Nova Agents</span></div>
      <button type="button" className="project" data-key="project" title={`Change project: ${shell.snapshot.project.root}`}
        onClick={shell.switchProject}>
        <Icon name="folder" />
        <span className="project-name clip">{shell.snapshot.project.name}</span>
        <span className="sr">, change project</span>
      </button>
      <nav aria-label="Screens">
        {NAV.map((n) => (
          <button type="button" key={n.id} className="nav" data-key={`nav-${n.id}`} title={`${n.label} (${n.key})`}
            aria-current={shell.screen === n.id ? "page" : undefined} onClick={() => shell.go(n.id)}>
            <Icon name={n.icon} size={18} />
            <span className="nav-label">{n.label}</span>
            {n.id === "team" && waiting > 0 && <span className="badge">{waiting}<span className="sr"> need you</span></span>}
          </button>
        ))}
      </nav>
      <button type="button" className="btn primary new-task" data-key="new" title="New task (N)" aria-keyshortcuts="n"
        onClick={shell.newTask}>
        <Icon name="plus" /><span>New task</span><KeyCap>N</KeyCap>
      </button>
      <div className="grow" />
      <button type="button" className="btn quiet shortcuts-open" data-key="shortcuts" aria-label="Keyboard shortcuts"
        title="Keyboard shortcuts (?)" aria-keyshortcuts="?" onClick={showShortcuts}>
        <span>Shortcuts</span><KeyCap>?</KeyCap>
      </button>
      <TeamControl />
      <div className="seg theme-full" role="group" aria-label="Theme">
        {THEMES.map((t) => (
          <button type="button" key={t} data-key={`theme-${t}`} aria-pressed={shell.theme === t} onClick={() => shell.setTheme(t)}>
            {THEME_NAMES[t]}
          </button>
        ))}
      </div>
      <button type="button" className="btn quiet theme-small" data-key="theme-cycle" title={`Theme: ${THEME_NAMES[shell.theme]}`}
        onClick={() => shell.setTheme(nextTheme)}>
        <Icon name="theme" /><span>{THEME_NAMES[shell.theme]}</span>
      </button>
    </header>
  );
}

function TeamControl() {
  const { team, stale } = useShell();
  const actions = useActions();
  const look = {
    off: { text: "Team is off", kind: "off", icon: "blocked" },
    starting: { text: "Starting team", kind: "off", icon: "queued" },
    running: { text: "Team is on", kind: "on", icon: "running" },
    stopping: { text: "Stopping team", kind: "off", icon: "queued" },
    busy: { text: team.status === "busy" && team.owner === "tmux" ? "Run in terminal" : "Run elsewhere", kind: "other", icon: "terminal" },
    failed: { text: "Team stopped", kind: "bad", icon: "failed" },
  }[team.status] as { text: string; kind: string; icon: IconName };
  const running = team.status === "running";
  const startable = !stale && (team.status === "off" || team.status === "failed");
  const lost = stale && !running;
  return (
    <div className={`team-state ${lost ? "bad" : look.kind}`}>
      <div className="team-word" role="status">
        <Icon name={lost ? "offline" : look.icon} size={14} /><span>{lost ? "No connection" : look.text}</span>
      </div>
      {running && <button type="button" className="btn small" data-key="team-power" onClick={actions.askStopTeam}>Stop team</button>}
      {startable && <button type="button" className="btn primary" data-key="team-power" onClick={actions.startTeam}>Start team</button>}
    </div>
  );
}

export function Banner() {
  const shell = useShell();
  const actions = useActions();
  const { toast } = useOverlays();
  const { team } = shell;
  if (shell.stale) {
    const retry = () => void shell.bridge.board.current().then(
      (board) => { toast(board.stale ? "Still no connection" : "Connected again"); },
      (error: unknown) => { toast(`Still no connection: ${errorText(error)}`, { bad: true }); },
    );
    return (
      <div className="banner bad drag" role="alert">
        <Icon name="offline" size={18} />
        <p className="grow wrap"><strong>Lost connection to the team. </strong>
          You see the last known board. Buttons are off until it is back.</p>
        <button type="button" className="btn" data-key="retry" onClick={retry}>Try again</button>
      </div>
    );
  }
  if (team.status === "busy") {
    return (
      <div className="banner warn drag" role="status">
        <Icon name="terminal" size={18} />
        <p className="grow">
          <strong>The team is already running {team.owner === "tmux" ? "in the terminal" : "outside this app"}. </strong>
          You can watch and approve here. To run it from this app, stop it there with <code>nova-agents kill</code>.
        </p>
      </div>
    );
  }
  if (team.status === "failed") {
    return (
      <div className="banner bad drag" role="alert">
        <Icon name="failed" size={18} />
        <p className="grow wrap"><strong>The team stopped with a problem. </strong>{team.message}</p>
        <button type="button" className="btn" data-key="team-again" onClick={actions.startTeam}>Start again</button>
      </div>
    );
  }
  return null;
}
