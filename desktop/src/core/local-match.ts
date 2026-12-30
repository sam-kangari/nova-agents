import type { Fit, LocalMatch, Machine, ModelMatch } from "../shared/types.ts";

const catalog: [model: string, name: string, downloadGb: number, contextGb: number, about: string][] = [
  ["qwen4:35b-a3b", "Qwen 4 35B", 37, 6, "A mixture of experts model for coding and tool use."],
  ["qwen3-coder-next:latest", "Qwen3 Coder Next", 52, 8, "A coding model for agents that work across files."],
  ["gpt-oss:120b", "gpt-oss 120B", 65, 6, "A large reasoning model for planning changes and calling tools."],
  ["qwen3.8:27b", "Qwen 3.8 27B", 19, 5, "A general model for explaining code and making edits."],
  ["qwen3-coder:30b", "Qwen3 Coder 30B", 19, 4, "A coding model for writing functions and tests."],
  ["devstral-small-2:24b", "Devstral Small 2 24B", 15, 5, "A software engineering model for navigating and editing repositories."],
  ["gpt-oss:20b", "gpt-oss 20B", 14, 3, "A smaller reasoning model for debugging with tools."],
  ["qwen3.5:9b", "Qwen 3.5 9B", 7.6, 3, "A compact general model for code questions and edits."],
  ["gemma4:12b-it-qat", "Gemma 4 12B", 7.2, 3, "An instruction model for explaining and rewriting code."],
  ["qwen3.5:4b", "Qwen 3.5 4B", 4, 2, "The smallest download here for short coding tasks."],
];

function usableMemory({ gpu, memoryGb }: Machine): number {
  if (gpu?.kind === "apple") return memoryGb * (memoryGb <= 36 ? 0.67 : 0.75);
  if (gpu?.kind === "nvidia") return Math.max(0, gpu.memoryGb - 1);
  return memoryGb / 2;
}

function fit(machine: Machine, usableGb: number, needGb: number): Fit {
  if (machine.gpu) {
    if (needGb <= usableGb * 0.8) return "good";
    if (needGb <= usableGb) return "tight";
    if (machine.gpu.kind === "apple") return "no";
  }
  return needGb <= machine.memoryGb / 2 ? "slow" : "no";
}

function fullTag(tag: string): string {
  return tag.includes(":") ? tag : tag + ":latest";
}

const order = { good: 0, tight: 0, slow: 1, no: 2 };

export function rankLocal(machine: Machine, tags: readonly string[], ollama: LocalMatch["ollama"]): LocalMatch {
  const usableGb = usableMemory(machine);
  const installedTags = new Set(tags.map(fullTag));
  const models = catalog.map(([model, name, downloadGb, contextGb, about]): ModelMatch => {
    const needGb = downloadGb + contextGb;
    const installed = installedTags.has(fullTag(model));
    const diskOk = installed || machine.freeDiskGb === null || downloadGb <= machine.freeDiskGb;
    return { model, name, about, downloadGb, needGb, fit: fit(machine, usableGb, needGb), installed, diskOk };
  });
  models.sort((a, b) => {
    if (a.fit === "slow" && b.fit === "slow") return a.needGb - b.needGb;
    return order[a.fit] - order[b.fit];
  });
  const best = models.find((item) => item.fit !== "no" && item.diskOk)?.model ?? null;
  return { machine, usableGb: Math.round(usableGb * 10) / 10, contextTokens: 64000, ollama, best, models, listDate: "2026-12-31" };
}
