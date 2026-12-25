// Run a program to completion without ever waiting longer than asked.
import { spawn } from "node:child_process";

export interface RunOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  stdin?: string;
  timeoutMs: number;
  maxBytes?: number;
}

export interface Finished {
  /** Exit status, or null when the program was killed or never started. */
  code: number | null;
  stdout: string;
  stderr: string;
  /** Set when the run did not end on its own. */
  problem: string | null;
}

/** How long output may still arrive after the program has exited. */
const DRAIN_MS = 200;

/**
 * Argument array only, never a shell. The program gets its own process group, so
 * a timeout also ends what it started. The result resolves on a timer even when
 * a left-over child still holds stdout.
 */
export function runProcess(file: string, args: readonly string[], options: RunOptions): Promise<Finished> {
  const { env, cwd, stdin, timeoutMs, maxBytes = 64 * 1024 * 1024 } = options;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(file, args, { env, cwd, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    } catch (error) {
      resolve({ code: null, stdout: "", stderr: "", problem: (error as Error).message });
      return;
    }
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let bytes = 0;
    let done = false;
    let drain: NodeJS.Timeout | undefined;

    const finish = (code: number | null, problem: string | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(drain);
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          // Nothing left in the group.
        }
      }
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({
        code,
        problem,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      });
    };

    const timer = setTimeout(() => finish(null, `timed out after ${timeoutMs} ms`), timeoutMs);
    const collect = (chunks: Buffer[]) => (chunk: Buffer) => {
      chunks.push(chunk);
      bytes += chunk.length;
      if (bytes > maxBytes) finish(null, "too much output");
    };
    child.stdout.on("data", collect(stdout));
    child.stderr.on("data", collect(stderr));
    child.on("error", (error) => finish(null, error.message));
    child.on("exit", (code, signal) => {
      const problem = signal ? `ended by ${signal}` : null;
      drain = setTimeout(() => finish(code, problem), DRAIN_MS);
    });
    child.on("close", (code, signal) => finish(code, signal ? `ended by ${signal}` : null));
    // A program may exit without reading its input.
    child.stdin.on("error", () => {});
    child.stdin.end(stdin ?? "");
  });
}
