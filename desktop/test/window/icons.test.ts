import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ICON_PARTS } from "../../src/window/lib/icons.ts";
import type { IconPart } from "../../src/window/lib/icons.ts";
import { STAGES, STATUS_WORDS } from "../../src/window/lib/tasks.ts";

const icons: [string, readonly IconPart[]][] = Object.entries(ICON_PARTS);
const css = readFileSync(join(import.meta.dirname, "../../src/window/styles/icons.css"), "utf8");

test("every state and column has an icon of its own name", () => {
  for (const name of [...Object.keys(STATUS_WORDS), ...STAGES.map((stage) => stage.id)]) assert.ok(name in ICON_PARTS, name);
});

test("no two icons are drawn alike, and part names are not repeated", () => {
  const drawings = icons.map(([, parts]) => parts.map((p) => `${p.d} ${p.faint ?? ""} ${p.solid ?? ""}`).join("|"));
  assert.equal(new Set(drawings).size, icons.length);
  for (const [name, parts] of icons) assert.equal(new Set(parts.map((p) => p.name)).size, parts.length, name);
});

test("every icon has a motion", () => {
  for (const [name] of icons) assert.match(css, new RegExp(`\\.i-${name}(?![\\w-])`), name);
});

test("every motion names a part that exists", () => {
  for (const [, name, partName] of css.matchAll(/\.i-([\w-]+)(?:\.m-\w+)?\s*>\s*\.p-(\w+)/g)) {
    const parts = icons.find(([icon]) => icon === name)?.[1] ?? [];
    assert.ok(parts.some((p) => p.name === partName), `${name} has no part ${partName}`);
  }
});

test("a line that draws itself can", () => {
  for (const rule of css.matchAll(/([^{}]+)\{[^}]*--hover:\s*icon-draw[^}]*\}/g)) {
    for (const [, name, partName] of rule[1]!.matchAll(/\.i-([\w-]+)\s*>\s*\.p-(\w+)/g)) {
      const found = icons.find(([icon]) => icon === name)![1].find((p) => p.name === partName)!;
      assert.equal(found.draw, true, `${name} ${partName}`);
    }
  }
});

test("only transform, opacity and stroke-dashoffset move", () => {
  const all = [...css.matchAll(/@keyframes [\w-]+ \{((?:[^{}]*\{[^}]*\})+)\s*\}/g)];
  assert.equal(all.length, css.split("@keyframes ").length - 1);
  for (const [, body] of all) {
    for (const [, property] of body!.matchAll(/([a-z-]+):/g)) {
      assert.match(property!, /^(transform|opacity|stroke-dashoffset)$/);
    }
  }
});

test("hover and keyboard focus are asked of the button itself", () => {
  // A line break in the middle of a selector would mean "inside", and nothing would move.
  const rules = css.match(/^ *:where\(\.btn[^{]*\{/gm) ?? [];
  assert.equal(rules.length, 2);
  for (const rule of rules) assert.match(rule, /\.next\):where\(:hover, :focus-visible\):where\(:not\(:disabled\)\) \.icon/);
});
