// Turns a refused engine call into a sentence a person can act on.
import { CODE_NOT_RUN } from "../../shared/types.ts";
import type { Result } from "../../shared/types.ts";

const KNOWN: [RegExp, string][] = [
  [/task is running/i, "This task is running. Stop it first."],
  [/not running; left unchanged/i, "This task changed in the meantime. Look at it again."],
  [/no such task in trash/i, "This task can no longer be restored."],
  [/no such task/i, "That task no longer exists."],
  [/no such dependency/i, "One of the tasks it should wait for no longer exists."],
  [/circular dependencies|cannot depend on itself/i, "Tasks cannot wait for each other in a circle."],
  [/no such agent/i, "That agent no longer exists."],
  [/agent already exists/i, "An agent with that name already exists."],
  [/invalid or reserved agent id/i, "That name cannot be used. Pick another."],
  [/at most 8 agents/i, "There is room for 8 agents. Remove one first."],
  [/has queued, blocked, or running tasks/i, "This agent still has tasks. Give them to another agent first."],
  [/built-in agents cannot be changed or removed/i, "This agent comes with Nova Agents. You can turn it off."],
  [/not a model name|invalid model/i, "That is not a model name. Use letters, digits, and . _ : / - with no spaces."],
];

export function plainError(result: Result & { ok: false }): string {
  if (result.code === CODE_NOT_RUN) return `The engine did not answer. Try again. (${result.message})`;
  const known = KNOWN.find(([pattern]) => pattern.test(result.message));
  if (known) return known[1];
  const text = result.message.trim();
  if (!text) return "That did not work. Try again.";
  return `That did not work: ${text.replace(/\.$/, "")}.`;
}

/** The unfinished tasks that wait for a task that was to be removed, if that was the reason. */
export function dependentsIn(message: string): string[] | null {
  const found = /unfinished tasks depend on T-\d+: ([^;]+)/i.exec(message);
  return found ? found[1]!.match(/T-\d+/g) : null;
}
