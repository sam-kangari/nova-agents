// Gives a new chat its title when the first goal was typed into the app after the
// CLI had started. The engine only knows the chat's id once the architect reads
// the board, so the goal waits here until the chat shows up in the snapshot.
import type { ArchitectChat, Provider } from "../shared/types.ts";

/** As long as a title in the engine. */
const TITLE_CHARS = 80;

export function titleFrom(goal: string): string {
  const line = goal.replace(/[\s\x00-\x1F\x7F-\x9F]+/g, " ").trim();
  return Array.from(line).slice(0, TITLE_CHARS).join("").trim();
}

interface Waiting {
  provider: Provider;
  /** Epoch seconds, the same clock as the engine's. */
  since: number;
  /** Set when this run ended: a chat started later belongs to someone else. */
  until: number;
  /** Chats that were there before this run. */
  before: Set<string>;
  title: string;
}

export class ChatTitle {
  private waiting: Waiting | null = null;
  private readonly save: (provider: Provider, id: string, title: string) => unknown;

  constructor(save: (provider: Provider, id: string, title: string) => unknown) {
    this.save = save;
  }

  /** A new chat was started without a goal. */
  begin(provider: Provider, since: number, chats: readonly ArchitectChat[]): void {
    this.waiting = { provider, since, until: Infinity, before: new Set(chats.map((c) => c.id)), title: "" };
  }

  /** The run that began is not a new chat, or there is none. */
  drop(): void {
    this.waiting = null;
  }

  /** A goal reached the CLI. Only the first one becomes the title. */
  goal(text: string, chats: readonly ArchitectChat[]): void {
    if (!this.waiting || this.waiting.title) return;
    this.waiting.title = titleFrom(text);
    this.check(chats);
  }

  end(now: number): void {
    if (!this.waiting) return;
    if (!this.waiting.title) this.waiting = null;
    else this.waiting.until = Math.min(this.waiting.until, now);
  }

  check(chats: readonly ArchitectChat[]): void {
    const waiting = this.waiting;
    if (!waiting?.title) return;
    const found = chats.filter((c) => c.provider === waiting.provider && !waiting.before.has(c.id)
      && c.started >= waiting.since && c.started <= waiting.until);
    if (!found.length) return;
    this.waiting = null;
    // With two it cannot be told which one is ours, and no other chat is ever titled.
    if (found.length === 1 && !found[0]!.title) this.save(waiting.provider, found[0]!.id, waiting.title);
  }
}
