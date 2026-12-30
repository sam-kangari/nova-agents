// Icons, agent marks, logos and state pills. State is always a shape or icon plus a word.
import type { ReactElement } from "react";
import type { Agent, Status } from "../../shared/types.ts";
import { agentName, logoOf, logoOfType, lookOf } from "../lib/agents.ts";
import type { Shape } from "../lib/agents.ts";
import { ICON_PARTS } from "../lib/icons.ts";
import type { IconName, IconPart } from "../lib/icons.ts";
import { LOGOS } from "../lib/logos.ts";
import type { LogoName } from "../lib/logos.ts";
import { STATUS_WORDS } from "../lib/tasks.ts";

export type { IconName };
/** "loop" while something really is going on, "once" right after it changed. */
export type IconMotion = "loop" | "once";

export function Icon({ name, size = 16, motion }: { name: IconName; size?: number; motion?: IconMotion }) {
  const parts: readonly IconPart[] = ICON_PARTS[name];
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor"
      strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"
      className={`icon i-${name}${motion ? ` m-${motion}` : ""}`}>
      {parts.map((p) => (
        <path key={p.name} className={`p-${p.name}`} d={p.d} pathLength={p.draw ? 1 : undefined}
          strokeWidth={p.width} fill={p.solid ? "currentColor" : undefined} opacity={p.faint ? 0.38 : undefined} />
      ))}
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

/** Decoration only: the name always stands beside it in text. */
export function Logo({ name, size = 20 }: { name: LogoName; size?: number }) {
  const logo = LOGOS[name];
  return (
    <svg viewBox={logo.viewBox} width={size} height={size} aria-hidden="true" focusable="false" className={`mark logo-${name}`}>
      <path d={logo.d} />
    </svg>
  );
}

/** The logo beside the name of a command line: codex, gemini or claude. */
export function CliLogo({ cli, size = 12 }: { cli: Agent["type"]; size?: number }) {
  const name = logoOfType(cli);
  return name ? <Logo name={name} size={size} /> : null;
}

export function Mark({ id, agents, size = 20 }: { id: string; agents: readonly Agent[]; size?: number }) {
  const logo = logoOf(id, agents);
  if (logo) return <Logo name={logo} size={size} />;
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

export function Pill({ status, motion }: { status: Status; motion?: IconMotion }) {
  return <span className={`pill ${status}`}><Icon name={status} size={13} motion={motion} />{STATUS_WORDS[status]}</span>;
}

/** Three moving bars, shown only while an agent really works. */
export function Bars() {
  return <span className="bars" aria-hidden="true"><i /><i /><i /></span>;
}

export function Brand({ size = 22 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false">
      <rect x="1.5" y="1.5" width="10" height="10" rx="2.5" fill="var(--brand-codex)" />
      <path d="M17.5 0.8L23.2 6.5 17.5 12.2 11.8 6.5z" fill="var(--brand-gemini)" />
      <circle cx="6.5" cy="17.5" r="5.2" fill="var(--brand-sonnet)" />
      <path d="M13.5 13.5h9v9h-9z M15.5 18l2 2 3.5-4" fill="none" stroke="var(--text)" strokeWidth="1.6" />
    </svg>
  );
}

/** The key that does what a button does. Screen readers get `aria-keyshortcuts` instead. */
export function KeyCap({ children }: { children: string }) {
  return <kbd className="key" aria-hidden="true">{children}</kbd>;
}
