// The words, grouping and numbers of the local model finder.
import type { Fit, LocalMatch, Machine, ModelMatch } from "../../shared/types.ts";
import type { IconName } from "./icons.ts";
import { MAX_AGENTS } from "./agents.ts";
import { plural } from "./format.ts";

export const DOWNLOAD_URL = "https://ollama.com/download";
export const SERVE_COMMAND = "ollama serve";
export const CONTEXT_TOKENS = 64000;

/** Each fit has a word and an icon, so colour never says it alone. */
export const FITS: Record<Fit, { word: string; icon: IconName; pill: string }> = {
  good: { word: "Fits well", icon: "check", pill: "done" },
  tight: { word: "Just fits", icon: "warning", pill: "review" },
  slow: { word: "Runs, but slowly", icon: "queued", pill: "" },
  no: { word: "Too big", icon: "close", pill: "failed" },
};

const MONTHS = ["January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"];

export const gb = (size: number): string => `${size >= 100 ? Math.round(size) : Math.round(size * 10) / 10} GB`;

export const tokens = (count: number): string => String(count).replace(/\B(?=(\d{3})+$)/g, ",");

/** "2026-12-31" as "31 December 2026". Anything else is shown as it came. */
export function listedOn(date: string): string {
  const found = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const month = found && MONTHS[Number(found[2]) - 1];
  return month ? `${Number(found[3])} ${month} ${found[1]}` : date;
}

export const pullCommand = (model: string): string => `ollama pull ${model}`;

export function machineFacts(machine: Machine): [string, string][] {
  const { gpu } = machine;
  return [
    ["Chip", machine.chip || (machine.arch === "arm64" ? "64-bit Arm processor" : "64-bit Intel or AMD processor")],
    ["Memory", gb(machine.memoryGb)],
    ["Graphics", !gpu ? "No graphics chip found for models"
      : gpu.kind === "apple" ? "Apple graphics, shares the memory"
      : `${gpu.name}, ${gb(gpu.memoryGb)}`],
    ["Free disk", machine.freeDiskGb === null ? "Unknown" : gb(machine.freeDiskGb)],
  ];
}

/** The suggestion, the others that run in the engine's order, and those that do not fit. */
export function groupModels(match: LocalMatch): { best: ModelMatch | null; others: ModelMatch[]; tooBig: ModelMatch[] } {
  const best = match.models.find((m) => m.model === match.best) ?? null;
  const rest = match.models.filter((m) => m !== best);
  return { best, others: rest.filter((m) => m.fit !== "no"), tooBig: rest.filter((m) => m.fit === "no") };
}

/** Why there is no suggestion: nothing fits the memory, or what fits does not fit the disk. */
export function noBestText(match: LocalMatch): string {
  return match.models.some((m) => m.fit !== "no")
    ? "The models that would run here need more free disk space. Free some up, then check again."
    : "None of the models in this list fits this computer's memory.";
}

export const tooBigSummary = (count: number): string =>
  `${plural(count, "model is", "models are")} too big for this computer`;

export const sizeText = (model: ModelMatch): string =>
  `${gb(model.downloadGb)} download, needs about ${gb(model.needGb)} of memory`;

export function diskProblem(model: ModelMatch, freeDiskGb: number | null): string | null {
  if (model.diskOk || model.installed) return null;
  return `Not enough free disk space for this download${freeDiskGb === null ? "" : `: ${gb(freeDiskGb)} free`}.`;
}

/** Why a model cannot be made into an agent now, or nothing. */
export function blockedReason(agents: number, canWrite: boolean): string | null {
  if (agents >= MAX_AGENTS) return `The team has ${MAX_AGENTS} agents, the most. Remove one to use a model.`;
  return canWrite ? null : "Changes are paused, so no agent can be added right now.";
}

/** What a screen reader hears when a check ends. */
export function checkedText(match: LocalMatch): string {
  const { best } = groupModels(match);
  return best
    ? `Checked. Suggested: ${best.name}, ${FITS[best.fit].word}${best.installed ? ", installed" : ", not installed"}.`
    : `Checked. ${noBestText(match)}`;
}
