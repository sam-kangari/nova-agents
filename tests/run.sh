#!/usr/bin/env bash
# Run every test method in parallel. Usage: tests/run.sh [jobs]
set -u
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1
unset ORCH_HOME ORCH_AGENT ORCH_WORKERS ORCH_SESSION ORCH_PROJECT_ROOT
OUT="$(mktemp -d)"; export OUT
trap 'rm -rf "$OUT"' EXIT
python3 - > "$OUT/ids" <<'PY'
import unittest
def walk(suite):
    for t in suite:
        if isinstance(t, unittest.TestSuite):
            yield from walk(t)
        else:
            yield t.id()
ids = list(walk(unittest.defaultTestLoader.discover("tests", top_level_dir=".")))
print("\n".join(ids))
PY
[ -s "$OUT/ids" ] || { echo "no tests found"; exit 1; }
xargs -P "${1:-6}" -I{} bash -c 'python3 -m unittest "$1" > "$OUT/$1.log" 2>&1 || { echo "FAILED $1"; cat "$OUT/$1.log"; touch "$OUT/failed"; }' _ {} < "$OUT/ids"
[ ! -e "$OUT/failed" ] || exit 1
echo "OK: $(wc -l < "$OUT/ids" | tr -d ' ') tests"
