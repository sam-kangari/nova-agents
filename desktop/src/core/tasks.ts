// Reads a task's log and a best-guess git diff for its files. Every path from
// the task is treated as untrusted and confined to the project and task folder.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readlinkSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { TaskChangesView } from "../shared/types.ts";
import { runProcess } from "./process.ts";

export const MAX_LOG_BYTES = 256 * 1024;
export const MAX_DIFF_BYTES = 1024 * 1024;
export const CHANGES_TIMEOUT_MS = 5000;

const TASK_ID = /^T-[0-9]+$/;
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
/** Looking at changes takes no lock and starts no program or hook named by the repo. */
const GIT_SAFE = ["--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];
const GLOB_CHAR = /[*?[]/;

export interface TaskLogView {
  text: string;
  truncated: boolean;
}

export interface TaskChangesOptions {
  projectRoot: string;
  cwd?: string;
  files?: readonly string[];
  env?: NodeJS.ProcessEnv;
  /** PATH used to locate git. */
  path?: string;
  timeoutMs?: number;
  maxBytes?: number;
}

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function safeLstat(file: string) {
  try {
    return lstatSync(file);
  } catch {
    return null;
  }
}

/** Drops incomplete UTF-8 continuation bytes at the start of a tail slice. */
function decodeTailUtf8(buf: Buffer, truncated: boolean): string {
  if (!truncated || buf.length === 0) return buf.toString("utf8");
  let start = 0;
  // At most 3 continuation bytes (10xxxxxx) can follow a cut leading byte.
  while (start < buf.length && start < 3 && (buf[start]! & 0xc0) === 0x80) start++;
  return buf.subarray(start).toString("utf8");
}

/** Cuts a string so its UTF-8 encoding fits within maxBytes without splitting a character. */
function sliceHeadUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return { text, truncated: false };
  let end = maxBytes;
  // Walk back over any UTF-8 continuation bytes, then drop the incomplete leading byte too.
  if (end > 0 && end < buf.length && (buf[end]! & 0xc0) === 0x80) {
    while (end > 0 && (buf[end - 1]! & 0xc0) === 0x80) end--;
    if (end > 0) end--;
  }
  return { text: buf.subarray(0, end).toString("utf8"), truncated: true };
}

/**
 * Reads at most the last 256 KB of `state/logs/<id>.log` inside `engineHome`.
 * Missing logs return empty text; symlinks escaping `state/logs` are refused.
 */
export async function readTaskLog(
  engineHome: string,
  id: string,
  maxBytes = MAX_LOG_BYTES,
): Promise<TaskLogView> {
  if (typeof id !== "string" || !TASK_ID.test(id)) {
    throw new Error("not a task id");
  }
  const logsDir = join(resolve(engineHome), "state", "logs");
  const file = join(logsDir, `${id}.log`);
  const stat = safeLstat(file);
  if (!stat) return { text: "", truncated: false };

  let realLogs: string;
  try {
    realLogs = realpathSync(logsDir);
  } catch {
    return { text: "", truncated: false };
  }

  if (stat.isSymbolicLink()) {
    let realFile: string;
    try {
      realFile = realpathSync(file);
    } catch {
      throw new Error("log path leaves the logs folder");
    }
    if (!isInside(realLogs, realFile)) {
      throw new Error("log path leaves the logs folder");
    }
  } else if (!stat.isFile()) {
    throw new Error("log path is not a file");
  }

  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { text: "", truncated: false };
    }
    throw new Error("could not open the log file");
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile()) throw new Error("log path is not a file");
    const size = info.size;
    const limit = Math.max(0, maxBytes);
    const truncated = size > limit;
    const toRead = Math.min(size, limit);
    if (toRead === 0) return { text: "", truncated };
    const buf = Buffer.allocUnsafe(toRead);
    let offset = 0;
    let position = size - toRead;
    while (offset < toRead) {
      const n = readSync(fd, buf, offset, toRead - offset, position);
      if (n <= 0) break;
      offset += n;
      position += n;
    }
    return { text: decodeTailUtf8(buf.subarray(0, offset), truncated), truncated };
  } finally {
    closeSync(fd);
  }
}

/** Verifies every existing component along `relPath` stays within `root` and `scope`. */
function checkComponentsInside(root: string, scope: string, relPath: string): string | null {
  const parts = relPath.split("/").filter((part) => part !== "" && part !== ".");
  let current = scope;
  for (const part of parts) {
    if (GLOB_CHAR.test(part)) break;
    if (part === "..") {
      current = resolve(current, "..");
      if (!isInside(root, current) || !isInside(scope, current)) {
        return "A task path leaves the project.";
      }
      continue;
    }
    current = join(current, part);
    const st = safeLstat(current);
    if (!st) break;
    if (st.isSymbolicLink()) {
      let target: string;
      try {
        target = realpathSync(current);
      } catch {
        const link = readlinkSync(current);
        target = resolve(dirname(current), link);
      }
      if (!isInside(root, target) || !isInside(scope, target)) {
        return "A task path leaves the project through a symlink.";
      }
      current = target;
    }
  }
  return null;
}

function resolveWorkDir(realProjectRoot: string, rawCwd: string | undefined): { dir: string; relCwd: string } | { problem: string } {
  const trimmed = (rawCwd ?? "").trim();
  if (trimmed.includes("\0") || trimmed.includes("\n") || trimmed.includes("\r")) {
    return { problem: "Task folder contains invalid characters." };
  }
  if (trimmed === "" || trimmed === ".") {
    return { dir: realProjectRoot, relCwd: "" };
  }
  if (isAbsolute(trimmed) || trimmed.startsWith("/")) {
    return { problem: "Task folder must stay inside the project." };
  }
  const normalized = trimmed.replaceAll("\\", "/");
  const candidate = resolve(realProjectRoot, normalized);
  if (!isInside(realProjectRoot, candidate)) {
    return { problem: "Task folder leaves the project." };
  }
  const linkProblem = checkComponentsInside(realProjectRoot, realProjectRoot, normalized);
  if (linkProblem) return { problem: linkProblem };

  let realWorkDir: string;
  try {
    realWorkDir = realpathSync(candidate);
  } catch {
    return { problem: "Task folder does not exist." };
  }
  if (!isInside(realProjectRoot, realWorkDir)) {
    return { problem: "Task folder leaves the project through a symlink." };
  }
  try {
    if (!statSync(realWorkDir).isDirectory()) {
      return { problem: "Task folder is not a directory." };
    }
  } catch {
    return { problem: "Task folder does not exist." };
  }
  const relCwd = relative(realProjectRoot, realWorkDir).split(sep).join("/");
  return { dir: realWorkDir, relCwd };
}

function buildPathspecs(
  realProjectRoot: string,
  realWorkDir: string,
  relCwd: string,
  rawFiles: readonly string[] | undefined,
): { specs: string[] } | { problem: string } {
  const entries = (rawFiles ?? []).map((f) => f.trim()).filter(Boolean);
  if (entries.length === 0) {
    return { specs: ["."] };
  }

  const specs: string[] = [];
  for (const raw of entries) {
    if (raw.includes("\0") || raw.includes("\n") || raw.includes("\r")) {
      return { problem: "A task file path contains invalid characters." };
    }
    if (isAbsolute(raw) || raw.startsWith("/")) {
      return { problem: "Task file paths must stay inside the project." };
    }

    let rel = raw;
    // Tasks with a subdir cwd sometimes list files relative to the project root
    // (e.g. cwd="sub", files=["sub/src/**"]). Strip the cwd prefix if needed.
    if (relCwd !== "" && (rel === relCwd || rel.startsWith(`${relCwd}/`))) {
      const firstSegment = rel.split("/")[0]!;
      const existsDirect = !GLOB_CHAR.test(firstSegment) && safeLstat(join(realWorkDir, firstSegment)) !== null;
      if (!existsDirect) {
        rel = rel === relCwd ? "." : rel.slice(relCwd.length + 1);
      }
    }

    // Strip redundant leading ./ segments.
    while (rel.startsWith("./")) rel = rel.slice(2);
    if (rel === "" || rel === ".") {
      specs.push(".");
      continue;
    }

    const candidate = resolve(realWorkDir, rel);
    if (!isInside(realProjectRoot, candidate) || !isInside(realWorkDir, candidate)) {
      return { problem: "A task file path leaves the project." };
    }

    const linkProblem = checkComponentsInside(realProjectRoot, realWorkDir, rel);
    if (linkProblem) return { problem: linkProblem };

    const existsLiterally = safeLstat(join(realWorkDir, rel)) !== null;
    if (GLOB_CHAR.test(rel) && !existsLiterally) {
      specs.push(`:(glob)${rel}`);
    } else {
      specs.push(`:(literal)${rel}`);
    }
  }
  return { specs };
}

function formatUntrackedFile(
  realProjectRoot: string,
  realWorkDir: string,
  relPath: string,
  maxBytes: number,
): { chunk: string; truncated: boolean } | null {
  const fullPath = resolve(realWorkDir, relPath);
  if (!isInside(realProjectRoot, fullPath) || !isInside(realWorkDir, fullPath)) {
    return null;
  }
  const st = safeLstat(fullPath);
  if (!st) return null;

  if (st.isSymbolicLink()) {
    const linkTarget = readlinkSync(fullPath);
    const resolvedTarget = resolve(dirname(fullPath), linkTarget);
    if (!isInside(realProjectRoot, resolvedTarget)) {
      // Never follow or leak an untracked symlink pointing outside the project.
      return null;
    }
    const text = [
      `diff --git a/${relPath} b/${relPath}`,
      "new file mode 120000",
      "--- /dev/null",
      `+++ b/${relPath}`,
      "@@ -0,0 +1 @@",
      `+${linkTarget}`,
      "",
    ].join("\n");
    const sliced = sliceHeadUtf8(text, maxBytes);
    return { chunk: sliced.text, truncated: sliced.truncated };
  }

  if (!st.isFile()) return null;

  let fd: number;
  try {
    const noFollow = constants.O_NOFOLLOW ?? 0;
    fd = openSync(fullPath, constants.O_RDONLY | noFollow);
  } catch {
    return null;
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile()) return null;

    const header = `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\n`;
    const headerBytes = Buffer.byteLength(header, "utf8");
    if (headerBytes > maxBytes) {
      return { chunk: "", truncated: true };
    }

    if (info.size === 0) {
      return { chunk: header, truncated: false };
    }

    // Read up to maxBytes + 1 so we know whether the file itself had to be cut.
    const readCap = Math.min(info.size, Math.max(0, maxBytes - headerBytes) + 1);
    const raw = Buffer.allocUnsafe(readCap);
    let offset = 0;
    while (offset < readCap) {
      const n = readSync(fd, raw, offset, readCap - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    const sample = raw.subarray(0, offset);
    const probeLen = Math.min(sample.length, 8000);
    if (sample.subarray(0, probeLen).includes(0)) {
      const binDiff = `${header}Binary files /dev/null and b/${relPath} differ\n`;
      const sliced = sliceHeadUtf8(binDiff, maxBytes);
      return { chunk: sliced.text, truncated: sliced.truncated };
    }

    const fileTruncated = info.size > offset;
    const content = sliceHeadUtf8(sample.toString("utf8"), Math.max(0, maxBytes - headerBytes)).text;
    const lines = content.split("\n");
    if (lines.at(-1) === "") lines.pop();
    const hunkHeader = `--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,${lines.length} @@\n`;
    const body = lines.map((line) => `+${line}\n`).join("");
    const combined = `${header}${hunkHeader}${body}`;
    const sliced = sliceHeadUtf8(combined, maxBytes);
    return { chunk: sliced.text, truncated: fileTruncated || sliced.truncated };
  } finally {
    closeSync(fd);
  }
}

/**
 * `env` with every filter and every hook from the config turned off, whatever
 * they are called. Null when that cannot be done for certain.
 */
async function withoutConfigPrograms(cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<NodeJS.ProcessEnv | null> {
  const listed = await runProcess(
    "git",
    [...GIT_SAFE, "config", "--includes", "--name-only", "-z", "--get-regexp", "^(filter|hook)\\."],
    { cwd, env, timeoutMs, maxBytes: 256 * 1024 },
  );
  // Status 1 means that there are none.
  if (listed.problem || (listed.code !== 0 && listed.code !== 1)) return null;

  // Hooks set in the config are not stopped by core.hooksPath.
  const off = new Map([["hook.post-index-change.enabled", "false"]]);
  for (const key of listed.stdout.split("\0")) {
    const first = key.indexOf(".");
    const last = key.lastIndexOf(".");
    if (first === last) continue;
    const name = key.slice(first + 1, last);
    // Bytes that are not UTF-8 cannot be handed back to git.
    if (name.includes("\uFFFD")) return null;
    if (key.startsWith("filter.")) {
      off.set(`filter.${name}.clean`, "");
      off.set(`filter.${name}.smudge`, "");
      off.set(`filter.${name}.process`, "");
      off.set(`filter.${name}.required`, "false");
    } else {
      off.set(`hook.${name}.enabled`, "false");
      off.set(`hook.${name}.event`, "");
    }
  }

  // Passed through the environment: a name with "=" in it would break `-c`.
  const safe: NodeJS.ProcessEnv = { ...env, GIT_CONFIG_COUNT: String(off.size) };
  [...off].forEach(([key, value], i) => {
    safe[`GIT_CONFIG_KEY_${i}`] = key;
    safe[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  return safe;
}

/**
 * Runs git directly with an argument array to inspect uncommitted changes and
 * new untracked files inside the task's cwd and files list.
 */
export async function readTaskChanges(options: TaskChangesOptions): Promise<TaskChangesView> {
  const maxBytes = options.maxBytes ?? MAX_DIFF_BYTES;
  const timeoutMs = options.timeoutMs ?? CHANGES_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(1, deadline - Date.now());

  let realProjectRoot: string;
  try {
    realProjectRoot = realpathSync(resolve(options.projectRoot));
    if (!statSync(realProjectRoot).isDirectory()) {
      return { diff: "", truncated: false, problem: "Project folder does not exist." };
    }
  } catch {
    return { diff: "", truncated: false, problem: "Project folder does not exist." };
  }

  const workDirRes = resolveWorkDir(realProjectRoot, options.cwd);
  if ("problem" in workDirRes) {
    return { diff: "", truncated: false, problem: workDirRes.problem };
  }
  const { dir: realWorkDir, relCwd } = workDirRes;

  const specRes = buildPathspecs(realProjectRoot, realWorkDir, relCwd, options.files);
  if ("problem" in specRes) {
    return { diff: "", truncated: false, problem: specRes.problem };
  }
  const { specs } = specRes;

  let env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(options.env ?? process.env)) {
    if (!key.startsWith("GIT_")) env[key] = value;
  }
  if (options.path !== undefined) env.PATH = options.path;
  env.GIT_OPTIONAL_LOCKS = "0";
  env.GIT_TERMINAL_PROMPT = "0";
  // A partial clone must not fetch what is missing: that runs transport programs.
  env.GIT_NO_LAZY_FETCH = "1";
  env.GIT_ALLOW_PROTOCOL = "";
  if (!env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = "en_US.UTF-8";

  const probe = await runProcess("git", [...GIT_SAFE, "rev-parse", "--is-inside-work-tree"], {
    cwd: realWorkDir,
    env,
    timeoutMs: remaining(),
    maxBytes: 64 * 1024,
  });
  if (probe.problem) {
    if (/ENOENT/i.test(probe.problem)) {
      return { diff: "", truncated: false, problem: "git is not installed." };
    }
    if (/timed out/i.test(probe.problem)) {
      return { diff: "", truncated: false, problem: "Checking changes timed out." };
    }
    return { diff: "", truncated: false, problem: "This folder is not a git repository." };
  }
  if (probe.code !== 0 || probe.stdout.trim() !== "true") {
    return { diff: "", truncated: false, problem: "This folder is not a git repository." };
  }

  const safeEnv = await withoutConfigPrograms(realWorkDir, env, remaining());
  if (!safeEnv) {
    return { diff: "", truncated: false, problem: "Changes cannot be shown safely with this git config." };
  }
  env = safeEnv;

  const headCheck = await runProcess("git", [...GIT_SAFE, "rev-parse", "--verify", "--quiet", "HEAD"], {
    cwd: realWorkDir,
    env,
    timeoutMs: remaining(),
    maxBytes: 4096,
  });
  if (headCheck.problem && /timed out/i.test(headCheck.problem)) {
    return { diff: "", truncated: false, problem: "Checking changes timed out." };
  }
  const baseRef = headCheck.code === 0 ? "HEAD" : EMPTY_TREE;

  const diffRun = await runProcess(
    "git",
    [
      ...GIT_SAFE,
      "-c",
      "core.quotePath=false",
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
      // Looking inside a submodule would run git there, under its own config.
      "--ignore-submodules=dirty",
      "--submodule=short",
      baseRef,
      "--",
      ...specs,
    ],
    {
      cwd: realWorkDir,
      env,
      timeoutMs: remaining(),
      maxBytes: maxBytes + 4096,
    },
  );

  let diff = "";
  let truncated = false;
  if (diffRun.problem === "too much output") {
    const sliced = sliceHeadUtf8(diffRun.stdout, maxBytes);
    diff = sliced.text;
    truncated = true;
  } else if (diffRun.problem) {
    if (/timed out/i.test(diffRun.problem)) {
      return { diff: "", truncated: false, problem: "Checking changes timed out." };
    }
    return { diff: "", truncated: false, problem: "Could not read git changes." };
  } else if (diffRun.code !== 0) {
    return { diff: "", truncated: false, problem: diffRun.stderr.trim() || "Could not read git changes." };
  } else {
    const sliced = sliceHeadUtf8(diffRun.stdout, maxBytes);
    diff = sliced.text;
    truncated = sliced.truncated;
  }

  if (truncated) {
    return { diff, truncated: true, problem: null };
  }

  const lsRun = await runProcess(
    "git",
    [...GIT_SAFE, "ls-files", "--others", "--exclude-standard", "-z", "--", ...specs],
    {
      cwd: realWorkDir,
      env,
      timeoutMs: remaining(),
      maxBytes: maxBytes,
    },
  );
  if (lsRun.problem) {
    if (/timed out/i.test(lsRun.problem)) {
      return { diff, truncated, problem: diff ? null : "Checking changes timed out." };
    }
    if (lsRun.problem === "too much output") {
      truncated = true;
    }
  }

  const untracked = lsRun.stdout.split("\0").filter(Boolean);
  let usedBytes = Buffer.byteLength(diff, "utf8");
  const chunks: string[] = diff ? [diff] : [];

  for (const relPath of untracked) {
    const budget = maxBytes - usedBytes;
    if (budget <= 0) {
      truncated = true;
      break;
    }
    const added = formatUntrackedFile(realProjectRoot, realWorkDir, relPath, budget);
    if (!added) continue;
    if (added.chunk) {
      chunks.push(added.chunk);
      usedBytes += Buffer.byteLength(added.chunk, "utf8");
    }
    if (added.truncated) {
      truncated = true;
      break;
    }
  }

  return { diff: chunks.join(""), truncated, problem: null };
}
