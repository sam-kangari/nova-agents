// The preview's sheet of icons (?screen=icons): every icon at the sizes the
// window uses, its motion on hover or keyboard focus, and the state changes.
import { useState } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Icon, Logo, Mark } from "../components/icons.tsx";
import { ICON_PARTS } from "../lib/icons.ts";
import { LOGOS } from "../lib/logos.ts";
import type { LogoName } from "../lib/logos.ts";
import type { IconName } from "../lib/icons.ts";
import "../styles/tokens.css";
import "../styles/base.css";
import "../styles/app.css";
import "../styles/conversation.css";
import "../styles/icons.css";
import "./icons.css";

/** Every icon needs its meaning here, or the type check fails. */
const MEANINGS: Record<IconName, string> = {
  team: "Team screen", board: "Board screen", history: "History screen", agents: "Agents screen",
  insights: "Insights screen",
  queued: "Queued", running: "Running", review: "Review", blocked: "Blocked", failed: "Failed", done: "Done",
  cancelled: "Cancelled, cancel task", help: "Needs help", lock: "Waits for another task",
  approved: "Approve, approved", sentback: "Send back, sent back", continue: "Continue a task or chat",
  followup: "Follow up message", retry: "Again: retry, queue again", stop: "Stop", edit: "Edit", trash: "Remove",
  open: "Open", up: "Move up", down: "Move down", top: "Move to top", send: "Send a message", plus: "New, add",
  copy: "Copy",
  search: "Search", filter: "Filter", folder: "Project folder", more: "More actions", close: "Close, dismiss",
  check: "Selected, all right", arrow: "Go there", keyboard: "Keyboard shortcuts",
  power: "Start or stop the team", live: "Team is on", starting: "Team is starting", stopping: "Team is stopping",
  off: "Team or agent is off", free: "Agent is free", offline: "No connection", architect: "Architect",
  terminal: "Command line", elsewhere: "Runs elsewhere", phone: "Continue on phone", chat: "Chat, conversation", newchat: "New chat",
  brief: "Brief", result: "Result", log: "Log", changes: "Changes", tasks: "Tasks", note: "Note", message: "Message",
  info: "Hint", warning: "Warning", missing: "Not found", priority: "High priority",
  "effort-low": "Low effort", "effort-medium": "Medium effort", "effort-high": "High effort",
  sun: "Light theme", moon: "Dark theme", auto: "Automatic theme",
};

const SIZES = [13, 16, 18, 44];
const NAMES = Object.keys(ICON_PARTS) as IconName[];

/** Each press draws it anew, which plays its motion once more. */
function Play({ label, children }: { label: string; children: (times: number) => ReactNode }) {
  const [times, setTimes] = useState(0);
  return (
    <div className="play">
      <button type="button" className="btn" onClick={() => setTimes(times + 1)}>{label}</button>
      <div className="play-stage" key={times}>{children(times)}</div>
    </div>
  );
}

function Loop({ label, name }: { label: string; name: IconName }) {
  const [on, setOn] = useState(false);
  return (
    <div className="play">
      <button type="button" className="btn" aria-pressed={on} onClick={() => setOn(!on)}>{label}</button>
      <div className="play-stage"><Icon name={name} size={44} motion={on ? "loop" : undefined} /></div>
    </div>
  );
}

const LOGO_SIZES = [14, 16, 22, 30];
const LOGO_NAMES = Object.keys(LOGOS) as LogoName[];
const SURFACES = ["surface", "surface-2", "bg", "accent-soft"];

/** Both themes side by side, on the surfaces the logos sit on. */
function Logos() {
  return (
    <section aria-labelledby="logos-title">
      <h2 id="logos-title">Logos</h2>
      <p className="muted">14, 16, 22 and 30 px. Other agents keep their letter and shape.</p>
      <div className="logo-themes">
        {(["light", "dark"] as const).map((theme) => (
          <div key={theme} className="logo-theme" style={{ colorScheme: theme }}>
            <h3>{theme}</h3>
            {SURFACES.map((surface) => (
              <div key={surface} className="logo-surface" style={{ background: `var(--${surface})` }}>
                <span className="mono">{surface}</span>
                {LOGO_NAMES.map((name) => (
                  <span key={name} className="sizes">
                    {LOGO_SIZES.map((size) => <Logo key={size} name={name} size={size} />)}
                    <span>{name}</span>
                  </span>
                ))}
                <span className="sizes">
                  {["codex", "gemini", "sonnet", "local", "any"].map((id) => <Mark key={id} id={id} agents={[]} size={22} />)}
                </span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}

const once = (times: number) => (times ? "once" : undefined);

function Sheet() {
  const [theme, setTheme] = useState(new URLSearchParams(location.search).get("theme") ?? "system");
  document.documentElement.dataset.theme = theme === "system" ? "" : theme;
  return (
    <main className="sheet-page">
      <header className="row">
        <h1 className="grow">Icons ({NAMES.length})</h1>
        <div className="seg" role="group" aria-label="Theme">
          {(["system", "light", "dark"] as const).map((t) => (
            <button type="button" key={t} aria-pressed={theme === t} onClick={() => setTheme(t)}>{t}</button>
          ))}
        </div>
      </header>

      <section aria-labelledby="changes-title">
        <h2 id="changes-title">State changes</h2>
        <div className="plays">
          <Play label="Task done">{(n) => <Icon name="done" size={44} motion={once(n)} />}</Play>
          <Play label="Arrives in review">
            {(n) => (
              <span className={`card review${n ? " arrive" : ""}`}>
                <span className="card-open"><span className="card-note turn">
                  <Icon name="review" size={13} motion={once(n)} />Waiting for you
                </span></span>
              </span>
            )}
          </Play>
          <Play label="Send message">{(n) => <Icon name="send" size={44} motion={once(n)} />}</Play>
          <Play label="Badge goes up">{(n) => <span className={`badge${n ? " bump" : ""}`}>{n + 1}</span>}</Play>
          <Loop label="Running" name="running" />
          <Loop label="Team starting" name="starting" />
          <Loop label="Team stopping" name="stopping" />
          <Loop label="Reconnecting" name="offline" />
        </div>
      </section>

      <Logos />

      <section aria-labelledby="all-title">
        <h2 id="all-title">Every icon</h2>
        <p className="muted">Point at one, or move to it with Tab, to see its motion.</p>
        <ul className="icon-grid">
          {NAMES.map((name) => (
            <li key={name}>
              <button type="button" className="btn icon-cell">
                <span className="sizes">{SIZES.map((size) => <Icon key={size} name={name} size={size} />)}</span>
                <span className="mono">{name}</span>
                <span className="muted">{MEANINGS[name]}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}

export function renderIcons(): void {
  createRoot(document.getElementById("app")!).render(<Sheet />);
}
