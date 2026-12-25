// Joins the terminal's history with the output that arrives while it is being
// read, so that nothing is lost and nothing is written twice.

export interface Replay {
  /** A piece of live output. */
  data(chunk: string): void;
  /** The history, once. Held output that it does not cover is written after it. */
  history(text: string): void;
}

/**
 * `write` draws text and then reports `live` characters as drawn: how many of
 * them came as live output. `skipped` reports live characters that are not drawn
 * again. The main process counts live output only, and all of it.
 */
export function createReplay(write: (text: string, live: number) => void, skipped: (live: number) => void): Replay {
  let held: string[] | null = [];
  return {
    data(chunk) {
      if (held) held.push(chunk);
      else write(chunk, chunk.length);
    },
    history(text) {
      if (!held) return;
      const chunks = held;
      held = null;
      if (text) write(text, 0);
      // The history holds whole chunks: find the longest run it already ends with.
      let covered = chunks.length;
      while (covered > 0 && !text.endsWith(chunks.slice(0, covered).join(""))) covered--;
      const seen = chunks.slice(0, covered).join("").length;
      if (seen) skipped(seen);
      for (const chunk of chunks.slice(covered)) write(chunk, chunk.length);
    },
  };
}
