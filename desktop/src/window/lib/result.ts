// An agent's result is text that usually has a "## RESULT" part.
import type { Task } from "../../shared/types.ts";

export interface ResultPart {
  name: "Status" | "Summary" | "Files changed" | "Verify" | "Notes for architect";
  lines: string[];
}

export interface ParsedResult {
  parts: ResultPart[];
  /** Anything written before the "## RESULT" heading. */
  before: string;
}

const NAMES: ResultPart["name"][] = ["Status", "Summary", "Files changed", "Verify", "Notes for architect"];
const HEADING = /^##[ \t]*RESULT[ \t]*$/m;
const PART = new RegExp(`^\\**(${NAMES.join("|")})\\**\\s*:\\**\\s*(.*)$`, "i");

/** Null when there is no "## RESULT" heading or none of its parts. */
export function parseResult(text: string): ParsedResult | null {
  const heading = HEADING.exec(text);
  if (!heading) return null;
  const parts: ResultPart[] = [];
  for (const line of text.slice(heading.index + heading[0].length).split("\n")) {
    const found = PART.exec(line.trim());
    if (found) {
      const name = NAMES.find((known) => known.toLowerCase() === found[1]!.toLowerCase())!;
      parts.push({ name, lines: found[2] ? [found[2]] : [] });
    } else if (line.trim()) {
      const part = parts.at(-1);
      if (part) part.lines.push(line.trim().replace(/^-\s+/, ""));
      else parts.push({ name: "Summary", lines: [line.trim()] });
    }
  }
  return parts.length ? { parts, before: text.slice(0, heading.index).trim() } : null;
}

export function summaryOf(result: string): string {
  const part = parseResult(result)?.parts.find((p) => p.name === "Summary");
  if (part?.lines[0]) return part.lines[0];
  return result.split("\n").map((line) => line.trim()).find((line) => line && !line.startsWith("#")) ?? "";
}

/** Why a task is stuck, in one line. Empty for tasks that are not. */
export function stuckReason(task: Task): string {
  if (task.status === "blocked") {
    const note = [...task.notes].reverse().find((n) => n.text.startsWith("BLOCKED:"));
    return note?.text.slice("BLOCKED:".length).trim() || summaryOf(task.result) || "No reason given";
  }
  if (task.status === "failed") return summaryOf(task.result) || "The worker stopped with an error";
  return "";
}
