// Owns the architect's PTY, history buffer, flow control, goal paste, and
// synchronous process-tree cleanup.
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
/** Trimming reads the whole history, so it waits until this much too much has come. */
export const HISTORY_SLACK_BYTES = 256 * 1024;
export const HIGH_WATER_CHARS = 1024 * 1024;
export const LOW_WATER_CHARS = 512 * 1024;
const ENTER_DELAY_MS = 120;
/** A reopened chat that ends with an error this soon was never opened. */
export const REOPEN_FAILED_MS = 20_000;
/** `bin/architect` ends with this when the chat is not in the list. */
const UNKNOWN_CHAT_CODE = 4;
/** The warning about a missing chat comes within this much output. */
const OPENING_CHARS = 8 * 1024;
/** The CLI is missing or cannot run, which says nothing about the chat. */
const NO_CLI_CODES = [126, 127];

interface Proc {
  pid: number;
  ppid: number;
  tty: string;
}

function processTable(): Proc[] {
  try {
    return execFileSync("/bin/ps", ["-A", "-o", "pid=,ppid=,tty="], { encoding: "utf8" })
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

export function processesToStop(table: readonly Proc[], ptyPid: number, appPid: number): Set<number> {
  const tty = table.find((p) => p.pid === ptyPid)?.tty;
  const hasTty = tty !== undefined && tty !== "" && !/^\?+$/.test(tty);
  const doomed = new Set<number>([ptyPid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const proc of table) {
      const ours = doomed.has(proc.ppid) || (hasTty && proc.tty === tty);
      if (ours && !doomed.has(proc.pid) && proc.pid !== appPid) {
        doomed.add(proc.pid);
        grew = true;
      }
    }
  }
  return doomed;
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
  /** Tests pass their own. */
  spawnPty?: typeof spawn;
  now?: () => number;
  onData: (chunk: string) => void;
  onState: (state: ArchitectState) => void;
}

export class ArchitectSession {
  private readonly options: ArchitectSessionOptions;
  private pty: IPty | null = null;
  private current: ArchitectState = { status: "off" };
  private historyText = "";
  private historyBytes = 0;
  /** True once the page asked for the history: from then on it gets the output. */
  private attached = false;
  private undrawn = 0;
  private paused = false;
  private pasteQueue: Promise<void> = Promise.resolve();

  constructor(options: ArchitectSessionOptions) {
    this.options = options;
  }

  get state(): ArchitectState {
    return this.current;
  }

  /**
   * What was printed so far. Output is sent to the page from here on, in the same
   * step, so nothing is missed or sent twice.
   */
  history(): string {
    this.attached = true;
    this.release();
    return trimHistory(this.historyText);
  }

  /** `chat` reopens a saved chat, in the CLI it belongs to. */
  start(size: { cols: number; rows: number }, goal?: string, chat?: { id: string; provider: Provider }): ArchitectState {
    this.dispose();
    this.historyText = "";
    this.historyBytes = 0;
    this.undrawn = 0;
    this.paused = false;

    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !key.startsWith("ORCH_")) env[key] = value;
    }
    env.ORCH_FRONTEND = "app";
    env.PATH = this.options.path;
    if (!env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = "en_US.UTF-8";
    env.TERM_PROGRAM = "NovaAgents";
    // Set here and nowhere else: what the app inherited was dropped above.
    if (chat) env.ORCH_ARCHITECT_RESUME = chat.id;

    const runId = randomUUID();
    const trimmedGoal = goal?.trim() ?? "";
    const args = trimmedGoal ? [runId, trimmedGoal] : [runId];
    const provider = chat?.provider ?? this.options.getProvider();
    const now = this.options.now ?? Date.now;
    const startedAt = now();

    let pty: IPty;
    try {
      pty = (this.options.spawnPty ?? spawn)(join(this.options.engineHome, "bin", "architect"), args, {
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
    this.setState({ status: "running", provider, ...(chat ? { chat: chat.id } : {}) });

    // One CLI only warns that the chat is gone and then opens a new one.
    let opening = chat ? "" : null;
    pty.onData((chunk) => {
      if (this.pty !== pty) return;
      this.appendHistory(chunk);
      if (chat && opening !== null) {
        opening += chunk;
        if (opening.includes(`conversation "${chat.id}" not found`)) {
          this.dispose();
          this.setState({ status: "ended", code: 1, reopenFailed: true });
          return;
        }
        if (opening.length > OPENING_CHARS) opening = null;
      }
      if (this.attached && this.options.isWindowLive()) {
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
      const reopenFailed = chat !== undefined && exitCode !== 0 && !NO_CLI_CODES.includes(exitCode)
        && (exitCode === UNKNOWN_CHAT_CODE || now() - startedAt < REOPEN_FAILED_MS);
      this.setState({ status: "ended", code: exitCode, ...(reopenFailed ? { reopenFailed } : {}) });
    });

    return this.current;
  }

  /** A saved chat that cannot be opened. A CLI that is running stays as it is. */
  refuseChat(message: string): ArchitectState {
    const refused: ArchitectState = { status: "failed", message, reopenFailed: true };
    if (!this.pty) this.setState(refused);
    return refused;
  }

  stop(): ArchitectState {
    this.dispose();
    this.setState({ status: "off" });
    return this.current;
  }

  write(data: string): void {
    this.pty?.write(data);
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

  onPageGone(): void {
    this.attached = false;
    this.release();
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

  /** Claude's own panel then shows the link and the QR code. Other CLIs have no such command. */
  async openPhone(): Promise<Result> {
    if (!this.pty || this.current.status !== "running") {
      return { ok: false, code: CODE_NOT_RUN, message: "The architect is not running." };
    }
    if (this.current.provider !== "claude") {
      return { ok: false, code: CODE_NOT_RUN, message: "Only a Claude architect can continue on a phone." };
    }
    return this.enqueuePaste("/remote-control");
  }

  /** Ends the architect, its descendants, and anything on its tty synchronously. */
  dispose(): void {
    const pty = this.pty;
    if (!pty) return;
    this.pty = null;
    this.undrawn = 0;
    this.paused = false;

    const doomed = processesToStop(processTable(), pty.pid, process.pid);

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

  /** Nobody will draw what was sent before, so it must not hold the CLI back. */
  private release(): void {
    this.undrawn = 0;
    if (this.paused) {
      this.paused = false;
      this.pty?.resume();
    }
  }

  private appendHistory(chunk: string): void {
    this.historyText += chunk;
    this.historyBytes += Buffer.byteLength(chunk, "utf8");
    if (this.historyBytes > MAX_HISTORY_BYTES + HISTORY_SLACK_BYTES) {
      this.historyText = trimHistory(this.historyText, MAX_HISTORY_BYTES);
      this.historyBytes = Buffer.byteLength(this.historyText, "utf8");
    }
  }

  private setState(next: ArchitectState): void {
    this.current = next;
    this.options.onState(next);
  }
}
