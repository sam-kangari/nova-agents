// A throwaway project with a copy of the engine and fake CLIs. Nothing here
// ever runs a real coding CLI: PATH holds the fakes and the system folders.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { TestContext } from "node:test";
import { findExecutable } from "../src/core/clis.ts";
import { Engine } from "../src/core/engine.ts";
import type { Task } from "../src/shared/types.ts";

const REPO = join(import.meta.dirname, "../..");

export function script(file: string, body: string): void {
  writeFileSync(file, `#!/bin/bash\n${body}\n`);
  chmodSync(file, 0o755);
}

export async function waitFor(condition: () => unknown, what: string, ms = 15000): Promise<void> {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A temporary folder. Cleanups run newest first, then the folder is removed. */
export function temporary(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "nova-desktop-")));
  const cleanups: Array<() => unknown> = [];
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  return { root, defer: (cleanup: () => unknown) => void cleanups.push(cleanup) };
}

export function workspace(t: TestContext) {
  const { root, defer } = temporary(t);
  const project = join(root, "project");
  const home = join(project, ".orchestra");
  const fakeBin = join(root, "fakebin");
  const pidFile = join(root, "cli-pids");
  const modeFile = join(root, "cli-mode");
  for (const folder of [home, fakeBin, join(root, "home")]) mkdirSync(folder, { recursive: true });
  for (const name of ["bin", "prompts", "config.sh", "start.sh"]) {
    cpSync(join(REPO, name), join(home, name), { recursive: true, filter: (from) => !from.endsWith("__pycache__") });
  }
  const python = findExecutable("python3", (process.env.PATH ?? "").split(delimiter));
  assert.ok(python, "python3 is needed for the engine");
  symlinkSync(python, join(fakeBin, "python3"));
  writeFileSync(modeFile, "result");
  for (const name of ["codex", "agy", "claude"]) {
    script(
      join(fakeBin, name),
      `echo $$ >> '${pidFile}'
case "$(cat '${modeFile}')" in
  sleep)
    sleep 60 &
    echo $! >> '${pidFile}'
    echo "working"
    wait ;;
  *)
    for i in 1 2 3 4 5 6 7 8; do echo "line $i caf\u00e9 \u6f22\u5b57"; done
    printf '## RESULT\\nStatus: done\\nSummary: ok\\n' ;;
esac`,
    );
  }
  writeFileSync(
    join(home, "settings.json"),
    JSON.stringify({ agents: { gemini: { enabled: false }, sonnet: { enabled: false } }, worker: { poll: 1 } }),
  );

  const env: NodeJS.ProcessEnv = {
    PATH: [fakeBin, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(delimiter),
    HOME: join(root, "home"),
    LANG: "en_US.UTF-8",
    PYTHONDONTWRITEBYTECODE: "1",
  };
  const engine = new Engine({ home, env });

  const pids = () => (existsSync(pidFile) ? readFileSync(pidFile, "utf8").split("\n").filter(Boolean).map(Number) : []);
  defer(() => {
    // Only pids these fakes wrote down, in case a test failed half way.
    for (const pid of pids()) if (alive(pid)) process.kill(pid, "SIGKILL");
  });

  const run = async (...args: string[]) => {
    const result = await engine.run(args);
    assert.ok(result.ok, result.ok ? "" : result.message);
    return result.stdout.trim();
  };
  const task = async (id: string) => JSON.parse(await run("show", id, "--json")) as Task;

  return { root, project, home, fakeBin, env, engine, defer, pids, run, task, mode: (m: string) => writeFileSync(modeFile, m) };
}

/** Processes whose command line mentions this folder. */
export function processesUnder(folder: string): string[] {
  const list = execFileSync("ps", ["-A", "-ww", "-o", "pid=,command="], { encoding: "utf8" });
  return list.split("\n").filter((line) => line.includes(folder));
}
