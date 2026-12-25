// The architect's command line. It is made once and stays while screens change.
import { useEffect, useImperativeHandle, useRef } from "react";
import type { Ref } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { Terminal } from "@xterm/xterm";
import type { ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import type { Bridge } from "../../shared/types.ts";
import { createReplay } from "../lib/replay.ts";

export interface TerminalHandle {
  size(): { cols: number; rows: number };
  /** Empties the screen, before a new run of the CLI. */
  reset(): void;
  focus(): void;
}

interface Props {
  ref: Ref<TerminalHandle>;
  bridge: Bridge;
  running: boolean;
  theme: string;
  /** The keyboard way out: inside, Tab belongs to the CLI. */
  onLeave: () => void;
}

const ANSI = [
  "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const;

/** xterm needs real colours; the tokens are `light-dark()`, so the browser resolves them. */
function themeFrom(host: HTMLElement): ITheme {
  const probe = host.appendChild(document.createElement("span"));
  const color = (token: string) => {
    probe.style.color = `var(--${token})`;
    return getComputedStyle(probe).color;
  };
  const theme: ITheme = {
    background: color("surface-2"),
    foreground: color("text"),
    cursor: color("accent"),
    cursorAccent: color("surface-2"),
    selectionBackground: color("accent-soft"),
  };
  for (const name of ANSI) theme[name] = color(`term-${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`);
  probe.remove();
  return theme;
}

export function TerminalPane({ ref, bridge, running, theme, onLeave }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const live = useRef({ running, onLeave });
  live.current = { running, onLeave };

  useImperativeHandle(ref, () => ({
    size: () => ({ cols: terminal.current?.cols ?? 80, rows: terminal.current?.rows ?? 24 }),
    reset: () => terminal.current?.reset(),
    focus: () => { if (live.current.running) terminal.current?.focus(); },
  }), []);

  useEffect(() => {
    const element = host.current!;
    const term = new Terminal({
      allowProposedApi: true,
      fontFamily: getComputedStyle(element).getPropertyValue("--mono"),
      fontSize: 13,
      // CLIs pick colours for a dark screen; this keeps them readable on a light one.
      minimumContrastRatio: 4.5,
      scrollback: 5000,
      theme: themeFrom(element),
    });
    terminal.current = term;
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = "11";
    term.open(element);
    if (term.textarea) {
      term.textarea.setAttribute("aria-label", "Architect terminal. Control Tab leaves it.");
      term.textarea.tabIndex = live.current.running ? 0 : -1;
    }
    term.attachCustomKeyEventHandler((event) => {
      if (event.key !== "Tab" || !event.ctrlKey) return true;
      if (event.type === "keydown") {
        event.preventDefault();
        live.current.onLeave();
      }
      return false;
    });

    let gone = false;
    const replay = createReplay((text, sent, done) => {
      term.write(text, () => {
        if (gone) return;
        if (sent) bridge.architect.drawn(sent);
        done?.();
      });
    });
    const off = bridge.architect.onData(replay.data);
    bridge.architect.history().then(
      (text) => { if (!gone) replay.history(text); },
      () => { if (!gone) replay.history(""); },
    );

    const write = (data: string) => {
      if (live.current.running && !replay.replaying) bridge.architect.write(data);
    };
    term.onData(write);
    term.onBinary(write);
    term.onResize(({ cols, rows }) => { if (live.current.running) bridge.architect.resize(cols, rows); });

    const resize = () => {
      // Hidden screens have no size; fitting then would squash the CLI.
      if (element.clientWidth > 0 && element.clientHeight > 0) fit.fit();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    resize();

    const dark = matchMedia("(prefers-color-scheme: dark)");
    const recolor = () => { term.options.theme = themeFrom(element); };
    dark.addEventListener("change", recolor);

    return () => {
      gone = true;
      off();
      observer.disconnect();
      dark.removeEventListener("change", recolor);
      term.dispose();
      terminal.current = null;
    };
  }, []);

  useEffect(() => {
    terminal.current!.options.theme = themeFrom(host.current!);
  }, [theme]);

  useEffect(() => {
    const term = terminal.current!;
    term.options.disableStdin = !running;
    term.options.cursorBlink = running;
    if (term.textarea) term.textarea.tabIndex = running ? 0 : -1;
    if (!running && host.current?.contains(document.activeElement)) live.current.onLeave();
    // A window that was opened again tells the CLI how big it is now.
    if (running) bridge.architect.resize(term.cols, term.rows);
  }, [running]);

  return <div className="term-host" ref={host} inert={!running} />;
}
