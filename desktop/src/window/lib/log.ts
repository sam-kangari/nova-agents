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

export function lineKind(line: string): "bad" | "good" | "tool" | "" {
  if (/^FAIL\b/.test(line.trim())) return "bad";
  if (/^PASS\b/.test(line)) return "good";
  if (/^[·•]/.test(line)) return "tool";
  return "";
}

/** How long to wait before the next read, so reads are `gap` apart at least. */
export function waitFor(lastRead: number, now: number, gap = 2000): number {
  return Math.max(0, gap - (now - lastRead));
}
