import assert from "node:assert/strict";
import { test } from "node:test";
import { expectGoal, expectStatus, MAX_GOAL_CHARS, ValidationError } from "../src/main/validate.ts";

test("a goal that is too long is refused in plain words", () => {
  const longest = "x".repeat(MAX_GOAL_CHARS);
  assert.equal(expectGoal(longest), longest);
  assert.throws(() => expectGoal(`${longest}x`), {
    message: "The goal is too long. Keep it under 65,536 characters.",
  });
  assert.throws(() => expectGoal(5), ValidationError);
});

test("only a known status is accepted", () => {
  assert.equal(expectStatus("review"), "review");
  for (const value of ["", "--force", "Done", undefined, 1]) assert.throws(() => expectStatus(value), ValidationError);
});
