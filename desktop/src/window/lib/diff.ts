// Splits a unified git diff into files and lines. Hunk headers say how long a
// hunk is, so a removed line that starts with "--" is not read as a file name.

export interface DiffLine {
  kind: "add" | "del" | "same" | "hunk" | "note";
  text: string;
}

export interface DiffFile {
  path: string;
  lines: DiffLine[];
  added: number;
  removed: number;
}

export interface Diff {
  files: DiffFile[];
  /** Lines left out because the diff is very long. */
  hidden: number;
}

const NOISE = /^(index |--- |similarity |dissimilarity |old mode |new mode |new file mode |deleted file mode )/;

export function parseDiff(text: string, limit = 4000): Diff {
  const rows = text.split("\n");
  if (rows.at(-1) === "") rows.pop();
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let oldLeft = 0;
  let newLeft = 0;
  let shown = 0;
  let hidden = 0;

  const open = (path: string) => {
    file = { path, lines: [], added: 0, removed: 0 };
    files.push(file);
  };
  const put = (kind: DiffLine["kind"], line: string) => {
    if (!file) open("");
    if (kind === "add") file!.added++;
    if (kind === "del") file!.removed++;
    if (shown >= limit) {
      hidden++;
      return;
    }
    shown++;
    file!.lines.push({ kind, text: line });
  };

  for (const row of rows) {
    const first = row[0];
    const inHunk = oldLeft > 0 || newLeft > 0;
    if (inHunk && (first === "+" || first === "-" || first === " " || first === undefined)) {
      if (first === "+") newLeft--;
      else if (first === "-") oldLeft--;
      else {
        oldLeft--;
        newLeft--;
      }
      put(first === "+" ? "add" : first === "-" ? "del" : "same", row.slice(1));
      continue;
    }
    if (row.startsWith("\\")) continue;
    oldLeft = newLeft = 0;
    const git = /^diff --git a\/.+ b\/(.+)$/.exec(row);
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(row);
    if (git) {
      open(git[1]!);
    } else if (row.startsWith("+++ ")) {
      const path = row.slice(4).replace(/^b\//, "");
      const current = file as DiffFile | null;
      if (!current || current.lines.length) open(path);
      else if (path !== "/dev/null") current.path = path;
    } else if (hunk) {
      oldLeft = Number(hunk[1] ?? 1);
      newLeft = Number(hunk[2] ?? 1);
      put("hunk", row);
    } else if (row && !NOISE.test(row)) {
      put("note", row);
    }
  }
  return { files, hidden };
}
