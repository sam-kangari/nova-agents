// The drawings of the icon set: our own, on a 24 grid, one for each meaning.
// Round shapes are 18 across and square ones 16, so that they look the same size.
// A part with a name can move on its own; styles/icons.css says how.

export interface IconPart {
  d: string;
  /** Becomes the class `p-<name>`. */
  name: string;
  /** The line can draw itself from its start. */
  draw?: boolean;
  /** Line width, for dots and bars that would vanish at the usual 1.8. */
  width?: number;
  /** Filled as well as outlined. */
  solid?: boolean;
  /** Shown faded, such as the unused steps of a level. */
  faint?: boolean;
}

type Extra = Omit<IconPart, "d" | "name">;

const part = (name: string, d: string, extra?: Extra): IconPart => ({ name, d, ...extra });
const drawn = (name: string, d: string): IconPart => ({ name, d, draw: true });

const circle = (x: number, y: number, r: number): string =>
  `M${x} ${y + r}a${r} ${r} 0 1 0 0-${2 * r} ${r} ${r} 0 0 0 0 ${2 * r}z`;

const RING = circle(12, 12, 9);
const CHECK_RING = part("ring", RING);
/** Three quarters of a ring, open at the upper left. */
const SPINNER = part("spin", "M12 3a9 9 0 1 1-9 9");
const BUBBLE = "M4 5h16v11h-9.5L5.5 20v-4H4z";

/** Effort as three steps, the ones not reached faded. */
const effort = (level: number): IconPart[] =>
  ["M6 19v-4.5", "M12 19v-9", "M18 19V5"].map((d, at) =>
    part(`bar${at + 1}`, d, { width: 2.8, faint: at >= level }));

export const ICON_PARTS = {
  // Screens
  team: [
    part("front", `${circle(9, 7.5, 3.5)}M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6`),
    part("back", "M16 11.5a3 3 0 1 0 0-6M17 14.3c2.4.6 4 2.8 4 5.7"),
  ],
  board: [
    part("col1", "M3.5 4.5H7v15H3.5z"),
    part("col2", "M10.25 4.5h3.5v9h-3.5z"),
    part("col3", "M17 4.5h3.5v12H17z"),
  ],
  history: [
    part("ring", "M4 12a8 8 0 1 0 2.3-5.6L4 8.5M4 4.5v4h4"),
    part("hand", "M12 8v4l2.8 1.8"),
  ],
  agents: [
    part("rail", "M4 7h9.6M18.4 7H20M4 17h1.6M10.4 17H20"),
    part("knoba", circle(16, 7, 2.4)),
    part("knobb", circle(8, 17, 2.4)),
  ],

  // States of a task
  queued: [CHECK_RING, part("hand", "M12 7.5V12l3 2")],
  running: [part("ring", RING, { draw: true }), part("play", "M10 8.5l5.5 3.5-5.5 3.5z")],
  review: [
    part("lid", "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"),
    part("pupil", circle(12, 12, 3)),
  ],
  blocked: [CHECK_RING, part("bars", "M9.5 9v6M14.5 9v6")],
  failed: [
    part("sign", "M8.3 3h7.4L21 8.3v7.4L15.7 21H8.3L3 15.7V8.3z"),
    part("cross", "M9.2 9.2l5.6 5.6M14.8 9.2l-5.6 5.6"),
  ],
  done: [CHECK_RING, drawn("tick", "M8 12.3l2.8 2.8L16.2 9.5")],
  cancelled: [CHECK_RING, drawn("slash", "M5.8 18.2L18.2 5.8")],
  help: [
    part("ring", `${RING}${circle(12, 12, 3.8)}`),
    part("ties", "M5.7 5.7l3.6 3.6M14.7 14.7l3.6 3.6M18.3 5.7l-3.6 3.6M9.3 14.7l-3.6 3.6"),
  ],
  lock: [part("body", "M6 11h12v9H6z"), part("shackle", "M8.5 11V8a3.5 3.5 0 0 1 7 0v3")],

  // What can be done to a task
  approved: [drawn("tick", "M2.5 12.5L7 17l9-9.5"), drawn("tick2", "M12.5 16.5l.5.5 8.5-9.5")],
  sentback: [part("turn", "M9 4.5L4.5 9 9 13.5M4.5 9H14a5.25 5.25 0 0 1 0 10.5h-3")],
  continue: [part("bar", "M5.5 5.5v13"), part("go", "M10 5.5l9.5 6.5-9.5 6.5z")],
  followup: [part("turn", "M4.5 3.5v8a3 3 0 0 0 3 3h12M15 10l4.5 4.5L15 19")],
  retry: [part("turn", "M5 12a7 7 0 1 0 2.2-5.1M5 3.5V8h4.5")],
  stop: [part("block", "M5.5 5.5h13v13h-13z")],
  edit: [part("pen", "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4")],
  trash: [part("can", "M7 7l1 13h8l1-13M10 11v5M14 11v5"), part("lid", "M5 7h14M10 7V4.5h4V7")],
  open: [part("panel", "M3.5 4.5h17v15h-17zM14.5 4.5v15"), part("go", "M7.5 9l3 3-3 3")],
  up: [part("arrow", "M12 19V5.5M6.5 11L12 5.5l5.5 5.5")],
  down: [part("arrow", "M12 5v13.5M6.5 13l5.5 5.5 5.5-5.5")],
  top: [part("edge", "M5 4.5h14"), part("arrow", "M12 20V9M7 14l5-5 5 5")],
  send: [part("plane", "M3.5 11.5L20.5 4l-6 16-3.5-6.5zM11 13.5L20.5 4")],
  plus: [part("cross", "M12 5v14M5 12h14")],
  copy: [part("back", "M15 8.5V4.5H4.5V15H9"), part("front", "M9 8.5h10.5v11H9z")],

  // Finding and moving around
  search: [part("glass", `${circle(10.5, 10.5, 6.5)}M15.3 15.3L20 20`)],
  filter: [part("funnel", "M4 5h16l-6 7.2V18l-4 2v-7.8z")],
  folder: [part("folder", "M3 6h6l2 2.5h10V19H3z")],
  more: [
    part("dot1", "M5 12h.01", { width: 3 }),
    part("dot2", "M12 12h.01", { width: 3 }),
    part("dot3", "M19 12h.01", { width: 3 }),
  ],
  close: [part("cross", "M6.5 6.5l11 11M17.5 6.5l-11 11")],
  check: [drawn("tick", "M5 12.5l4.5 4.5L19 7.5")],
  arrow: [part("tip", "M9 6l6 6-6 6")],
  keyboard: [
    part("frame", "M2.5 6h19v12h-19z"),
    part("keys", "M6.5 10h.01M10.2 10h.01M13.8 10h.01M17.5 10h.01", { width: 2.2 }),
    part("space", "M8 14.2h8"),
  ],

  // The team and the architect
  power: [part("arc", "M7.3 6.2a8 8 0 1 0 9.4 0"), part("stem", "M12 3v8.5")],
  live: [
    part("core", circle(12, 12, 2)),
    part("near", "M8.2 8.2a5.4 5.4 0 0 0 0 7.6M15.8 8.2a5.4 5.4 0 0 1 0 7.6"),
    part("far", "M5.3 5.3a9.5 9.5 0 0 0 0 13.4M18.7 5.3a9.5 9.5 0 0 1 0 13.4"),
  ],
  starting: [SPINNER, part("core", "M12 16V8.5M8.8 11.5L12 8.3l3.2 3.2")],
  stopping: [SPINNER, part("core", "M9.3 9.3h5.4v5.4H9.3z")],
  off: [part("track", "M8.5 6.5h7a5.5 5.5 0 0 1 0 11h-7a5.5 5.5 0 0 1 0-11z"), part("knob", circle(8.5, 12, 2.4))],
  free: [
    part("cup", "M5 10h11v5.5a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4zM16 11.5h1.2a2.8 2.8 0 0 1 0 5.6H16"),
    part("steam", "M8.5 3.5V7M12.5 3.5V7"),
  ],
  offline: [
    part("waves", "M8.5 16a5 5 0 0 1 7 0M5 12.5a10 10 0 0 1 3.5-2.3M2.5 9A15 15 0 0 1 6 6.5"
      + "M12 8a11 11 0 0 1 7 4.5M10 4.6A15 15 0 0 1 21.5 9M12 19.5v.1"),
    drawn("slash", "M4 4l16 16"),
  ],
  architect: [
    part("head", circle(12, 5.5, 2.2)),
    part("legs", "M11 7.5L6 20.5M13 7.5l5 13"),
    part("arc", "M8 15.3a7.5 7.5 0 0 0 8 0"),
  ],
  terminal: [part("frame", "M3 4.5h18v15H3z"), part("prompt", "M7 9l3 3-3 3"), part("cursor", "M12.5 15H17")],
  elsewhere: [part("box", "M10 5.5H4.5v14h14V14"), part("out", "M14 4h6v6M20 4l-8.5 8.5")],
  phone: [part("body", "M7 3h10v18H7z"), part("home", "M11 17.5h2")],
  chat: [part("bubble", BUBBLE), part("lines", "M8 9h8M8 12h5")],
  newchat: [part("bubble", BUBBLE), part("cross", "M12 7.5v6M9 10.5h6")],

  // What an entry or a tab is about
  brief: [
    part("board", "M9 5H5.5v15.5h13V5H15M9 3.5h6v3H9z"),
    drawn("lines", "M9 11.5h6M9 15.5h4"),
  ],
  result: [part("pole", "M5.5 21V3.5"), part("flag", "M5.5 4.5c4.5-2.5 6.5 2.5 13 0V13c-6.5 2.5-8.5-2.5-13 0")],
  log: [
    part("marks", "M5 6h.01M5 12h.01M5 18h.01", { width: 2.6 }),
    drawn("lines", "M9.5 6H18M9.5 12H20M9.5 18H16"),
  ],
  changes: [part("plus", "M12 3.5v11M6.5 9h11"), part("minus", "M6.5 19.5h11")],
  tasks: [drawn("tick", "M3.5 6.5L5.5 8.5 9 4.5"), part("lines", "M12 6.5h8.5M4 12.5h16.5M4 18.5h16.5")],
  note: [part("sheet", "M4.5 4.5h15v9l-6 6h-9zM13.5 19.5v-6h6"), part("lines", "M8 9h8")],
  message: [part("cover", "M3.5 6h17v12.5h-17z"), part("flap", "M3.5 6.5L12 13l8.5-6.5")],

  // Notes to the reader
  info: [CHECK_RING, part("mark", "M12 11v5.5M12 7.7v.1")],
  warning: [part("sign", "M12 3.8L21.5 20h-19z"), part("mark", "M12 9.8v4.4M12 17.1v.1")],
  missing: [
    part("ring", "M14 3.2a9 9 0 0 1 4.8 3M20.8 10a9 9 0 0 1 0 4M18.8 17.8a9 9 0 0 1-4.8 3"
      + "M10 20.8a9 9 0 0 1-4.8-3M3.2 14a9 9 0 0 1 0-4M5.2 6.2a9 9 0 0 1 4.8-3"),
    part("mark", "M9.6 9.6a2.5 2.5 0 1 1 3.5 2.3c-.8.4-1.1 1-1.1 1.9M12 16.8v.1"),
  ],
  priority: [part("upper", "M6 11.5l6-6 6 6"), part("lower", "M6 18.5l6-6 6 6")],
  "effort-low": effort(1),
  "effort-medium": effort(2),
  "effort-high": effort(3),

  // Theme
  sun: [
    part("core", circle(12, 12, 4)),
    part("rays", "M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6"
      + "M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6"),
  ],
  moon: [part("crescent", "M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z")],
  auto: [part("ring", circle(12, 12, 8.5)), part("half", "M12 3.5a8.5 8.5 0 0 1 0 17z", { solid: true })],
  insights: [
    part("axis", "M3.5 19.5h17"),
    part("bar1", "M6.5 19.5v-5", { width: 2.4 }),
    part("bar2", "M12 19.5v-10", { width: 2.4 }),
    part("bar3", "M17.5 19.5v-7.5", { width: 2.4 }),
    drawn("line", "M5.5 10.5L12 5.5l6.5 3"),
  ],
} satisfies Record<string, IconPart[]>;

export type IconName = keyof typeof ICON_PARTS;
