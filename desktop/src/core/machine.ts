import { statfs } from "node:fs/promises";
import { cpus, homedir, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Machine } from "../shared/types.ts";
import { runProcess } from "./process.ts";

interface MachineOptions {
  platform?: NodeJS.Platform;
  arch?: Machine["arch"];
  cpus?: () => { model: string }[];
  totalmem?: () => number;
  modelsDir?: string;
  statfs?: (path: string) => Promise<{ bavail: number; bsize: number }>;
  run?: typeof runProcess;
  path?: string;
}

async function freeDisk(options: MachineOptions): Promise<number | null> {
  let dir = resolve(options.modelsDir || process.env.OLLAMA_MODELS || join(homedir(), ".ollama/models"));
  for (;;) {
    try {
      const { bavail, bsize } = await (options.statfs ?? statfs)(dir);
      return (bavail * bsize) / 1024 ** 3;
    } catch (error) {
      const parent = dirname(dir);
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === dir) return null;
      dir = parent;
    }
  }
}

async function nvidia(options: MachineOptions): Promise<Machine["gpu"]> {
  const result = await (options.run ?? runProcess)(
    "nvidia-smi",
    ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
    { env: { ...process.env, PATH: options.path ?? process.env.PATH }, timeoutMs: 3000, maxBytes: 1 << 20 },
  );
  if (result.problem || result.code !== 0) return null;
  let biggest: Machine["gpu"] = null;
  for (const line of result.stdout.split(/\r?\n/)) {
    const match = /^(.+),\s*(\d+)$/.exec(line.trim());
    if (!match) continue;
    const memoryGb = Number(match[2]) / 1024;
    if (memoryGb > (biggest?.memoryGb ?? 0)) biggest = { kind: "nvidia", name: match[1].trim(), memoryGb };
  }
  return biggest;
}

export async function readMachine(options: MachineOptions = {}): Promise<Machine> {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? (process.arch === "arm64" ? "arm64" : "x64");
  let chip = "";
  let memoryGb = 0;
  try {
    chip = (options.cpus ?? cpus)()[0]?.model.trim() ?? "";
  } catch {
    // Some containers hide CPU information.
  }
  try {
    memoryGb = (options.totalmem ?? totalmem)() / 1024 ** 3;
  } catch {
    // Without a memory reading, avoid recommending a CPU fit.
  }
  const [gpu, freeDiskGb] = await Promise.all([
    platform === "linux" ? nvidia(options).catch(() => null) : null,
    freeDisk(options).catch(() => null),
  ]);
  if (platform === "darwin" && arch === "arm64") {
    return { chip, arch, memoryGb, gpu: { kind: "apple", name: chip, memoryGb }, freeDiskGb };
  }
  return { chip, arch, memoryGb, gpu, freeDiskGb };
}
