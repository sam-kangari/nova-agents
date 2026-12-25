// Lists locally installed Ollama models. Returns [] when Ollama is absent or stopped.
import type { Discovery } from "../shared/types.ts";
import { runProcess } from "../core/process.ts";

export async function listLocalModels(discovery: Discovery): Promise<string[]> {
  const ollama = discovery.clis.ollama;
  if (!ollama) return [];
  const res = await runProcess(ollama, ["list"], {
    env: { ...process.env, PATH: discovery.path },
    timeoutMs: 3000,
    maxBytes: 1 << 20,
  });
  if (res.problem || res.code !== 0) return [];
  const lines = res.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length <= 1) return [];
  const models: string[] = [];
  for (const line of lines.slice(1)) {
    const name = line.split(/\s+/)[0];
    if (name) models.push(name);
  }
  return models;
}
