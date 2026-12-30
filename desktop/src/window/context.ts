// What every screen of an open project can reach.
import { createContext, useContext, useRef, useState } from "react";
import { CODE_NOT_RUN } from "../shared/types.ts";
import type { Agent, ArchitectState, Bridge, Result, Snapshot } from "../shared/types.ts";
import type { Theme } from "./components/hooks.ts";
import type { RunState } from "./lib/team.ts";

export type Screen = "team" | "board" | "history" | "agents" | "insights";
export type Tab = "brief" | "log" | "changes" | "result" | "history";
export type DrawerMode = "view" | "edit" | "sendBack";
export interface OpenTask {
  id: string;
  tab: Tab;
  mode: DrawerMode;
  /** Optional CSS selector inside the panel to focus when opened. */
  focus?: string;
}

export interface Shell {
  bridge: Bridge;
  snapshot: Snapshot;
  /** The board may be out of date, so nothing can be changed. */
  stale: boolean;
  canWrite: boolean;
  team: RunState;
  architect: ArchitectState | null;
  lines: Record<string, string>;
  theme: Theme;
  setTheme(theme: Theme): void;
  screen: Screen;
  go(screen: Screen): void;
  open: OpenTask | null;
  openTask(id: string, options?: { tab?: Tab; mode?: DrawerMode; focus?: string }): void;
  setOpen(open: OpenTask): void;
  closeTask(): void;
  newTask(): void;
  /** Shows the Team screen and reopens a saved chat there. Ask first if a CLI runs. */
  continueChat(id: string): void;
  switchProject(): void;
  /** A Claude worker: the app never starts one. */
  offInApp(agent: Agent | undefined): boolean;
  /** Typed text, kept until it is saved or thrown away on purpose. */
  drafts: Map<string, unknown>;
}

export const ShellContext = createContext<Shell | null>(null);
export const useShell = (): Shell => useContext(ShellContext)!;

export function useDraft<T>(key: string, initial: () => T) {
  const { drafts } = useShell();
  const [value, setValue] = useState<T>(() => (drafts.get(key) as T | undefined) ?? initial());
  const set = (next: T) => {
    drafts.set(key, next);
    setValue(next);
  };
  const clear = () => {
    drafts.delete(key);
    setValue(initial());
  };
  return [value, set, clear] as const;
}

/** Runs one call at a time for each key, and never throws. */
export function useCalls() {
  const pending = useRef(new Set<string>());
  return async (key: string, call: () => Promise<Result>): Promise<Result | null> => {
    if (pending.current.has(key)) return null;
    pending.current.add(key);
    try {
      return await call();
    } catch (error) {
      return { ok: false, code: CODE_NOT_RUN, message: (error as Error).message };
    } finally {
      pending.current.delete(key);
    }
  };
}
