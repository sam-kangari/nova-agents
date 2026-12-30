// Keeps the latest snapshot of one install and says when it changes.
import { closeSync, fstatSync, openSync, readdirSync, readSync, statSync, watch } from "node:fs";
import type { FSWatcher } from "node:fs";
import { join } from "node:path";
import type { BoardEvent, BoardState, Snapshot } from "../shared/types.ts";
import type { Engine } from "./engine.ts";

export interface BoardOptions {
  debounceMs?: number;
  pollMs?: number;
}

type Listener<T> = (value: T) => void;

export class Board {
  private readonly engine: Engine;
  private readonly debounceMs: number;
  private readonly pollMs: number;
  private readonly changeListeners = new Set<Listener<BoardState>>();
  private readonly nudgeListeners = new Set<Listener<BoardEvent>>();
  private state: BoardState = { snapshot: null, stale: false, error: null };
  private content = "";
  private stamp: string | null = null;
  private events = { ino: 0n, offset: 0 };
  private watchers = new Map<string, FSWatcher>();
  private pollTimer: NodeJS.Timeout | undefined;
  private debounceTimer: NodeJS.Timeout | undefined;
  private reading: Promise<void> | null = null;
  private again = false;
  private running = false;
  /** Bumped by start and stop so that a late read is thrown away. */
  private generation = 0;

  constructor(engine: Engine, options: BoardOptions = {}) {
    this.engine = engine;
    this.debounceMs = options.debounceMs ?? 100;
    this.pollMs = options.pollMs ?? 2000;
  }

  get current(): BoardState {
    return this.state;
  }

  onChange(listener: Listener<BoardState>): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  /**
   * Each new nudge, once. A tmux team has already had it typed, so only act on
   * it while this app runs the team.
   */
  onNudge(listener: Listener<BoardEvent>): () => void {
    this.nudgeListeners.add(listener);
    return () => this.nudgeListeners.delete(listener);
  }

  /** Resolves after the first read. Nudges written before this call are skipped. */
  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const generation = ++this.generation;
    this.stamp = null;
    const log = this.statEvents();
    this.events = log ? { ino: log.ino, offset: Number(log.size) } : { ino: 0n, offset: 0 };
    // A read left over from before a stop must end first.
    await this.reading;
    await this.check(false);
    if (generation !== this.generation) return;
    this.watch();
    this.schedule();
    this.pollTimer = setInterval(() => {
      this.watch();
      void this.check(true);
    }, this.pollMs);
  }

  /** Resolves once a read that was already under way has ended. */
  async stop(): Promise<void> {
    this.running = false;
    this.generation++;
    clearInterval(this.pollTimer);
    clearTimeout(this.debounceTimer);
    this.debounceTimer = undefined;
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
    await this.reading;
  }

  /** Watches are only a shortcut; the poll finds everything they miss. */
  private watch(): void {
    const home = this.engine.home;
    for (const [folder, recursive] of [[home, false], [join(home, "state"), true]] as const) {
      if (this.watchers.has(folder)) continue;
      try {
        const watcher = watch(folder, { recursive }, () => this.schedule());
        watcher.on("error", () => {
          watcher.close();
          this.watchers.delete(folder);
        });
        this.watchers.set(folder, watcher);
      } catch {
        // The folder is not there yet.
      }
    }
  }

  private schedule(): void {
    // Not restarted by later events, so a busy folder cannot postpone the check.
    if (this.debounceTimer || !this.running) return;
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      void this.check(false);
    }, this.debounceMs);
  }

  private statEvents() {
    try {
      return statSync(join(this.engine.home, "state/events.jsonl"), { bigint: true });
    } catch {
      return null;
    }
  }

  /** Changes when anything a snapshot shows may have changed. */
  private fileStamp(): string {
    const home = this.engine.home;
    const parts: string[] = [];
    const add = (file: string) => {
      try {
        const info = statSync(file, { bigint: true });
        parts.push(`${file} ${info.ino} ${info.size} ${info.mtimeNs}`);
      } catch {
        // Gone, which also changes the stamp.
      }
    };
    for (const name of ["settings.json", "config.sh", "state/team.json", "state/architect-chats.json"]) {
      add(join(home, name));
    }
    for (const folder of ["state/tasks", "state/agents"]) {
      let names: string[] = [];
      try {
        names = readdirSync(join(home, folder)).filter((name) => name.endsWith(".json")).sort();
      } catch {
        // Not created yet.
      }
      for (const name of names) add(join(home, folder, name));
    }
    // Every engine call touches this file, even a read, so its time says nothing.
    const log = this.statEvents();
    if (log) parts.push(`events ${log.ino} ${log.size}`);
    return parts.join("\n");
  }

  private check(fromPoll: boolean): Promise<void> {
    if (!this.running) return Promise.resolve();
    this.readNudges();
    if (this.reading) {
      this.again = true;
      return this.reading;
    }
    // After a failure only the poll tries again, so a broken engine is not hammered.
    // A team that dies leaves its record behind, so no file changes: look at its pid.
    const team = this.state.snapshot?.team;
    const gone = Boolean(team?.live && team.pid && !alive(team.pid));
    const retry = fromPoll && (this.state.stale || gone);
    if (!retry && this.stamp !== null && this.fileStamp() === this.stamp) return Promise.resolve();
    this.reading = this.read().finally(() => {
      this.reading = null;
      if (this.again) {
        this.again = false;
        void this.check(false);
      }
    });
    return this.reading;
  }

  private async read(): Promise<void> {
    const generation = this.generation;
    // Taken first: a change made during the read shows up at the next check.
    const stamp = this.fileStamp();
    const result = await this.engine.run(["snapshot", "--json"]);
    if (generation !== this.generation) return;
    this.stamp = stamp;
    let snapshot: Snapshot;
    try {
      if (!result.ok) throw new Error(result.message);
      snapshot = parseSnapshot(result.stdout);
    } catch (error) {
      const changed = !this.state.stale;
      this.state = { ...this.state, stale: true, error: (error as Error).message };
      if (changed) this.emit(this.changeListeners, this.state);
      return;
    }
    const content = JSON.stringify({ ...snapshot, now: 0 });
    const changed = content !== this.content || this.state.stale;
    this.content = content;
    this.state = { snapshot, stale: false, error: null };
    if (changed) this.emit(this.changeListeners, this.state);
  }

  /**
   * Nudges are read from the event file itself, from where the last read ended.
   * A snapshot only carries the newest events, so a busy moment could drop some.
   */
  private readNudges(): void {
    let file: number;
    try {
      file = openSync(join(this.engine.home, "state/events.jsonl"), "r");
    } catch {
      return;
    }
    const nudges: BoardEvent[] = [];
    try {
      const info = fstatSync(file, { bigint: true });
      const size = Number(info.size);
      // A new or shorter file means the board was reset: all of it is new.
      if (info.ino !== this.events.ino || size < this.events.offset) this.events = { ino: info.ino, offset: 0 };
      const data = Buffer.alloc(size - this.events.offset);
      const length = readSync(file, data, 0, data.length, this.events.offset);
      // A line that is still being written waits for the next read.
      const end = data.subarray(0, length).lastIndexOf(10) + 1;
      this.events.offset += end;
      for (const line of data.subarray(0, end).toString("utf8").split("\n")) {
        try {
          const event = JSON.parse(line) as BoardEvent;
          if (event?.type === "nudge") nudges.push(event);
        } catch {
          // Empty or damaged line.
        }
      }
    } finally {
      closeSync(file);
    }
    for (const nudge of nudges) this.emit(this.nudgeListeners, nudge);
  }

  private emit<T>(listeners: Set<Listener<T>>, value: T): void {
    for (const listener of listeners) {
      try {
        listener(value);
      } catch (error) {
        console.error(error);
      }
    }
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parseSnapshot(text: string): Snapshot {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("the snapshot is not JSON");
  }
  if (!isObject(data) || data.schema !== 1) throw new Error("unknown snapshot format");
  const objects = ["project", "team", "architect", "counts", "config"];
  const lists = ["agents", "tasks", "events"];
  if (!objects.every((key) => isObject(data[key])) || !lists.every((key) => Array.isArray(data[key]))) {
    throw new Error("the snapshot is incomplete");
  }
  return data as unknown as Snapshot;
}
