// How each agent looks, which can run in this app, and which models to offer.
import type { Agent, Snapshot } from "../../shared/types.ts";
import type { LogoName } from "./logos.ts";

export type Shape = "square" | "diamond" | "circle" | "triangle" | "hexagon" | "pentagon" | "wedge" | "cross" | "arch";

export interface Look {
  /** The colour token `--agent-<tone>`. */
  tone: string;
  shape: Shape;
  letter: string;
}

const BUILTIN: Record<string, { tone: string; shape: Shape }> = {
  codex: { tone: "codex", shape: "square" },
  gemini: { tone: "gemini", shape: "diamond" },
  sonnet: { tone: "sonnet", shape: "circle" },
};

/** Added agents take these in the order the board lists them. */
const ADDED: { tone: string; shape: Shape }[] = [
  { tone: "local", shape: "triangle" },
  { tone: "extra1", shape: "pentagon" },
  { tone: "extra2", shape: "wedge" },
  { tone: "extra3", shape: "cross" },
  { tone: "extra4", shape: "arch" },
];

export function lookOf(id: string, agents: readonly Agent[]): Look {
  if (id === "any") return { tone: "any", shape: "hexagon", letter: "?" };
  const letter = id.charAt(0).toUpperCase();
  const builtin = BUILTIN[id];
  if (builtin) return { ...builtin, letter };
  const at = agents.filter((a) => !BUILTIN[a.id]).findIndex((a) => a.id === id);
  if (at < 0) return { tone: "any", shape: "circle", letter };
  return { ...ADDED[at % ADDED.length]!, letter };
}

/** What an agent runs on, for those with a logo of their own. Others keep a letter. */
const LOGO_OF_TYPE: Partial<Record<Agent["type"], LogoName>> = { codex: "openai", gemini: "gemini", claude: "claude" };
const BUILTIN_TYPE: Record<string, Agent["type"]> = { codex: "codex", gemini: "gemini", sonnet: "claude" };

export const logoOfType = (type: Agent["type"] | undefined): LogoName | undefined => type && LOGO_OF_TYPE[type];

export function logoOf(id: string, agents: readonly Agent[]): LogoName | undefined {
  if (id === "any") return undefined;
  return logoOfType(agents.find((a) => a.id === id)?.type ?? BUILTIN_TYPE[id]);
}

export const agentName = (id: string): string => (id === "any" ? "Any agent" : id);

export const OFF_IN_APP =
  "Off in this app. Claude works here as the architect. As a background agent it needs an API key, which this preview does not support yet.";
export const OFF_IN_APP_TASK = "This agent is off in the app. Give the task to another agent.";

/** The app starts no Claude worker: neither the type nor the program. */
export function isClaudeWorker(agent: Agent): boolean {
  return agent.type === "claude" || agent.bin.slice(agent.bin.lastIndexOf("/") + 1) === "claude";
}

export const AGENT_ID = /^[a-z][a-z0-9_-]{0,15}$/;
export const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;
const RESERVED = ["architect", "claude", "user", "any", "all", "codex", "gemini", "sonnet"];
export const MAX_AGENTS = 8;

/** What is wrong with a new agent's fields, or nothing. */
export function newAgentProblems(id: string, model: string, agents: readonly Agent[]): { id?: string; model?: string } {
  const problems: { id?: string; model?: string } = {};
  if (!id) problems.id = "Give the agent a name.";
  else if (!AGENT_ID.test(id)) {
    problems.id = "Use up to 16 small letters, digits, - or _, starting with a letter.";
  } else if (agents.some((a) => a.id === id)) problems.id = "An agent with that name already exists.";
  else if (RESERVED.includes(id)) problems.id = "That name is taken by the app. Pick another.";
  if (!model) problems.model = "Pick a model or type its name.";
  else if (!MODEL_NAME.test(model)) problems.model = "Use letters, digits, and . _ : / - with no spaces.";
  return problems;
}

/**
 * The models to offer for one kind of agent: those the board already uses for it,
 * and for Ollama the ones installed on this computer.
 */
export function modelsFor(snapshot: Snapshot, type: Agent["type"], local: readonly string[]): string[] {
  const names = new Set<string>();
  const ids = new Set<string>();
  for (const agent of snapshot.agents) {
    if (agent.type !== type) continue;
    ids.add(agent.id);
    for (const cell of Object.values(agent.models)) if (cell.model) names.add(cell.model);
  }
  for (const task of snapshot.tasks) {
    if (task.model && ids.has(task.to)) names.add(task.model);
    for (const run of task.runs ?? []) if (run.model && ids.has(run.agent)) names.add(run.model);
  }
  if (type === "ollama") for (const name of local) names.add(name);
  return [...names].filter((name) => MODEL_NAME.test(name));
}
