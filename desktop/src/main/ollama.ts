import type { Discovery, LocalMatch } from "../shared/types.ts";
import { runProcess } from "../core/process.ts";

export async function probeOllama(
  discovery: Discovery,
  run = runProcess,
): Promise<{ state: LocalMatch["ollama"]; models: string[] }> {
  const ollama = discovery.clis.ollama;
  if (!ollama) return { state: "missing", models: [] };
  try {
    const res = await run(ollama, ["list"], {
      env: { ...process.env, PATH: discovery.path },
      timeoutMs: 3000,
      maxBytes: 1 << 20,
    });
    if (res.problem || res.code !== 0) return { state: "off", models: [] };
    const lines = res.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    return { state: "ready", models: lines.slice(1).map((line) => line.split(/\s+/)[0]) };
  } catch {
    return { state: "off", models: [] };
  }
}

export async function listLocalModels(discovery: Discovery, run = runProcess): Promise<string[]> {
  return (await probeOllama(discovery, run)).models;
}
