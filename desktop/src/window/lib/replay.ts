// Holds live terminal output until the history has been written, then writes it.

export interface Replay {
  /** A piece of live output. */
  data(chunk: string): void;
  /** The history, once. Held output is written after it finishes. */
  history(text: string): void;
  /** True while the history is being written into the terminal. */
  readonly replaying: boolean;
}

/**
 * `write` draws text and calls `done` once the terminal has finished with it.
 * `live` is how many characters came as live output (0 for history).
 */
export function createReplay(write: (text: string, live: number, done?: () => void) => void): Replay {
  let held: string[] | null = [];
  let playing = false;
  let gotHistory = false;

  const flush = () => {
    playing = false;
    const chunks = held;
    held = null;
    if (!chunks) return;
    for (const chunk of chunks) write(chunk, chunk.length);
  };

  return {
    get replaying() {
      return playing;
    },
    data(chunk) {
      if (!chunk) return;
      if (held) held.push(chunk);
      else write(chunk, chunk.length);
    },
    history(text) {
      if (gotHistory) return;
      gotHistory = true;
      if (!text) {
        flush();
        return;
      }
      playing = true;
      write(text, 0, flush);
    },
  };
}
