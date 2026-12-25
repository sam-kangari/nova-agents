import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDiff } from "../../src/window/lib/diff.ts";

test("files, added and removed lines are counted", () => {
  const diff = parseDiff(`diff --git a/a.ts b/a.ts
index 111..222 100644
--- a/a.ts
+++ b/a.ts
@@ -1,2 +1,2 @@
 keep
-old
+new
diff --git a/b.sql b/b.sql
--- a/b.sql
+++ b/b.sql
@@ -1 +1 @@
--- a comment that looks like a header
+++ so does this
`);
  assert.deepEqual(diff.files.map((f) => [f.path, f.added, f.removed]), [["a.ts", 1, 1], ["b.sql", 1, 1]]);
  assert.deepEqual(diff.files[1]!.lines.map((l) => [l.kind, l.text]), [
    ["hunk", "@@ -1 +1 @@"],
    ["del", "-- a comment that looks like a header"],
    ["add", "++ so does this"],
  ]);
});

test("a diff without a git line, and a short hunk", () => {
  const diff = parseDiff("--- a/x.tsx\n+++ b/x.tsx\n@@ -12,7 +12,12 @@\n a\n-b\n+c\n");
  assert.equal(diff.files.length, 1);
  assert.equal(diff.files[0]!.path, "x.tsx");
});

test("lines it does not know are shown, not dropped", () => {
  const diff = parseDiff("diff --git a/pic.png b/pic.png\nBinary files a/pic.png and b/pic.png differ\n");
  assert.deepEqual(diff.files[0]!.lines, [{ kind: "note", text: "Binary files a/pic.png and b/pic.png differ" }]);
});

test("a very long diff is cut and says how much", () => {
  const diff = parseDiff(`+++ b/big\n@@ -0,0 +1,10 @@\n${"+x\n".repeat(10)}`, 4);
  assert.equal(diff.files[0]!.lines.length, 4);
  assert.equal(diff.hidden, 7);
  assert.equal(diff.files[0]!.added, 10);
});

test("files past the limit are counted, not shown empty", () => {
  const file = (name: string) => `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -0,0 +1,2 @@\n+x\n+y\n`;
  const diff = parseDiff(file("a") + file("b") + file("c"), 3);
  assert.deepEqual(diff.files.map((f) => [f.path, f.lines.length]), [["a", 3]]);
  assert.equal(diff.hiddenFiles, 2);
  assert.equal(diff.hidden, 6);
  // Without git lines each file is still counted on its own.
  const plain = (name: string) => `--- a/${name}\n+++ b/${name}\n@@ -0,0 +1 @@\n+x\n`;
  assert.equal(parseDiff(plain("a") + plain("b") + plain("c"), 2).hiddenFiles, 2);
});

test("nothing gives no files", () => {
  assert.deepEqual(parseDiff(""), { files: [], hidden: 0, hiddenFiles: 0 });
});
