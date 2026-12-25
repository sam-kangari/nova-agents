import assert from "node:assert/strict";
import { test } from "node:test";
import { parseResult, stuckReason, summaryOf } from "../../src/window/lib/result.ts";
import { task } from "./helpers.ts";

const RESULT = `## RESULT
Status: done
Summary: Built the form.
It keeps its values.
Files changed:
- web/form.tsx
- web/form.test.tsx
Verify:
- npm test -> 48 passed
Notes for architect:
- none`;

test("a result is split into its parts", () => {
  const parsed = parseResult(RESULT)!;
  assert.deepEqual(parsed.parts.map((p) => p.name), ["Status", "Summary", "Files changed", "Verify", "Notes for architect"]);
  assert.deepEqual(parsed.parts[1]!.lines, ["Built the form.", "It keeps its values."]);
  assert.deepEqual(parsed.parts[2]!.lines, ["web/form.tsx", "web/form.test.tsx"]);
  assert.equal(parsed.before, "");
});

test("text before the heading is kept, and bold labels are read", () => {
  const parsed = parseResult("I looked around.\n\n## RESULT\n**Status:** partial\n**Summary**: half")!;
  assert.equal(parsed.before, "I looked around.");
  assert.deepEqual(parsed.parts.map((p) => p.lines[0]), ["partial", "half"]);
});

test("plain text is not a result", () => {
  assert.equal(parseResult("Timed out after 45 minutes"), null);
  assert.equal(parseResult("## RESULT\n"), null);
  assert.equal(summaryOf("Timed out after 45 minutes"), "Timed out after 45 minutes");
  assert.equal(summaryOf(RESULT), "Built the form.");
});

test("why a task is stuck", () => {
  const notes = [{ from: "gemini", ts: 1, text: "BLOCKED: the file is missing" }];
  assert.equal(stuckReason(task("T-1", { status: "blocked", notes })), "the file is missing");
  assert.equal(stuckReason(task("T-1", { status: "blocked" })), "No reason given");
  assert.equal(stuckReason(task("T-1", { status: "failed" })), "The worker stopped with an error");
  assert.equal(stuckReason(task("T-1", { status: "review", result: "x" })), "");
});
