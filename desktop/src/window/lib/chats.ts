// Saved chats with the architect: the list, their names, and why one did not open.
import type { Architect, ArchitectChat, ArchitectState } from "../../shared/types.ts";

/** Newest first. Null when the engine is too old to save chats: then nothing about them shows. */
export function chatList(architect: Architect): ArchitectChat[] | null {
  return Array.isArray(architect.chats) ? [...architect.chats].sort((a, b) => b.last - a.last) : null;
}

export const chatTitle = (chat: ArchitectChat): string => chat.title.trim() || "Untitled chat";

/** Why a saved chat did not open, or null when that is not what happened. */
export function reopenProblem(state: ArchitectState | null): string | null {
  if (state?.status === "failed") return state.reopenFailed ? state.message : null;
  if (state?.status !== "ended" || !state.reopenFailed) return null;
  return state.code === 4
    ? "That chat is no longer in the list."
    : "The command line may have deleted it. Its message is above.";
}
