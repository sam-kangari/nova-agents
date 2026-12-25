// Runs bin/team while this app owns the team.
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import type { Owner, TeamEvent, TeamState } from "../shared/types.ts";
import type { Engine } from "./engine.ts";

const EVENT_TYPES = ["started", "worker_started", "worker_output", "worker_exited", "stopping", "stopped"];
/** Longer than any line bin/team writes. */
const MAX_LINE = 4 * 1024 * 1024;

/** Keeps the newest `limit` lines. */
export class RingBuffer {
  private readonly limit: number;
  private items: string[] = [];
  private next = 0;

  constructor(limit: number) {
    this.limit = limit;
  }

  push(line: string): void {
    if (this.items.length < this.limit) {
      this.items.push(line);
    } else {
      this.items[this.next] = line;
      this.next = (this.next + 1) % this.limit;
    }
  }

  /** Oldest first. */
  lines(): string[] {
    return [...this.items.slice(this.next), ...this.items.slice(0, this.next)];
  }
}

/** Turns chunks of bytes into the team's events. Anything else is dropped. */
export function eventReader(onEvent: (event: TeamEvent) => void): (chunk: Buffer) => void {
  const decoder = new StringDecoder("utf8");
  let pending = "";
  let skipping = false;
  return (chunk) => {
    const lines = (pending + decoder.write(chunk)).split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      if (skipping) {
        skipping = false;
        continue;
      }
      const event = parseEvent(line);
      if (event) onEvent(event);
    }
    if (pending.length > MAX_LINE) {
      pending = "";
      skipping = true;
    }
  };
}

function parseEvent(line: string): TeamEvent | null {
  let data;
  try {
    data = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null || !EVENT_TYPES.includes(data.type)) return null;
  if (data.type.startsWith("worker_") && typeof data.agent !== "string") return null;
  if (data.type === "worker_output" && typeof data.text !== "string") return null;
  return data as TeamEvent;
}

export interface TeamOptions {
  bufferLines?: number;
  /** How long stop waits after closing stdin, and again after TERM. */
  stopTimeoutMs?: number;
}

export class Team {
  private readonly engine: Engine;
  private readonly bufferLines: number;
  private readonly stopTimeoutMs: number;
  private readonly eventListeners = new Set<(event: TeamEvent) => void>();
  private readonly stateListeners = new Set<(state: TeamState) => void>();
  private readonly buffers = new Map<string, RingBuffer>();
  private current: TeamState = { status: "off" };
  private child: ChildProcessWithoutNullStreams | null = null;
  private exited: Promise<void> = Promise.resolve();
  private stopRequested = false;
  private stopping: Promise<TeamState> | null = null;

  constructor(engine: Engine, options: TeamOptions = {}) {
    this.engine = engine;
    this.bufferLines = options.bufferLines ?? 2000;
    this.stopTimeoutMs = options.stopTimeoutMs ?? 15000;
  }

  get state(): TeamState {
    return this.current;
  }

  onEvent(listener: (event: TeamEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onState(listener: (state: TeamState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  /** The kept output of one agent, oldest line first. */
  output(agent: string): string[] {
    return this.buffers.get(agent)?.lines() ?? [];
  }

  /** Resolves when the team is running, or when it is clear that it will not. */
  start(): Promise<TeamState> {
    if (this.child) return Promise.resolve(this.current);
    this.stopRequested = false;
    this.buffers.clear();
    this.set({ status: "starting" });
    const run = randomUUID();
    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.engine.spawnTeam(["run", "--owner=app", `--run=${run}`, "--stdin-guard", "--skip-claude"]);
    } catch (error) {
      this.set({ status: "failed", message: (error as Error).message });
      return Promise.resolve(this.current);
    }
    this.child = child;

    let settle: () => void;
    const settled = new Promise<TeamState>((resolve) => {
      settle = () => resolve(this.current);
    });
    let errors = "";
    let finished = false;
    let drain: NodeJS.Timeout | undefined;
    let release: () => void;
    this.exited = new Promise<void>((resolve) => {
      release = resolve;
    });

    const finish = async (code: number | null, problem: string | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(drain);
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      const next = await this.afterExit(code, problem, errors, run);
      this.child = null;
      this.set(next);
      settle();
      release();
    };

    child.stdout.on(
      "data",
      eventReader((event) => {
        if (event.run !== run) return;
        if (event.type === "worker_output") this.keep(event.agent, event.text);
        const started = event.type === "started" && this.current.status === "starting";
        if (started) this.set({ status: "running" });
        for (const listener of this.eventListeners) safely(() => listener(event));
        if (started) settle();
      }),
    );
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (text: string) => {
      errors = (errors + text).slice(-4000);
    });
    child.stdin.on("error", () => {});
    child.on("error", (error) => {
      if (child.pid === undefined) void finish(null, error.message);
    });
    // Output can arrive after the exit; a stray holder of the pipe must not stall us.
    child.on("exit", (code, signal) => {
      drain = setTimeout(() => void finish(code, signal), 1000);
    });
    child.on("close", (code, signal) => void finish(code, signal));
    return settled;
  }

  /**
   * Closes the team's stdin, which makes it stop its workers, and sends TERM if
   * that is not enough. It is never killed outright: workers would be left behind.
   */
  stop(): Promise<TeamState> {
    const child = this.child;
    if (!child) return Promise.resolve(this.current);
    this.stopping ??= (async () => {
      this.stopRequested = true;
      this.set({ status: "stopping" });
      child.stdin.end();
      if (!(await within(this.exited, this.stopTimeoutMs))) {
        child.kill("SIGTERM");
        if (!(await within(this.exited, this.stopTimeoutMs))) {
          this.set({ status: "failed", message: "the team did not stop; agents may still be working" });
        }
      }
      return this.current;
    })().finally(() => {
      this.stopping = null;
    });
    return this.stopping;
  }

  private async afterExit(
    code: number | null,
    problem: string | null,
    errors: string,
    run: string,
  ): Promise<TeamState> {
    // 6: another team holds the lock. 7: another team took it from us.
    if (code === 6 || (code === 7 && !this.stopRequested)) {
      return { status: "busyElsewhere", ...(await this.holder(run, errors)) };
    }
    if (this.stopRequested || code === 0) return { status: "off" };
    const said = errors.trim().split("\n").slice(-3).join("\n");
    const how = problem ?? `status ${code}`;
    return { status: "failed", message: said || `the team ended (${how})` };
  }

  private async holder(run: string, errors: string): Promise<{ owner: Owner | null; run: string | null }> {
    const result = await this.engine.run(["team", "--json"]);
    if (result.ok) {
      try {
        const record = JSON.parse(result.stdout);
        if (record.run && record.run !== run) return { owner: record.owner, run: record.run };
      } catch {
        // Fall back to what the team said.
      }
    }
    const match = /held by (tmux|app|headless) run (\S+)/.exec(errors);
    return { owner: (match?.[1] as Owner) ?? null, run: match?.[2] ?? null };
  }

  private keep(agent: string, text: string): void {
    let buffer = this.buffers.get(agent);
    if (!buffer) this.buffers.set(agent, (buffer = new RingBuffer(this.bufferLines)));
    buffer.push(text);
  }

  private set(state: TeamState): void {
    this.current = state;
    for (const listener of this.stateListeners) safely(() => listener(state));
  }
}

function safely(call: () => void): void {
  try {
    call();
  } catch (error) {
    console.error(error);
  }
}

/** True when the promise resolves in time. */
function within(promise: Promise<void>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    void promise.then(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}
