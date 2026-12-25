// What the window hears from the bridge, and the clock.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Agent, ArchitectNudge, ArchitectState, Bridge, BoardState, TeamState } from "../../shared/types.ts";
import { plainLine } from "../lib/log.ts";

const MAX_LAST_LINE = 240;

export function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error || "Unknown error");
}

export function trimLastLine(text: string): string {
  const line = plainLine(text).trim();
  return line.length > MAX_LAST_LINE ? line.slice(0, MAX_LAST_LINE) : line;
}

/** Reads a value once and then follows its changes. A change that comes first wins. */
function useFollowed<T>(
  read: () => Promise<T>,
  listen: (listener: (value: T) => void) => () => void,
  onError: (error: unknown) => T,
) {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    let heard = false;
    let gone = false;
    const off = listen((next) => {
      heard = true;
      setValue(() => next);
    });
    read().then((first) => {
      if (!heard && !gone) setValue(() => first);
    }, (error: unknown) => {
      if (!heard && !gone) setValue(() => onError(error));
    });
    return () => {
      gone = true;
      off();
    };
  }, []);
  return [value, setValue] as const;
}

export const useBoard = (bridge: Bridge) =>
  useFollowed<BoardState>(bridge.board.current, bridge.board.onChange, (error) => ({
    snapshot: null, stale: true, error: errorText(error),
  }));
export const useTeam = (bridge: Bridge) =>
  useFollowed<TeamState>(bridge.team.state, bridge.team.onState, (error) => ({
    status: "failed", message: errorText(error),
  }));
export const useArchitect = (bridge: Bridge) =>
  useFollowed<ArchitectState>(bridge.architect.state, bridge.architect.onState, (error) => ({
    status: "failed", message: errorText(error),
  }));
export const useNudges = (bridge: Bridge) =>
  useFollowed<ArchitectNudge[]>(bridge.architect.nudges, bridge.architect.onNudges, () => []);

/** The last line each agent's worker printed. Output can flood, so it is drawn twice a second. */
export function useLastLines(bridge: Bridge, agents: readonly Agent[]): Record<string, string> {
  const [lines, setLines] = useState<Record<string, string>>({});
  const next = useRef<Record<string, string>>({});
  const ids = agents.map((a) => a.id).join(" ");

  useEffect(() => {
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reset = new Set<string>();
    const flushNow = () => {
      clearTimeout(timer);
      timer = undefined;
      setLines({ ...next.current });
    };
    const keep = (agent: string, text: string) => {
      const line = trimLastLine(text);
      if (!line) return;
      next.current[agent] = line;
      timer ??= setTimeout(() => {
        timer = undefined;
        setLines({ ...next.current });
      }, 500);
    };
    const off = bridge.team.onEvent((event) => {
      if (event.type === "worker_output") {
        keep(event.agent, event.text);
      } else if (event.type === "worker_started") {
        reset.add(event.agent);
        delete next.current[event.agent];
        flushNow();
      } else if (event.type === "started") {
        for (const id of ids.split(" ").filter(Boolean)) reset.add(id);
        next.current = {};
        flushNow();
      }
    });
    for (const id of ids.split(" ").filter(Boolean)) {
      bridge.team.output(id).then((output) => {
        if (gone || reset.has(id) || next.current[id] !== undefined || !output.length) return;
        keep(id, output.findLast((l) => plainLine(l).trim()) ?? "");
      }, () => {});
    }
    return () => {
      gone = true;
      clearTimeout(timer);
      off();
    };
  }, [ids]);
  return lines;
}

const listeners = new Set<() => void>();
let seconds = Date.now() / 1000;
let ticker: ReturnType<typeof setInterval> | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  seconds = Date.now() / 1000;
  ticker ??= setInterval(() => {
    seconds = Date.now() / 1000;
    for (const call of listeners) call();
  }, 1000);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      clearInterval(ticker);
      ticker = undefined;
    }
  };
}

/** Seconds since 1970, updated once a second. */
export const useNow = () => useSyncExternalStore(subscribe, () => seconds);

export type Theme = "system" | "light" | "dark";
const THEME_KEY = "nova-theme";

export function useTheme(forced?: Theme) {
  const [theme, setTheme] = useState<Theme>(() => {
    if (forced) return forced;
    try {
      const saved = localStorage.getItem(THEME_KEY);
      return saved === "light" || saved === "dark" ? saved : "system";
    } catch {
      return "system";
    }
  });
  // Set while rendering, so that the terminal reads the new colours in its effect.
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  const choose = (next: Theme) => {
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // Private storage is off: the choice lasts until the window closes.
    }
    setTheme(next);
  };
  return [theme, choose] as const;
}
