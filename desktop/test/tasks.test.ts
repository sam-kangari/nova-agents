import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { MAX_DIFF_BYTES, MAX_LOG_BYTES, readTaskChanges, readTaskLog } from "../src/core/tasks.ts";
import { temporary } from "../testing/workspace.ts";

function initGit(dir: string): void {
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
}

function commitAll(dir: string, message: string): void {
  execFileSync("git", ["add", "-A"], { cwd: dir });
  execFileSync("git", ["commit", "-qm", message], { cwd: dir });
}

test("readTaskLog returns empty for missing logs and refuses invalid ids", async (t) => {
  const { root } = temporary(t);
  assert.deepEqual(await readTaskLog(root, "T-0001"), { text: "", truncated: false });
  await assert.rejects(() => readTaskLog(root, "../secret"), /not a task id/);
  await assert.rejects(() => readTaskLog(root, "T-0001/../../etc/passwd"), /not a task id/);
  await assert.rejects(() => readTaskLog(root, "T-1.log"), /not a task id/);
});

test("readTaskLog keeps at most the last 256 KB without cutting UTF-8 characters", async (t) => {
  const { root } = temporary(t);
  const logs = join(root, "state", "logs");
  mkdirSync(logs, { recursive: true });
  const file = join(logs, "T-0001.log");

  // 3-byte UTF-8 characters repeated past 256 KB so the cut lands mid-character.
  const unit = "漢"; // 3 bytes in UTF-8
  const count = Math.ceil((MAX_LOG_BYTES + 1000) / 3);
  writeFileSync(file, `START\n${unit.repeat(count)}\nEND\n`, "utf8");

  const view = await readTaskLog(root, "T-0001");
  assert.equal(view.truncated, true);
  assert.ok(Buffer.byteLength(view.text, "utf8") <= MAX_LOG_BYTES);
  assert.ok(view.text.endsWith("\nEND\n"));
  assert.equal(view.text.includes("\uFFFD"), false, "no broken UTF-8 character at start");
  assert.equal(view.text.startsWith("START"), false);
});

test("readTaskLog refuses symlinks that escape state/logs", async (t) => {
  const { root } = temporary(t);
  const logs = join(root, "state", "logs");
  mkdirSync(logs, { recursive: true });
  const outside = join(root, "secret.txt");
  writeFileSync(outside, "top secret\n");
  symlinkSync(outside, join(logs, "T-0002.log"));

  await assert.rejects(() => readTaskLog(root, "T-0002"), /leaves the logs folder/);
});

test("readTaskChanges reports problem when folder has no git", async (t) => {
  const { root } = temporary(t);
  const project = join(root, "nogit");
  mkdirSync(project);
  writeFileSync(join(project, "a.txt"), "hello\n");

  const view = await readTaskChanges({ projectRoot: project });
  assert.equal(view.diff, "");
  assert.equal(view.truncated, false);
  assert.match(view.problem ?? "", /not a git repository/i);
});

test("readTaskChanges handles tracked changes, untracked files, globs, cwd, and unborn HEAD", async (t) => {
  const { root } = temporary(t);
  const project = join(root, "repo");
  const sub = join(project, "app");
  mkdirSync(sub, { recursive: true });
  initGit(project);

  // Unborn HEAD with staged and untracked files.
  writeFileSync(join(sub, "staged.txt"), "first\n");
  writeFileSync(join(sub, "untracked.txt"), "brand new\nline 2\n");
  execFileSync("git", ["add", "app/staged.txt"], { cwd: project });

  const unborn = await readTaskChanges({ projectRoot: project, cwd: "app" });
  assert.equal(unborn.problem, null);
  assert.match(unborn.diff, /\+first/);
  assert.match(unborn.diff, /\+brand new/);

  // Commit and make tracked + untracked edits in two folders.
  commitAll(project, "init");
  writeFileSync(join(project, "root.txt"), "outside cwd\n");
  writeFileSync(join(sub, "staged.txt"), "second\n");
  writeFileSync(join(sub, "extra.ts"), "export const x = 1;\n");

  // Limited to cwd="app": root.txt must not appear.
  const scoped = await readTaskChanges({ projectRoot: project, cwd: "app" });
  assert.equal(scoped.problem, null);
  assert.match(scoped.diff, /\+second/);
  assert.match(scoped.diff, /\+export const x = 1;/);
  assert.equal(scoped.diff.includes("outside cwd"), false);

  // Glob pathspec inside cwd.
  const globbed = await readTaskChanges({ projectRoot: project, cwd: "app", files: ["*.ts"] });
  assert.equal(globbed.problem, null);
  assert.match(globbed.diff, /\+export const x = 1;/);
  assert.equal(globbed.diff.includes("second"), false);

  // Task listing files prefixed with cwd (as Nova Agents tasks often do).
  const prefixed = await readTaskChanges({ projectRoot: project, cwd: "app", files: ["app/*.ts"] });
  assert.equal(prefixed.problem, null);
  assert.match(prefixed.diff, /\+export const x = 1;/);
});

test("readTaskChanges handles odd filenames safely without flag or pathspec injection", async (t) => {
  const { root } = temporary(t);
  const project = join(root, "odd");
  mkdirSync(project);
  initGit(project);

  const oddNames = [
    "-flag.txt",
    "--no-index",
    ":(top)magic.txt",
    "file with spaces.txt",
    "brackets [1].txt",
    "café 漢字.txt",
  ];
  for (const name of oddNames) writeFileSync(join(project, name), "v1\n");
  commitAll(project, "init");
  for (const name of oddNames) writeFileSync(join(project, name), "v2\n");
  writeFileSync(join(project, "-new-untracked [2].txt"), "fresh\n");

  const view = await readTaskChanges({
    projectRoot: project,
    files: [...oddNames, "-new-untracked [2].txt"],
  });
  assert.equal(view.problem, null);
  for (const name of oddNames) {
    assert.ok(view.diff.includes(name), `expected diff to include ${name}`);
  }
  assert.match(view.diff, /\+fresh/);
});

test("readTaskChanges refuses path escapes and symlink escapes", async (t) => {
  const { root } = temporary(t);
  const project = join(root, "proj");
  const outside = join(root, "outside");
  mkdirSync(join(project, "sub"), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "secret.txt"), "TOP SECRET\n");
  initGit(project);
  writeFileSync(join(project, "sub", "ok.txt"), "ok\n");
  commitAll(project, "init");

  // Symlinks pointing outside the project.
  symlinkSync(outside, join(project, "escape-dir"));
  symlinkSync(join(outside, "secret.txt"), join(project, "escape-file.txt"));
  symlinkSync(outside, join(project, "sub", "escape-sub"));

  const badCases: Array<{ cwd?: string; files?: string[] }> = [
    { cwd: "../outside" },
    { cwd: "/etc" },
    { cwd: "escape-dir" },
    { cwd: "sub/escape-sub" },
    { files: ["../outside/secret.txt"] },
    { files: ["/etc/passwd"] },
    { files: ["escape-dir/secret.txt"] },
    { files: ["escape-dir/**"] },
    { files: ["escape-file.txt"] },
    { cwd: "sub", files: ["../escape-file.txt"] },
    { cwd: "sub", files: ["escape-sub/secret.txt"] },
    { files: ["a\0b"] },
  ];

  for (const tc of badCases) {
    const view = await readTaskChanges({ projectRoot: project, ...tc });
    assert.equal(view.diff, "", `expected empty diff for ${JSON.stringify(tc)}`);
    assert.ok(view.problem, `expected problem for ${JSON.stringify(tc)}`);
    assert.equal(view.diff.includes("TOP SECRET"), false);
  }

  // Whole-folder scan must also never leak content of an untracked symlink pointing outside.
  const scan = await readTaskChanges({ projectRoot: project });
  assert.equal(scan.problem, null);
  assert.equal(scan.diff.includes("TOP SECRET"), false);
});

test("readTaskChanges caps huge tracked diffs and huge untracked files at 1 MB", async (t) => {
  const { root } = temporary(t);
  const project = join(root, "huge");
  mkdirSync(project);
  initGit(project);
  writeFileSync(join(project, "big.txt"), "start\n");
  commitAll(project, "init");

  // Over 1.5 MB tracked change.
  const line = `${"a".repeat(99)}\n`;
  writeFileSync(join(project, "big.txt"), line.repeat(16000));
  const trackedView = await readTaskChanges({ projectRoot: project, files: ["big.txt"] });
  assert.equal(trackedView.problem, null);
  assert.equal(trackedView.truncated, true);
  assert.ok(Buffer.byteLength(trackedView.diff, "utf8") <= MAX_DIFF_BYTES);
  assert.ok(trackedView.diff.length > 0);

  // Huge untracked file.
  writeFileSync(join(project, "huge-new.txt"), line.repeat(16000));
  const untrackedView = await readTaskChanges({ projectRoot: project, files: ["huge-new.txt"] });
  assert.equal(untrackedView.problem, null);
  assert.equal(untrackedView.truncated, true);
  assert.ok(Buffer.byteLength(untrackedView.diff, "utf8") <= MAX_DIFF_BYTES);
  assert.ok(untrackedView.diff.includes("huge-new.txt"));
});

test("readTaskChanges does not run external diff or textconv commands from git config", async (t) => {
  const { root } = temporary(t);
  const project = join(root, "noext");
  mkdirSync(project);
  initGit(project);
  const marker = join(root, "ran-hook");
  execFileSync("git", ["config", "diff.external", `touch '${marker}'`], { cwd: project });
  execFileSync("git", ["config", "diff.evil.textconv", `touch '${marker}'`], { cwd: project });
  writeFileSync(join(project, ".gitattributes"), "*.txt diff=evil\n");
  writeFileSync(join(project, "a.txt"), "one\n");
  commitAll(project, "init");
  writeFileSync(join(project, "a.txt"), "two\n");

  const view = await readTaskChanges({ projectRoot: project, files: ["a.txt"] });
  assert.equal(view.problem, null);
  assert.match(view.diff, /\+two/);
  const { existsSync } = await import("node:fs");
  assert.equal(existsSync(marker), false, "external diff/textconv must never run");
});

test("readTaskChanges marks binary untracked files and handles missing git", async (t) => {
  const { root } = temporary(t);
  const project = join(root, "binrepo");
  mkdirSync(project);
  initGit(project);
  writeFileSync(join(project, "a.txt"), "hi\n");
  commitAll(project, "init");

  writeFileSync(join(project, "image.bin"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));
  const binView = await readTaskChanges({ projectRoot: project, files: ["image.bin"] });
  assert.equal(binView.problem, null);
  assert.match(binView.diff, /Binary files \/dev\/null and b\/image\.bin differ/);

  const noGit = await readTaskChanges({ projectRoot: project, path: join(root, "empty-path") });
  assert.equal(noGit.diff, "");
  assert.match(noGit.problem ?? "", /git is not installed/i);
});
