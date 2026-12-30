import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/** A fixed engine revision with snapshot and status guards, but no continue command. */
export function installLegacyEngine(home: string): void {
  const source = execFileSync("git", ["show", "74bae76:bin/orch"], {
    cwd: join(import.meta.dirname, "../.."),
    encoding: "utf8",
  });
  const target = join(home, "bin/orch");
  writeFileSync(target, source);
  chmodSync(target, 0o755);
}

export const FIRST_RESULT = "First pass kept the original files";
export const SECOND_RESULT = "Second pass added the requested check";
export const INITIAL_MESSAGE = "Inspect the existing files and make the first pass.";
export const FOLLOW_UP = "Keep the first pass and add the missing check.";

/** Holds each run until the check has observed its live state, then hands in a distinct result. */
export function progressWorker(bin: string, root: string, pidFile?: string) {
  const prefix = join(root, "progress-worker");
  const trackPid = pidFile ? `echo $$ >> ${quote(pidFile)}\n` : "";
  writeFileSync(
    bin,
    `#!/bin/bash
set -eu
${trackPid}prefix=${quote(prefix)}
count=0
[ ! -f "$prefix.count" ] || count=$(cat "$prefix.count")
count=$((count + 1))
printf '%s' "$count" > "$prefix.count"
printf '%s' "\${!#}" > "$prefix.$count.prompt.tmp"
mv "$prefix.$count.prompt.tmp" "$prefix.$count.prompt"
echo "worker awaiting progress"
wait_for() {
  for ((i=0; i<600; i++)); do
    [ ! -f "$1" ] || return 0
    sleep 0.1
  done
  echo "fixture gate timed out: $1" >&2
  exit 1
}
wait_for "$prefix.$count.progress"
echo "PROGRESS 1/5: reading the files"
echo "PROGRESS 2/5: writing the checks"
wait_for "$prefix.$count.finish"
printf 'pass %s\\n' "$count" >> first-pass.txt
if [ "$count" = 1 ]; then
  printf '## RESULT\\nStatus: done\\nSummary: ${FIRST_RESULT}\\n'
else
  printf '## RESULT\\nStatus: done\\nSummary: ${SECOND_RESULT}\\n'
fi
`,
  );
  chmodSync(bin, 0o755);
  return {
    progress: (run: number) => writeFileSync(`${prefix}.${run}.progress`, "go"),
    finish: (run: number) => writeFileSync(`${prefix}.${run}.finish`, "go"),
    prompt: (run: number) => readFileSync(`${prefix}.${run}.prompt`, "utf8"),
    started: (run: number) => existsSync(`${prefix}.${run}.prompt`),
  };
}

export interface ArchitectCall {
  cli: string;
  argv: string[];
}

/** Fake interactive architect CLIs that record calls and simulate missing saved chats. */
export function architectChatFakes(fakeBin: string, root: string, pidFile: string, archLog: string) {
  const callsFile = join(root, "arch-calls.jsonl");
  const goneFile = join(root, "gone-chats.txt");

  writeFileSync(
    join(fakeBin, "claude"),
    `#!/bin/bash
echo $$ >> ${quote(pidFile)}
python3 -c 'import json, sys; open(sys.argv[1], "a").write(json.dumps({"cli": sys.argv[2], "argv": sys.argv[3:]}) + "\\n")' ${quote(callsFile)} claude "$@"
resume=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --resume)
      resume="\${2:-}"
      shift
      [ "$#" -gt 0 ] && shift
      ;;
    *) shift ;;
  esac
done
if [ -n "$resume" ] && [ -f ${quote(goneFile)} ] && grep -Fxq "$resume" ${quote(goneFile)}; then
  echo "No conversation found with session ID: $resume" >&2
  exit 1
fi
if [ -n "$resume" ]; then
  echo "ARCH_RESUMED:$resume"
else
  echo "ARCH_READY"
fi
while IFS= read -r line; do
  printf '%s\\n' "$line" >> ${quote(archLog)}
  clean=$(printf '%s' "$line" | tr -d '\\r')
  case "$clean" in
    *CHECK_SIZE*) echo "TTY_SIZE:$(stty size)" ;;
    *) echo "ARCH_ECHO:$clean" ;;
  esac
done
`,
  );
  chmodSync(join(fakeBin, "claude"), 0o755);

  writeFileSync(
    join(fakeBin, "agy"),
    `#!/bin/bash
echo $$ >> ${quote(pidFile)}
conv=""
prev=""
for arg in "$@"; do
  if [ "$prev" = "--conversation" ]; then
    conv="$arg"
    break
  fi
  prev="$arg"
done
if [ -n "$conv" ]; then
  python3 -c 'import json, sys; open(sys.argv[1], "a").write(json.dumps({"cli": sys.argv[2], "argv": sys.argv[3:]}) + "\\n")' ${quote(callsFile)} agy "$@"
  if [ -f ${quote(goneFile)} ] && grep -Fxq "$conv" ${quote(goneFile)}; then
    sleep 30 &
    echo $! >> ${quote(pidFile)}
    echo "warning: conversation \\"$conv\\" not found"
    wait
    exit 0
  fi
  echo "ARCH_RESUMED:$conv"
  while IFS= read -r line; do
    printf '%s\\n' "$line" >> ${quote(archLog)}
    echo "ARCH_ECHO:$(printf '%s' "$line" | tr -d '\\r')"
  done
  exit 0
fi
echo "worker running on task"
printf '## RESULT\\nStatus: done\\nSummary: fake worker completed\\n'
`,
  );
  chmodSync(join(fakeBin, "agy"), 0o755);

  return {
    calls: (): ArchitectCall[] =>
      existsSync(callsFile)
        ? readFileSync(callsFile, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line) as ArchitectCall)
        : [],
    markGone: (id: string) => appendFileSync(goneFile, `${id}\n`),
  };
}
