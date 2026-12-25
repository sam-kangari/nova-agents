// Stands in for node-pty, so the terminal can be tested without a real CLI.
import type { ArchitectSessionOptions } from "../src/main/architect.ts";

export function fakePty() {
  const written: string[] = [];
  let data: (chunk: string) => void = () => {};
  const state = { paused: false };
  const pty = {
    // Above any real process id, so that cleaning up signals nothing.
    pid: 999_999_999,
    onData: (listener: (chunk: string) => void) => void (data = listener),
    onExit: () => {},
    write: (text: string) => void written.push(text),
    pause: () => void (state.paused = true),
    resume: () => void (state.paused = false),
    resize: () => {},
  };
  return {
    spawn: (() => pty) as unknown as NonNullable<ArchitectSessionOptions["spawnPty"]>,
    print: (chunk: string) => data(chunk),
    written,
    state,
  };
}
