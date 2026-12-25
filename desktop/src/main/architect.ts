// Owns the architect's PTY, history buffer, flow control, goal paste, nudges,
// and synchronous process-tree cleanup.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { spawn } from "node-pty";
import type { IPty } from "node-pty";
import { CODE_BAD_INPUT, CODE_NOT_RUN } from "../shared/types.ts";
import type { ArchitectState, Provider, Result } from "../shared/types.ts";
import { safeMessage } from "./validate.ts";

export const MAX_HISTORY_BYTES = 1024 * 1024;
export const HIGH_WATER_CHARS = 1024 * 1024;
export const LOW_WATER_CHARS = 512 * 1024;
export const NUDGE_IDLE_MS = 3000;
const ENTER_DELAY_MS = 120;

interface Proc {
  pid: number;
  ppid: number;
  tty: string;
}

function processTable(): Proc[] {
  try {
    return execFileSync("/bin/ps", ["-axo", "pid=,ppid=,tty="], { encoding: "utf8" })
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [pid, ppid, tty] = line.trim().split(/\s+/);
        return { pid: Number(pid), ppid: Number(ppid), tty: tty ?? "??" };
      });
  } catch {
    return [];
  }
}

function signal(pid: number, name: NodeJS.Signals | 0): boolean {
  try {
    process.kill(pid, name);
    return true;
  } catch {
    return false;
  }
}

const pauseSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Strips ESC and all C0/C1 control characters except newline (\n) and tab (\t),
 * normalizing CRLF to LF so pasted goal text cannot escape bracketed paste.
 */
export function sanitizePasteText(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[\x00-\x08\x0B-\x1F\x7F-\x9F]/g, "");
}

/** Finds the end index (exclusive) of a terminal escape sequence starting at `esc`, or -1 if incomplete. */
function escapeSequenceEnd(text: string, esc: number): number {
  const len = text.length;
  const first = text.charCodeAt(esc);

  const scanCsi = (start: number): number => {
    let i = start;
    while (i < len) {
      const c = text.charCodeAt(i);
      if (c >= 0x30 && c <= 0x3f) i++;
      else break;
    }
    while (i < len) {
      const c = text.charCodeAt(i);
      if (c >= 0x20 && c <= 0x2f) i++;
      else break;
    }
    if (i < len) {
      const c = text.charCodeAt(i);
      if (c >= 0x40 && c <= 0x7e) return i + 1;
    }
    return -1;
  };

  const scanStringTerminated = (start: number, allowBel: boolean): number => {
    for (let i = start; i < len; i++) {
      const c = text.charCodeAt(i);
      if (allowBel && c === 0x07) return i + 1;
      if (c === 0x9c) return i + 1;
      if (c === 0x1b && i + 1 < len && text.charCodeAt(i + 1) === 0x5c) return i + 2;
    }
    return -1;
  };

  if (first === 0x1b) {
    if (esc + 1 >= len) return -1;
    const next = text.charCodeAt(esc + 1);
    if (next === 0x5b) return scanCsi(esc + 2); // ESC [
    if (next === 0x5d) return scanStringTerminated(esc + 2, true); // ESC ] (OSC)
    if (next === 0x50 || next === 0x58 || next === 0x5e || next === 0x5f) {
      return scanStringTerminated(esc + 2, false); // DCS / SOS / PM / APC
    }
    if (next >= 0x20 && next <= 0x2f) {
      let i = esc + 2;
      while (i < len && text.charCodeAt(i) >= 0x20 && text.charCodeAt(i) <= 0x2f) i++;
      if (i < len && text.charCodeAt(i) >= 0x30 && text.charCodeAt(i) <= 0x7e) return i + 1;
      return -1;
    }
    if (next >= 0x30 && next <= 0x7e) return esc + 2;
    return esc + 2;
  }

  if (first === 0x9b) return scanCsi(esc + 1);
  if (first === 0x9d) return scanStringTerminated(esc + 1, true);
  if (first === 0x90 || first === 0x98 || first === 0x9e || first === 0x9f) {
    return scanStringTerminated(esc + 1, false);
  }
  return -1;
}

/**
 * Keeps at most the newest `maxBytes` UTF-8 bytes of `text` without cutting
 * a UTF-16 surrogate pair or an ANSI escape sequence at the start.
 */
export function trimHistory(text: string, maxBytes = MAX_HISTORY_BYTES): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;

  let bytes = 0;
  let cut = text.length;
  while (cut > 0) {
    const code = text.charCodeAt(cut - 1);
    let charBytes: number;
    let step = 1;
    if (code >= 0xdc00 && code <= 0xdfff && cut >= 2) {
      const prev = text.charCodeAt(cut - 2);
      if (prev >= 0xd800 && prev <= 0xdbff) {
        charBytes = 4;
        step = 2;
      } else {
        charBytes = 3;
      }
    } else if (code <= 0x7f) {
      charBytes = 1;
    } else if (code <= 0x7ff) {
      charBytes = 2;
    } else {
      charBytes = 3;
    }
    if (bytes + charBytes > maxBytes) break;
    bytes += charBytes;
    cut -= step;
  }

  // Look backwards for an escape introducer whose sequence crosses `cut`.
  const searchFloor = Math.max(0, cut - 4096);
  for (let i = cut - 1; i >= searchFloor; i--) {
    const c = text.charCodeAt(i);
    if (c === 0x1b || c === 0x9b || c === 0x9d || c === 0x90 || c === 0x98 || c === 0x9e || c === 0x9f) {
      const end = escapeSequenceEnd(text, i);
      if (end > cut) {
        cut = end;
      } else if (end === -1 && cut - i <= 64) {
        // Short truncated sequence with no terminator in the lookahead.
        const nl = text.indexOf("\n", cut);
        if (nl !== -1 && nl - cut <= 64) cut = nl + 1;
      }
      break;
    }
  }

  while (cut < text.length && text.charCodeAt(cut) >= 0xdc00 && text.charCodeAt(cut) <= 0xdfff) {
    cut++;
  }
  return text.slice(cut);
}

export interface ArchitectSessionOptions {
  engineHome: string;
  projectRoot: string;
  path: string;
  getProvider: () => Provider;
  isWindowLive: () => boolean;
  isAppTeamRunning: () => boolean;
  onData: (chunk: string) => void;
  onState: (state: ArchitectState) => void;
}

export class ArchitectSession {
  private readonly options: ArchitectSessionOptions;
  private pty: IPty | null = null;
  private current: ArchitectState = { status: "off" };
  private historyText = "";
  private historyBytes = 0;
  private undrawn = 0;
  private paused = false;
  private lastUserInputAt = 0;
  private pendingNudges: string[] = [];
  private nudgeTimer: NodeJS.Timeout | undefined;
  private pasteQueue: Promise<void> = Promise.resolve();

  constructor(options: ArchitectSessionOptions) {
    this.options = options;
  }

  get state(): ArchitectState {
    return this.current;
  }

  history(): string {
    return this.historyText;
  }

  start(size: { cols: number; rows: number }, goal?: string): ArchitectState {
    this.dispose();
    this.historyText = "";
    this.historyBytes = 0;
    this.undrawn = 0;
    this.paused = false;
    this.clearNudges();

    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !key.startsWith("ORCH_")) env[key] = value;
    }
    env.ORCH_FRONTEND = "app";
    env.PATH = this.options.path;
    if (!env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = "en_US.UTF-8";
    env.TERM_PROGRAM = "NovaAgents";

    const runId = randomUUID();
    const trimmedGoal = goal?.trim() ?? "";
    const args = trimmedGoal ? [runId, trimmedGoal] : [runId];
    const provider = this.options.getProvider();

    let pty: IPty;
    try {
      pty = spawn(join(this.options.engineHome, "bin", "architect"), args, {
        name: "xterm-256color",
        cols: size.cols,
        rows: size.rows,
        cwd: this.options.projectRoot,
        env,
      });
    } catch (error) {
      this.setState({ status: "failed", message: safeMessage(error, "Could not start the architect.") });
      return this.current;
    }

    this.pty = pty;
    this.setState({ status: "running", provider });

    pty.onData((chunk) => {
      if (this.pty !== pty) return;
      this.appendHistory(chunk);
      if (this.options.isWindowLive()) {
        this.undrawn += chunk.length;
        if (!this.paused && this.undrawn > HIGH_WATER_CHARS) {
          this.paused = true;
          pty.pause();
        }
        this.options.onData(chunk);
      }
    });

    pty.onExit(({ exitCode }) => {
      if (this.pty !== pty) return;
      this.pty = null;
      this.undrawn = 0;
      this.paused = false;
      this.clearNudges();
      this.setState({ status: "ended", code: exitCode });
    });

    return this.current;
  }

  stop(): ArchitectState {
    this.dispose();
    this.setState({ status: "off" });
    return this.current;
  }

  write(data: string): void {
    if (!this.pty) return;
    this.lastUserInputAt = Date.now();
    if (this.pendingNudges.length > 0) this.scheduleNudgeFlush();
    this.pty.write(data);
  }

  resize(cols: number, rows: number): void {
    if (!this.pty) return;
    try {
      this.pty.resize(cols, rows);
    } catch {
      // PTY may have exited concurrently.
    }
  }

  drawn(characters: number): void {
    this.undrawn = Math.max(0, this.undrawn - characters);
    if (this.paused && this.undrawn <= LOW_WATER_CHARS) {
      this.paused = false;
      this.pty?.resume();
    }
  }

  /** Nobody draws what was sent before, so it must not hold the CLI back. */
  onPageGone(): void {
    this.undrawn = 0;
    if (this.paused) {
      this.paused = false;
      this.pty?.resume();
    }
  }

  async sendGoal(text: string): Promise<Result> {
    if (!this.pty || this.current.status !== "running") {
      return { ok: false, code: CODE_NOT_RUN, message: "The architect is not running." };
    }
    const clean = sanitizePasteText(text);
    if (!clean.trim()) {
      return { ok: false, code: CODE_BAD_INPUT, message: "Enter a goal first." };
    }
    return this.enqueuePaste(clean);
  }

  /**
   * Queues a nudge to be pasted using the same bracketed-paste path as sendGoal,
   * only while this app runs the team and the architect runs, waiting until the
   * user has not typed for 3 seconds.
   */
  queueNudge(text: string): void {
    if (!this.options.isAppTeamRunning()) return;
    if (!this.pty || this.current.status !== "running") return;
    const clean = sanitizePasteText(text);
    if (!clean.trim()) return;
    this.pendingNudges.push(clean);
    this.scheduleNudgeFlush();
  }

  /** Ends the architect, its descendants, and anything on its tty synchronously. */
  dispose(): void {
    this.clearNudges();
    const pty = this.pty;
    if (!pty) return;
    this.pty = null;
    this.undrawn = 0;
    this.paused = false;

    const table = processTable();
    const tty = table.find((p) => p.pid === pty.pid)?.tty;
    const doomed = new Set<number>([pty.pid]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const proc of table) {
        const ours = doomed.has(proc.ppid) || (tty !== undefined && tty !== "??" && proc.tty === tty);
        if (ours && !doomed.has(proc.pid) && proc.pid !== process.pid) {
          doomed.add(proc.pid);
          grew = true;
        }
      }
    }

    for (const pid of doomed) signal(pid, "SIGHUP");
    signal(-pty.pid, "SIGHUP");
    for (let i = 0; i < 20 && [...doomed].some((pid) => pid !== pty.pid && signal(pid, 0)); i++) {
      pauseSync(25);
    }
    for (const pid of doomed) signal(pid, "SIGKILL");
    signal(-pty.pid, "SIGKILL");
  }

  private enqueuePaste(cleanText: string): Promise<Result> {
    const pty = this.pty;
    if (!pty) {
      return Promise.resolve({ ok: false, code: CODE_NOT_RUN, message: "The architect is not running." });
    }
    let result: Result = { ok: true, stdout: "" };
    const next = this.pasteQueue.then(async () => {
      if (this.pty !== pty || this.current.status !== "running") {
        result = { ok: false, code: CODE_NOT_RUN, message: "The architect stopped before the text was sent." };
        return;
      }
      pty.write(`\x1b[200~${cleanText}\x1b[201~`);
      await sleep(ENTER_DELAY_MS);
      if (this.pty !== pty || this.current.status !== "running") {
        result = { ok: false, code: CODE_NOT_RUN, message: "The architect stopped before Enter was sent." };
        return;
      }
      pty.write("\r");
    });
    this.pasteQueue = next.catch(() => {});
    return next.then(() => result);
  }

  private scheduleNudgeFlush(): void {
    clearTimeout(this.nudgeTimer);
    if (this.pendingNudges.length === 0) return;
    const elapsed = Date.now() - this.lastUserInputAt;
    const wait = Math.max(0, NUDGE_IDLE_MS - elapsed);
    this.nudgeTimer = setTimeout(() => {
      this.nudgeTimer = undefined;
      if (!this.options.isAppTeamRunning() || !this.pty || this.current.status !== "running") {
        this.pendingNudges = [];
        return;
      }
      const sinceInput = Date.now() - this.lastUserInputAt;
      if (sinceInput < NUDGE_IDLE_MS) {
        this.scheduleNudgeFlush();
        return;
      }
      const batch = this.pendingNudges.splice(0);
      for (const text of batch) {
        void this.enqueuePaste(text);
      }
    }, wait);
  }

  private clearNudges(): void {
    clearTimeout(this.nudgeTimer);
    this.nudgeTimer = undefined;
    this.pendingNudges = [];
  }

  private appendHistory(chunk: string): void {
    this.historyText += chunk;
    this.historyBytes += Buffer.byteLength(chunk, "utf8");
    if (this.historyBytes > MAX_HISTORY_BYTES) {
      this.historyText = trimHistory(this.historyText, MAX_HISTORY_BYTES);
      this.historyBytes = Buffer.byteLength(this.historyText, "utf8");
    }
  }

  private setState(next: ArchitectState): void {
    this.current = next;
    this.options.onState(next);
  }
}
