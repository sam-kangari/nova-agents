import assert from "node:assert/strict";
import { test } from "node:test";
import { isClaudeWorker, logoOf, logoOfType, lookOf, modelsFor, newAgentProblems } from "../../src/window/lib/agents.ts";
import { agent, snapshotWith, task } from "./helpers.ts";

const team = [agent("codex", { type: "codex" }), agent("gemini", { type: "gemini" }),
  agent("sonnet", { type: "claude", bin: "claude" })];

test("every agent on a full team has its own colour and shape", () => {
  const agents = [...team, ...["local", "b", "c", "d", "e"].map((id) => agent(id))];
  const looks = [...agents.map((a) => a.id), "any"].map((id) => lookOf(id, agents));
  assert.equal(new Set(looks.map((l) => l.tone)).size, looks.length);
  assert.equal(new Set(looks.map((l) => l.shape)).size, looks.length);
  assert.deepEqual(lookOf("local", agents), { tone: "local", shape: "triangle", letter: "L" });
  assert.deepEqual(lookOf("gone", agents), { tone: "any", shape: "circle", letter: "G" });
});

test("an agent wears the logo of what it runs on", () => {
  const agents = [...team, agent("reviewer", { type: "claude" }), agent("second", { type: "codex" }),
    agent("flash", { type: "gemini" })];
  const logos = agents.map((a) => logoOf(a.id, agents));
  assert.deepEqual(logos, ["openai", "gemini", "claude", "claude", "openai", "gemini"]);
  assert.deepEqual(["codex", "gemini", "sonnet"].map((id) => logoOf(id, [])), ["openai", "gemini", "claude"]);
  assert.deepEqual((["codex", "gemini", "claude"] as const).map(logoOfType), ["openai", "gemini", "claude"]);
});

test("every other agent keeps its letter", () => {
  const agents = [agent("llama", { type: "ollama" }), agent("studio", { type: "lmstudio" }),
    agent("mine", { type: "custom" })];
  for (const id of ["llama", "studio", "mine", "any", "gone"]) assert.equal(logoOf(id, agents), undefined, id);
});

test("a Claude worker is known by its type or its program", () => {
  assert.ok(isClaudeWorker(team[2]!));
  assert.ok(isClaudeWorker(agent("x", { type: "custom", bin: "/opt/homebrew/bin/claude" })));
  assert.ok(!isClaudeWorker(agent("x", { type: "custom", bin: "claude-wrapper" })));
  assert.ok(!isClaudeWorker(team[0]!));
});

test("models offered are those in use for the type, and installed ones for Ollama", () => {
  const agents = [...team, agent("local"), agent("studio", { type: "lmstudio" })];
  const snapshot = snapshotWith(agents, [
    task("T-0001", { to: "codex", model: "gpt-old", runs: [{ agent: "codex", model: "gpt-run", effort: "low", started: 1, finished: 2, outcome: "done" }] }),
    task("T-0002", { to: "gemini", model: "gem-x" }),
  ]);
  assert.deepEqual(modelsFor(snapshot, "codex", ["llama3"]), ["codex-model", "gpt-old", "gpt-run"]);
  assert.deepEqual(modelsFor(snapshot, "ollama", ["llama3", "local-model"]), ["local-model", "llama3"]);
  assert.deepEqual(modelsFor(snapshot, "lmstudio", ["llama3"]), ["studio-model"]);
});

test("a new agent's name and model are checked before the engine is asked", () => {
  assert.deepEqual(newAgentProblems("local2", "qwen2.5-coder:14b", team), {});
  assert.match(newAgentProblems("", "", team).id!, /name/);
  assert.match(newAgentProblems("Local", "m", team).id!, /small letters/);
  assert.match(newAgentProblems("codex", "m", team).id!, /already exists/);
  assert.match(newAgentProblems("any", "m", team).id!, /taken/);
  assert.match(newAgentProblems("ok", "-flag", team).model!, /no spaces/);
});
