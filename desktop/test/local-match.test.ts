import assert from "node:assert/strict";
import { test } from "node:test";
import { rankLocal } from "../src/core/local-match.ts";
import type { Machine } from "../src/shared/types.ts";

function apple(memoryGb: number, freeDiskGb: number | null = null): Machine {
  return { chip: "Apple", arch: "arm64", memoryGb, gpu: { kind: "apple", name: "Apple", memoryGb }, freeDiskGb };
}

test("16 GB Apple keeps a tight pick ahead of a smaller good fit", () => {
  const match = rankLocal(apple(16), [], "missing");
  assert.equal(match.usableGb, 10.7);
  assert.equal(match.contextTokens, 64000);
  assert.equal(match.best, "qwen3.5:9b");
  assert.equal(match.models[0].needGb, 10.6);
  assert.deepEqual(match.models.slice(0, 4).map((m) => m.fit), ["tight", "tight", "good", "no"]);
  assert.equal(match.models.length, 10);
});

test("64 GB Apple reserves a quarter of memory and preserves catalog order", () => {
  const match = rankLocal(apple(64), [], "ready");
  assert.equal(match.usableGb, 48);
  assert.equal(match.best, "qwen4:35b-a3b");
  assert.equal(match.models[0].fit, "tight");
  assert.equal(match.models[1].fit, "good");
  assert.deepEqual(match.models.slice(-2).map((m) => m.needGb), [60, 71]);
});

test("24 GB NVIDIA uses the card first and falls back to main memory", () => {
  const gpu = { kind: "nvidia", name: "RTX", memoryGb: 24 } as const;
  const match = rankLocal({ ...apple(64), arch: "x64", chip: "CPU", gpu }, [], "off");
  assert.equal(match.usableGb, 23);
  assert.equal(match.best, "qwen3-coder:30b");
  assert.deepEqual(match.models.slice(0, 3).map((m) => m.fit), ["tight", "tight", "good"]);
  assert.deepEqual(match.models.filter((m) => m.fit === "slow").map((m) => m.needGb), [24]);
  assert.equal(match.models[7].fit, "no");
});

test("CPU fits are smallest first and insufficient memory gives no suggestion", () => {
  const cpu = { ...apple(32), gpu: null };
  const match = rankLocal(cpu, [], "ready");
  assert.equal(match.best, "qwen3.5:4b");
  assert.deepEqual(match.models.filter((m) => m.fit === "slow").map((m) => m.needGb), [6, 10.2, 10.6]);
  assert.equal(rankLocal({ ...cpu, memoryGb: 8 }, [], "ready").best, null);
});

test("disk space limits downloads and an installed default tag needs no download", () => {
  assert.equal(rankLocal(apple(16, 7.2), [], "off").best, "gemma4:12b-it-qat");
  assert.equal(rankLocal(apple(16, 0), [], "ready").best, null);
  const match = rankLocal(apple(96, 0), ["qwen3-coder-next"], "ready");
  assert.equal(match.best, "qwen3-coder-next:latest");
  assert.equal(match.models[0].diskOk, false);
  assert.equal(match.models[1].installed, true);
  assert.equal(match.models[1].diskOk, true);
});
