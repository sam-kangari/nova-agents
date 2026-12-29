// Finds installed CLIs. It only looks; it never runs one or checks a login.
import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import type { Discovery } from "../shared/types.ts";
import { runProcess } from "./process.ts";

export const CLI_NAMES = ["claude", "codex", "agy", "ollama", "python3", "node", "git"];

const MARK = "__NOVA_PATH__";
const SYSTEM_DIRS = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];

export interface ShellOptions {
  shell?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

export function loginShell(env = process.env): string {
  if (env.SHELL && isAbsolute(env.SHELL) && isExecutable(env.SHELL)) return env.SHELL;
  try {
    const shell = userInfo().shell;
    if (shell && isAbsolute(shell) && isExecutable(shell)) return shell;
  } catch {
    // Minimal Linux accounts may have no passwd entry.
  }
  return process.platform === "darwin" ? "/bin/zsh" : "/bin/bash";
}

/**
 * PATH as the user's interactive login shell sets it, or null if the shell fails
 * or hangs. This runs the user's startup files, the same as opening a terminal.
 */
export async function loginShellPath(options: ShellOptions = {}): Promise<string | null> {
  const shell = options.shell ?? loginShell(options.env);
  const script = `/usr/bin/printf '${MARK}'; /usr/bin/printenv PATH; /usr/bin/printf '${MARK}'`;
  const done = await runProcess(shell, ["-ilc", script], {
    env: options.env,
    timeoutMs: options.timeoutMs ?? 5000,
    maxBytes: 1 << 20,
  });
  // Both marks must be there, whatever the startup files print around them.
  const parts = done.stdout.split(MARK);
  return parts.length >= 3 ? parts[1].trim() || null : null;
}

/** Usual install folders, for when the shell cannot be asked. */
export function knownDirs(home = homedir()): string[] {
  const nvm = join(home, ".nvm/versions/node");
  let versions: string[] = [];
  try {
    versions = readdirSync(nvm).sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  } catch {
    // nvm is not installed.
  }
  return [
    join(home, ".local/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    join(home, ".npm-global/bin"),
    join(home, ".npm/bin"),
    join(home, ".volta/bin"),
    ...versions.map((version) => join(nvm, version, "bin")),
  ];
}

export function isExecutable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** First match in absolute folders only, so the current folder never counts. */
export function findExecutable(name: string, dirs: readonly string[]): string | null {
  if (name.includes("/")) return null;
  for (const dir of dirs) {
    if (!isAbsolute(dir)) continue;
    const file = join(dir, name);
    if (isExecutable(file)) return file;
  }
  return null;
}

export interface DiscoverOptions extends ShellOptions {
  home?: string;
  names?: readonly string[];
  /** Paths chosen by the user. Each wins while it is still executable. */
  overrides?: Record<string, string>;
}

export async function discover(options: DiscoverOptions = {}): Promise<Discovery> {
  const env = options.env ?? process.env;
  const shellPath = await loginShellPath(options);
  const dirs = [
    ...new Set(
      [
        ...(shellPath ?? "").split(delimiter),
        ...knownDirs(options.home),
        ...(env.PATH ?? "").split(delimiter),
        ...SYSTEM_DIRS,
      ].filter((dir) => isAbsolute(dir)),
    ),
  ];
  const clis: Discovery["clis"] = {};
  for (const name of options.names ?? CLI_NAMES) {
    const chosen = options.overrides?.[name];
    clis[name] = chosen && isAbsolute(chosen) && isExecutable(chosen) ? chosen : findExecutable(name, dirs);
  }
  return { path: dirs.join(delimiter), fromShell: shellPath !== null, clis };
}
