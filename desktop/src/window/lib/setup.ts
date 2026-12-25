// The words for the welcome screen. The app shows the steps; it runs none.
import type { ProjectStatus } from "../../shared/types.ts";

export interface SetupSteps {
  title: string;
  text: string;
  commands: string[];
}

/** One word for a shell, whatever the folder is called. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function setupSteps(status: Exclude<ProjectStatus, "ready">, folder: string): SetupSteps {
  const enter = `cd ${shellQuote(folder)}`;
  if (status === "notInstalled") {
    return {
      title: "Nova Agents is not installed in this folder",
      text: "Run these in Terminal, then check again.",
      commands: [enter, "git clone https://github.com/sam-kangari/nova-agents.git .orchestra", "bash .orchestra/install.sh"],
    };
  }
  return {
    title: "Nova Agents in this folder is too old for the app",
    text: "Run these in Terminal to update it, then check again.",
    commands: [enter, "git -C .orchestra pull", "bash .orchestra/install.sh"],
  };
}

export interface Tool {
  bin: string;
  used: string;
  /** How to sign in: what to run in the shell, then what to type inside the tool. */
  login?: { run: string; then?: string };
}

export const TOOLS: readonly Tool[] = [
  { bin: "claude", used: "the architect", login: { run: "claude", then: "/login" } },
  { bin: "codex", used: "codex", login: { run: "codex login" } },
  { bin: "agy", used: "gemini", login: { run: "agy login" } },
  { bin: "ollama", used: "local models" },
  { bin: "python3", used: "the engine" },
  { bin: "git", used: "seeing changes" },
];
