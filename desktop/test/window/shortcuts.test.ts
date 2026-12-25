import assert from "node:assert/strict";
import { test } from "node:test";
import { actionKey, SHORTCUTS } from "../../src/window/lib/shortcuts.ts";

test("no key is listed twice in a group", () => {
  assert.deepEqual(SHORTCUTS.map((g) => g.title), ["Anywhere", "Task panel", "Board", "Architect terminal", "Forms"]);
  for (const group of SHORTCUTS) {
    const keys = group.rows.flatMap((row) => row.keys);
    assert.deepEqual(keys, [...new Set(keys)], group.title);
    assert.equal(new Set(group.rows.map((row) => row.does)).size, group.rows.length, group.title);
  }
});

test("a and r act only as plain single presses", () => {
  const press = (key: string, more = {}) =>
    actionKey({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, ...more });
  assert.equal(press("a"), "a");
  assert.equal(press("R"), "r"); // Caps Lock
  assert.equal(press("n"), null);
  for (const held of ["metaKey", "ctrlKey", "altKey", "shiftKey", "repeat"]) {
    assert.equal(press("a", { [held]: true }), null, held);
  }
});
