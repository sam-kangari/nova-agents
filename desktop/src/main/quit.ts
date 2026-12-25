// Asks what to do when the user quits while agents work: in the window if it can
// show the question, otherwise with a system dialog.
import type { QuitChoice } from "../shared/types.ts";

export interface QuitPromptOptions {
  isWindowLive: () => boolean;
  /** Brings the window back, so that a question on it can be seen. */
  reveal: () => void;
  sendQuestion: () => void;
  askSystem: () => Promise<QuitChoice>;
  /** How long the window may take to show the question, not to answer it. */
  shownTimeoutMs: number;
}

export class QuitPrompt {
  private readonly options: QuitPromptOptions;
  private asking = false;
  private settle: ((choice: QuitChoice | null) => void) | null = null;
  private timer: NodeJS.Timeout | undefined;

  constructor(options: QuitPromptOptions) {
    this.options = options;
  }

  /**
   * Null when an earlier call is still asking: that one acts on the answer. A
   * second try while the window has not answered moves to the system dialog, so
   * a question that got lost cannot block quitting.
   */
  async ask(): Promise<QuitChoice | null> {
    if (this.asking) {
      if (this.options.isWindowLive()) this.options.reveal();
      this.answer(null);
      return null;
    }
    this.asking = true;
    try {
      if (this.options.isWindowLive()) {
        this.options.reveal();
        const choice = await new Promise<QuitChoice | null>((resolve) => {
          this.settle = resolve;
          this.timer = setTimeout(() => this.answer(null), this.options.shownTimeoutMs);
          this.options.sendQuestion();
        });
        if (choice !== null) return choice;
      }
      return await this.options.askSystem();
    } finally {
      this.asking = false;
    }
  }

  /** The window has the question on screen. */
  shown(): void {
    clearTimeout(this.timer);
  }

  /** Null means that the window cannot answer. Ignored when it was not asked. */
  answer(choice: QuitChoice | null): void {
    const settle = this.settle;
    if (!settle) return;
    this.settle = null;
    clearTimeout(this.timer);
    settle(choice);
  }
}
