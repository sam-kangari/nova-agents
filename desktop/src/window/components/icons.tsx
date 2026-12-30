// Icons, agent marks and state pills. State is always a shape or icon plus a word.
import type { ReactElement } from "react";
import type { Agent, Status } from "../../shared/types.ts";
import { agentName, lookOf } from "../lib/agents.ts";
import type { Shape } from "../lib/agents.ts";
import { STATUS_WORDS } from "../lib/tasks.ts";

const ICONS = {
  team: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16 11.5a3 3 0 1 0 0-6M17 14.3c2.4.6 4 2.8 4 5.7",
  board: "M4 4h4v16H4zM10 4h4v10h-4zM16 4h4v13h-4z",
  history: "M4 12a8 8 0 1 0 2.3-5.6L4 8.5M4 4.5v4h4M12 8v4l2.8 1.8",
  agents: "M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5",
  plus: "M12 5v14M5 12h14",
  search: "M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5L20 20",
  queued: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7.5V12l3 2",
  running: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM10 8.5l5.5 3.5-5.5 3.5z",
  review: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  blocked: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9v6M14.5 9v6",
  failed: "M12 4l9 16H3zM12 10v4.5M12 17.4v.1",
  done: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8 12.3l2.8 2.8L16.2 9.5",
  cancelled: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM6 18L18 6",
  lock: "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3",
  folder: "M3 6.5h6l2 2.5h10v10H3z",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  close: "M6 6l12 12M18 6L6 18",
  terminal: "M3 4.5h18v15H3zM7 9l3 3-3 3M12.5 15H17",
  check: "M5 12.5l4.5 4.5L19 7.5",
  back: "M9 6L4 11l5 5M4 11h10a6 6 0 0 1 6 6v2",
  stop: "M7 7h10v10H7z",
  retry: "M5 12a7 7 0 1 0 2.2-5.1M5 3.5V8h4.5",
  edit: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4",
  trash: "M5 7h14M10 7V4.5h4V7M7 7l1 13h8l1-13",
  offline: "M4 4l16 16M8.5 16a5 5 0 0 1 7 0M5 12.5a10 10 0 0 1 3.5-2.3M2 9a15 15 0 0 1 3.5-2.5M12 19.5v.1M12 8a11 11 0 0 1 7 4.5M10 4.6A15 15 0 0 1 22 9",
  send: "M4 12l16-8-6 16-3-6.5z",
  theme: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 3v18M12 7l4 4M12 12l5.5 5",
  arrow: "M9 6l6 6-6 6",
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor"
      strokeWidth={name === "more" ? 3 : 1.8} strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" focusable="false">
      <path d={ICONS[name]} />
    </svg>
  );
}

const SHAPES: Record<Shape, { draw: ReactElement; y: number }> = {
  square: { draw: <rect className="shape" x="2.5" y="2.5" width="19" height="19" rx="4" />, y: 16 },
  diamond: { draw: <path className="shape" d="M12 0.5L23.5 12 12 23.5 0.5 12z" />, y: 16 },
  circle: { draw: <circle className="shape" cx="12" cy="12" r="11" />, y: 16 },
  triangle: { draw: <path className="shape" d="M12 0.5L23.8 22.5H0.2z" />, y: 19.5 },
  hexagon: { draw: <path className="shape" d="M12 0.8L22 6.4v11.2L12 23.2 2 17.6V6.4z" />, y: 16 },
  pentagon: { draw: <path className="shape" d="M12 0.8L23.4 9.2 19 22.8H5L0.6 9.2z" />, y: 17 },
  wedge: { draw: <path className="shape" d="M0.2 2h23.6L12 23.8z" />, y: 13 },
  cross: { draw: <path className="shape" d="M7 1h10v6h6v10h-6v6H7v-6H1V7h6z" />, y: 16 },
  arch: { draw: <path className="shape" d="M2 23V11a10 10 0 0 1 20 0v12z" />, y: 17 },
};

export function Mark({ id, agents, size = 20 }: { id: string; agents: readonly Agent[]; size?: number }) {
  const look = lookOf(id, agents);
  const shape = SHAPES[look.shape];
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false" className={`mark a-${look.tone}`}>
      {shape.draw}
      <text x="12" y={shape.y} textAnchor="middle">{look.letter}</text>
    </svg>
  );
}

export function Who({ id, agents, size = 16 }: { id: string; agents: readonly Agent[]; size?: number }) {
  return <span className="who"><Mark id={id} agents={agents} size={size} />{agentName(id)}</span>;
}

export function Pill({ status }: { status: Status }) {
  return <span className={`pill ${status}`}><Icon name={status} size={13} />{STATUS_WORDS[status]}</span>;
}

/** Three moving bars, shown only while an agent really works. */
export function Bars() {
  return <span className="bars" aria-hidden="true"><i /><i /><i /></span>;
}

export function Brand({ size = 22 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false">
      <rect x="1.5" y="1.5" width="10" height="10" rx="2.5" fill="var(--agent-codex)" />
      <path d="M17.5 0.8L23.2 6.5 17.5 12.2 11.8 6.5z" fill="var(--agent-gemini)" />
      <circle cx="6.5" cy="17.5" r="5.2" fill="var(--agent-sonnet)" />
      <path d="M13.5 13.5h9v9h-9z M15.5 18l2 2 3.5-4" fill="none" stroke="var(--text)" strokeWidth="1.6" />
    </svg>
  );
}

/** The key that does what a button does. Screen readers get `aria-keyshortcuts` instead. */
export function KeyCap({ children }: { children: string }) {
  return <kbd className="key" aria-hidden="true">{children}</kbd>;
}
