import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const windowDir = join(import.meta.dirname, "../../src/window");
const stylesDir = join(windowDir, "styles");
const tokensCss = readFileSync(join(stylesDir, "tokens.css"), "utf8");

function parseTokens(css: string): { light: Record<string, string>; dark: Record<string, string> } {
  const light: Record<string, string> = {};
  const dark: Record<string, string> = {};
  for (const match of css.matchAll(/--([a-z0-9-]+):\s*light-dark\((#[0-9a-fA-F]{6}),\s*(#[0-9a-fA-F]{6})\)/g)) {
    light[match[1]!] = match[2]!;
    dark[match[1]!] = match[3]!;
  }
  return { light, dark };
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

function contrast(fg: string, bg: string): number {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test("all text and surface token pairs meet at least 4.5 to 1 contrast in light and dark", () => {
  const { light, dark } = parseTokens(tokensCss);
  const pairs: [string, string][] = [
    ["text", "bg"], ["text", "rail"], ["text", "surface"], ["text", "surface-2"],
    ["text", "accent-soft"], ["text", "turn-soft"], ["text", "danger-soft"], ["text", "ok-soft"], ["text", "run-soft"],
    ["text", "diff-add"], ["text", "diff-del"],
    ["text-2", "bg"], ["text-2", "rail"], ["text-2", "surface"], ["text-2", "surface-2"],
    ["text-2", "accent-soft"], ["text-2", "turn-soft"], ["text-2", "danger-soft"], ["text-2", "ok-soft"], ["text-2", "run-soft"],
    ["accent", "bg"], ["accent", "rail"], ["accent", "surface"], ["accent", "surface-2"], ["accent", "accent-soft"],
    ["on-accent", "accent"], ["on-accent", "accent-hover"],
    ["turn", "bg"], ["turn", "rail"], ["turn", "surface"], ["turn", "surface-2"], ["turn", "turn-soft"],
    ["danger", "bg"], ["danger", "rail"], ["danger", "surface"], ["danger", "surface-2"], ["danger", "danger-soft"],
    ["on-danger", "danger"],
    ["ok", "bg"], ["ok", "rail"], ["ok", "surface"], ["ok", "surface-2"], ["ok", "ok-soft"],
    ["run", "bg"], ["run", "rail"], ["run", "surface"], ["run", "surface-2"], ["run", "run-soft"],
    ["surface", "text"],
    ["on-agent", "agent-codex"], ["on-agent", "agent-gemini"], ["on-agent", "agent-sonnet"],
    ["on-agent", "agent-local"], ["on-agent", "agent-any"],
    ["on-agent", "agent-extra1"], ["on-agent", "agent-extra2"], ["on-agent", "agent-extra3"], ["on-agent", "agent-extra4"],
  ];
  for (const [fg, bg] of pairs) {
    assert.ok(light[fg] && light[bg], `missing light token for ${fg} on ${bg}`);
    assert.ok(dark[fg] && dark[bg], `missing dark token for ${fg} on ${bg}`);
    const rl = contrast(light[fg]!, light[bg]!);
    const rd = contrast(dark[fg]!, dark[bg]!);
    assert.ok(rl >= 4.5, `light contrast too low for ${fg} on ${bg}: ${rl.toFixed(2)}`);
    assert.ok(rd >= 4.5, `dark contrast too low for ${fg} on ${bg}: ${rd.toFixed(2)}`);
  }
});

test("the logos meet 3 to 1 on every surface they sit on, in light and dark", () => {
  const themes = parseTokens(tokensCss);
  for (const [theme, tokens] of Object.entries(themes)) {
    for (const logo of ["logo-openai", "logo-gemini", "logo-claude"]) {
      for (const surface of ["bg", "rail", "surface", "surface-2", "accent-soft"]) {
        const ratio = contrast(tokens[logo]!, tokens[surface]!);
        assert.ok(ratio >= 3, `${theme} contrast too low for ${logo} on ${surface}: ${ratio.toFixed(2)}`);
      }
    }
  }
});

test("stylesheets outside tokens.css use only design tokens for colours", () => {
  const files = readdirSync(stylesDir).filter((f) => f.endsWith(".css") && f !== "tokens.css");
  for (const file of files) {
    const css = readFileSync(join(stylesDir, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, `${file} has a raw hex colour`);
    assert.doesNotMatch(css, /\b(?:rgb|rgba|hsl|hsla)\s*\(/, `${file} has a raw rgb/hsl colour`);
  }
});

test("only real active states loop in CSS", () => {
  const files = readdirSync(stylesDir).filter((f) => f.endsWith(".css"));
  const loops: string[] = [];
  for (const file of files) {
    const css = readFileSync(join(stylesDir, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const line of css.split("\n")) {
      if (/\binfinite\b/.test(line)) loops.push(`${file}: ${line.trim()}`);
    }
  }
  assert.equal(loops.length, 5, `unexpected infinite animations:\n${loops.join("\n")}`);
});

test("history Continue stays visible and never hides with opacity or visibility", () => {
  const appCss = readFileSync(join(stylesDir, "app.css"), "utf8");
  const rule = appCss.match(/\.history-continue\s*\{[^}]*\}/)?.[0] ?? "";
  assert.ok(rule, "missing .history-continue rule");
  assert.doesNotMatch(rule, /\bopacity\s*:\s*0|\bvisibility\s*:\s*hidden|\bdisplay\s*:\s*none/);
});

test("touched UI files contain no em or en dashes", () => {
  for (const folder of ["screens", "task", "components"]) {
    for (const file of readdirSync(join(windowDir, folder)).filter((f) => f.endsWith(".tsx"))) {
      const src = readFileSync(join(windowDir, folder, file), "utf8");
      assert.doesNotMatch(src, /[\u2013\u2014]/, `${folder}/${file} contains an em or en dash`);
    }
  }
});
