import assert from "node:assert/strict";
import { test } from "node:test";
import type { LocalMatch, ModelMatch } from "../../src/shared/types.ts";
import {
  checkedText, diskProblem, FITS, gb, groupModels, listedOn, machineFacts, noBestText, tokens, tooBigSummary, blockedReason,
} from "../../src/window/lib/local-match.ts";

const model = (tag: string, fields: Partial<ModelMatch> = {}): ModelMatch => ({
  model: tag, name: tag.toUpperCase(), about: "", downloadGb: 7.6, needGb: 10.6, fit: "good", installed: false, diskOk: true, ...fields,
});

const match = (models: ModelMatch[], best: string | null): LocalMatch => ({
  machine: { chip: "", arch: "x64", memoryGb: 16, gpu: null, freeDiskGb: null },
  usableGb: 8, contextTokens: 64000, ollama: "ready", best, models, listDate: "2026-12-31",
});

test("every fit has its own words", () => {
  assert.deepEqual(Object.values(FITS).map((f) => f.word), ["Fits well", "Just fits", "Runs, but slowly", "Too big"]);
});

test("sizes, counts and dates are written plainly", () => {
  assert.deepEqual([gb(16), gb(10.72), gb(4.0), gb(512.4)], ["16 GB", "10.7 GB", "4 GB", "512 GB"]);
  assert.deepEqual([tokens(64000), tokens(4000), tokens(128)], ["64,000", "4,000", "128"]);
  assert.equal(listedOn("2026-12-31"), "31 December 2026");
  assert.equal(listedOn("soon"), "soon");
  assert.equal(tooBigSummary(1), "1 model is too big for this computer");
  assert.equal(tooBigSummary(3), "3 models are too big for this computer");
});

test("the computer is described even when the system says little", () => {
  const plain = match([], null).machine;
  assert.deepEqual(machineFacts(plain).map(([, value]) => value),
    ["64-bit Intel or AMD processor", "16 GB", "No graphics chip found for models", "Unknown"]);
  const card = machineFacts({ ...plain, chip: "Ryzen", gpu: { kind: "nvidia", name: "RTX 4090", memoryGb: 24 }, freeDiskGb: 80 });
  assert.deepEqual(card.map(([, value]) => value), ["Ryzen", "16 GB", "RTX 4090, 24 GB", "80 GB"]);
  const apple = machineFacts({ ...plain, arch: "arm64", gpu: { kind: "apple", name: "M1", memoryGb: 16 } });
  assert.equal(apple[0]![1], "64-bit Arm processor");
  assert.match(apple[2]![1], /shares the memory/);
});

test("the suggestion comes out of the list, and the too big ones are set apart", () => {
  const groups = groupModels(match([model("a"), model("b", { fit: "tight" }), model("c", { fit: "slow" }),
    model("d", { fit: "no", installed: true })], "b"));
  assert.equal(groups.best?.model, "b");
  assert.deepEqual(groups.others.map((m) => m.model), ["a", "c"]);
  assert.deepEqual(groups.tooBig.map((m) => m.model), ["d"]);
  assert.equal(groupModels(match([model("a", { fit: "no" })], null)).best, null);
});

test("no suggestion says whether memory or disk is short", () => {
  assert.match(noBestText(match([model("a", { fit: "no" })], null)), /memory/);
  assert.match(noBestText(match([model("a", { diskOk: false })], null)), /disk space/);
  assert.match(diskProblem(model("a", { diskOk: false }), 5)!, /5 GB free/);
  assert.equal(diskProblem(model("a"), 5), null);
  assert.equal(diskProblem(model("a", { diskOk: false, installed: true }), 5), null);
});

test("using a model is refused with a reason", () => {
  assert.equal(blockedReason(7, true), null);
  assert.match(blockedReason(8, true)!, /8 agents/);
  assert.match(blockedReason(3, false)!, /paused/);
});

test("the end of a check is announced", () => {
  assert.equal(checkedText(match([model("a", { fit: "tight" })], "a")), "Checked. Suggested: A, Just fits, not installed.");
  assert.match(checkedText(match([model("a", { fit: "no" })], null)), /^Checked\. None/);
});
