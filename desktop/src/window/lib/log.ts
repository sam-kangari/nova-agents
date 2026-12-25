// Worker logs are raw terminal output. They are shown as plain text.

// Colours and cursor moves, then titles and links.
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g;
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f]/g;

export function plainLine(line: string): string {
  // A carriage return redraws the line: only the last drawing is left.
  const drawn = line.replace(/\r+$/, "");
  return drawn.slice(drawn.lastIndexOf("\r") + 1).replace(ESCAPES, "").replace(CONTROLS, "");
}

export function logLines(text: string): string[] {
  const lines = text.split("\n").map(plainLine);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** The newest lines of a log, and how many earlier ones are left out. */
export function newestLines(text: string, limit = 3000): { lines: string[]; earlier: number } {
  const rows = text.split("\n");
  if (plainLine(rows.at(-1)!) === "") rows.pop();
  const earlier = Math.max(0, rows.length - limit);
  return { lines: rows.slice(earlier).map(plainLine), earlier };
}

export function lineKind(line: string): "bad" | "good" | "tool" | "" {
  if (/^FAIL\b/.test(line.trim())) return "bad";
  if (/^PASS\b/.test(line)) return "good";
  if (/^[·•]/.test(line)) return "tool";
  return "";
}

/** The previous object when a new read holds the same values, so nothing is redrawn. */
export function keepSame<T extends object>(previous: T | null, next: T): T {
  if (!previous) return next;
  const keys = Object.keys(next) as (keyof T)[];
  const same = keys.length === Object.keys(previous).length && keys.every((key) => previous[key] === next[key]);
  return same ? previous : next;
}

/** How long to wait before the next read, so reads are `gap` apart at least. */
export function waitFor(lastRead: number, now: number, gap = 2000): number {
  return Math.max(0, gap - (now - lastRead));
}
