import assert from "node:assert/strict";
import { test } from "node:test";
import { expectChatId, expectGoal, expectStatus, MAX_GOAL_CHARS, ValidationError } from "../src/main/validate.ts";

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

test("a chat id can never become an option or a path", () => {
  for (const id of ["a", "0199a1b2-3c4d-7e8f", "conv_1.2", "x".repeat(128)]) assert.equal(expectChatId(id), id);
  for (const id of ["", "-x", "--last", ".hidden", "../up", "a/b", "a b", "a\n", "x".repeat(129), 7, undefined]) {
    assert.throws(() => expectChatId(id), ValidationError, String(id));
  }
});
