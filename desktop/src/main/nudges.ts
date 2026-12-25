// Messages for the architect, waiting for the person. Any agent can write one,
// so none of it is trusted and nothing is sent on its own.
import { CODE_NOT_RUN } from "../shared/types.ts";
import type { ArchitectNudge, Result } from "../shared/types.ts";
import { sanitizePasteText } from "./architect.ts";

export const MAX_NUDGES = 20;
export const MAX_NUDGE_CHARS = 2000;

/** Never reused, so a late answer cannot hit a message of another project. */
let lastId = 0;

/** A short name that cannot break out of the brackets it is shown in. */
function sender(from: unknown): string {
  return (typeof from === "string" ? from.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 16) : "") || "unknown";
}

export class Nudges {
  private readonly send: (text: string) => Promise<Result>;
  private readonly onChange: (nudges: ArchitectNudge[]) => void;
  private items: ArchitectNudge[] = [];
  private readonly sending = new Set<number>();
  private told = true;
  private closed = false;

  constructor(send: (text: string) => Promise<Result>, onChange: (nudges: ArchitectNudge[]) => void) {
    this.send = send;
    this.onChange = onChange;
  }

  /** Oldest first. */
  list(): ArchitectNudge[] {
    return [...this.items];
  }

  /** Takes an event as it was read from the file, whatever is in it. */
  add(event: unknown): void {
    if (this.closed || typeof event !== "object" || event === null) return;
    const { to, from, text } = event as Record<string, unknown>;
    if (to !== "architect" || typeof text !== "string") return;
    let clean = sanitizePasteText(text.slice(0, MAX_NUDGE_CHARS * 4)).trim().slice(0, MAX_NUDGE_CHARS);
    // Not half of a character at the cut.
    if (/[\uD800-\uDBFF]$/.test(clean)) clean = clean.slice(0, -1);
    if (!clean) return;
    this.items = [...this.items, { id: ++lastId, from: sender(from), text: clean }].slice(-MAX_NUDGES);
    this.changed();
  }

  async answer(id: number, send: boolean): Promise<Result> {
    const nudge = this.items.find((item) => item.id === id);
    if (!nudge) return { ok: false, code: CODE_NOT_RUN, message: "That message is no longer waiting." };
    if (this.sending.has(id)) return { ok: false, code: CODE_NOT_RUN, message: "That message is being sent." };
    if (send) {
      this.sending.add(id);
      try {
        const result = await this.send(`[message from ${nudge.from}] ${nudge.text}`);
        if (!result.ok) return result;
      } finally {
        this.sending.delete(id);
      }
    }
    this.items = this.items.filter((item) => item.id !== id);
    this.changed();
    return { ok: true, stdout: "" };
  }

  close(): void {
    this.closed = true;
    this.items = [];
    this.onChange([]);
  }

  /** Many messages read at once make one update. */
  private changed(): void {
    if (!this.told) return;
    this.told = false;
    queueMicrotask(() => {
      this.told = true;
      if (!this.closed) this.onChange(this.list());
    });
  }
}
