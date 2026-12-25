// The list of recent projects, and whether a folder has a usable engine.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { ProjectStatus, RecentProject } from "../shared/types.ts";

const MAX = 20;

interface Entry {
  path: string;
  opened: number;
}

/** Where install.sh expects the engine inside a project. */
export function engineHome(folder: string): string {
  return join(resolve(folder), ".orchestra");
}

export class Projects {
  private readonly dir: string;
  private readonly file: string;

  /** `dir` is where the app keeps its own data. */
  constructor(dir: string) {
    this.dir = dir;
    this.file = join(dir, "projects.json");
  }

  /** Newest first. */
  list(): RecentProject[] {
    return this.read().map(({ path, opened }) => ({
      path,
      opened,
      name: basename(path) || path,
      missing: !isFolder(path),
    }));
  }

  add(folder: string): void {
    const path = resolve(folder);
    this.write([{ path, opened: Date.now() }, ...this.read().filter((entry) => entry.path !== path)]);
  }

  remove(folder: string): void {
    const path = resolve(folder);
    this.write(this.read().filter((entry) => entry.path !== path));
  }

  /** Reads files only. Nothing in the folder is run or changed. */
  inspect(folder: string): ProjectStatus {
    const home = engineHome(folder);
    let source: string;
    try {
      source = readFileSync(join(home, "bin/orch"), "utf8");
    } catch {
      return "notInstalled";
    }
    const has = (command: string) => new RegExp(`command\\(\\s*["']${command}["']`).test(source);
    const current = has("team") && has("snapshot") && source.includes("--if-status");
    return current && isFile(join(home, "bin/team")) ? "ready" : "oldEngine";
  }

  private read(): Entry[] {
    try {
      const data = JSON.parse(readFileSync(this.file, "utf8"));
      return (data.projects as Entry[])
        .filter((entry) => typeof entry?.path === "string" && typeof entry.opened === "number")
        .slice(0, MAX);
    } catch {
      // Missing or damaged: start a new list.
      return [];
    }
  }

  private write(entries: Entry[]): void {
    mkdirSync(this.dir, { recursive: true });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify({ projects: entries.slice(0, MAX) }, null, 2), { mode: 0o600 });
      renameSync(temporary, this.file);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
