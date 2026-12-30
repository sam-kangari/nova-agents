// Every keyboard shortcut in the window. The sheet shows this list.

export interface ShortcutGroup {
  title: string;
  note?: string;
  /** Each entry of `keys` does the same thing. */
  rows: { keys: string[]; does: string }[];
}

export const SHORTCUTS: readonly ShortcutGroup[] = [
  {
    title: "Anywhere",
    rows: [
      { keys: ["1", "2", "3", "4", "5"], does: "Open Team, Board, History, Agents or Insights" },
      { keys: ["N"], does: "New task" },
      { keys: ["/"], does: "Search the board or history" },
      { keys: ["?"], does: "Show these shortcuts" },
      { keys: ["Esc"], does: "Close the panel, sheet or question" },
      { keys: ["⌘ +", "⌘ −", "⌘ 0"], does: "Zoom in, zoom out, actual size" },
      { keys: ["⌃ ⌘ F"], does: "Full screen" },
      { keys: ["⌘ M"], does: "Minimize the window" },
      { keys: ["⌘ H", "⌥ ⌘ H"], does: "Hide this app, or hide the others" },
      { keys: ["⌘ Q"], does: "Quit" },
    ],
  },
  {
    title: "Task panel",
    rows: [
      { keys: ["A"], does: "Approve a task in review" },
      { keys: ["R"], does: "Send back a task in review, or queue a blocked or failed one again" },
      { keys: ["←", "→"], does: "Previous or next tab, on the tab row" },
      { keys: ["Home", "End"], does: "First or last tab, on the tab row" },
      { keys: ["Esc"], does: "Leave editing or sending back, then close" },
    ],
  },
  {
    title: "Board",
    rows: [
      { keys: ["←", "→", "↑", "↓"], does: "Move between cards" },
      { keys: ["Return", "Space"], does: "Open the card" },
      { keys: ["A"], does: "Approve the card in review" },
      { keys: ["R"], does: "Send back a card in review, or queue a blocked or failed one again" },
      { keys: ["⌥ ↑", "⌥ ↓"], does: "Move a queued task up or down" },
      { keys: ["⇧ F10"], does: "Card menu. Arrows move in it, Esc closes it" },
    ],
  },
  {
    title: "Architect terminal",
    note: "All other keys go to the architect’s own command line.",
    rows: [
      { keys: ["⌃ Tab"], does: "Leave the terminal" },
      { keys: ["⌘ C", "⌘ V"], does: "Copy and paste" },
    ],
  },
  {
    title: "Forms",
    rows: [
      { keys: ["Return"], does: "From a one-line field: send the goal, add or save" },
      { keys: ["⌘ Return", "⌃ Return"], does: "Send a note that sends a task back or continues it" },
      { keys: ["Esc"], does: "Close a form, or go from a typed model name back to the list" },
      { keys: ["⌘ Z", "⇧ ⌘ Z"], does: "Undo and redo" },
      { keys: ["⌘ X", "⌘ C", "⌘ V", "⌘ A"], does: "Cut, copy, paste, select all" },
      { keys: ["⌥ ⇧ ⌘ V"], does: "Paste as plain text" },
    ],
  },
];

export function shortcutsForPlatform(platform: "darwin" | "linux"): readonly ShortcutGroup[] {
  if (platform === "darwin") return SHORTCUTS;
  return SHORTCUTS.map((group) => ({
    ...group,
    rows: group.rows.filter((row) => !row.does.startsWith("Hide this app")).map((row) => {
      let keys = row.keys.map((key) => key.replaceAll("⌘", "Ctrl").replaceAll("⌃", "Ctrl")
        .replaceAll("⌥", "Alt").replaceAll("⇧", "Shift").replaceAll("Return", "Enter"));
      if (row.does === "Full screen") keys = ["F11"];
      if (row.does === "Copy and paste") keys = ["Ctrl Shift C", "Ctrl Shift V"];
      if (row.does === "Paste as plain text") keys = ["Ctrl Shift V"];
      return { ...row, keys: [...new Set(keys)] };
    }),
  }));
}

/** The letter of a key that may act on a task, or null. Held and modified keys never do. */
export function actionKey(event: {
  key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; repeat: boolean;
}): "a" | "r" | null {
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.repeat) return null;
  const key = event.key.toLowerCase();
  return key === "a" || key === "r" ? key : null;
}

export const isTyping = (target: EventTarget | null): boolean =>
  (target as Element | null)?.matches?.("input, textarea, select, [contenteditable]") ?? false;
