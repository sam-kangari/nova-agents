#!/usr/bin/env bash
# One-time setup: checks required tools, installs the orchestrator skill into
# the project, and links `orch` and `nova-agents` into ~/.local/bin.
# Pass --force to replace symlinks that currently point at another install.
# Bash 3.2 compatible.

set -u
FORCE=0
while [ $# -gt 0 ]; do
  case "$1" in
    -f|--force) FORCE=1; shift ;;
    -h|--help)
      echo "usage: install.sh [--force]"
      echo "  --force  replace existing orch/nova-agents links pointing elsewhere"
      exit 0 ;;
    *)
      echo "unknown option: $1 (try: install.sh --help)" >&2
      exit 1 ;;
  esac
done

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export ORCH_HOME="$HERE"
# shellcheck source=/dev/null
source "$HERE/config.sh"

PROJ="$ORCH_PROJECT_ROOT"
BIN="${ORCH_BIN_DIR:-$HOME/.local/bin}"
G="\033[32m"; R="\033[31m"; Y="\033[33m"; N="\033[0m"

for f in "$HERE/start.sh" "$HERE/install.sh" "$HERE/bin/orch" "$HERE/bin/worker" "$HERE/bin/architect" "$HERE/bin/claude-stream" "$HERE/dashboard.py"; do
  [ -f "$f" ] && chmod +x "$f"
done

# Install Claude skill and permission defaults into the project's .claude folder.
mkdir -p "$PROJ/.claude/skills/orchestrator"
cp "$HERE/claude/skills/orchestrator/SKILL.md" "$PROJ/.claude/skills/orchestrator/SKILL.md"
printf "${G}installed${N} skill -> %s/.claude/skills/orchestrator/\n" "$PROJ"

REL_HERE=""
case "$HERE" in
  "$PROJ"/*) REL_HERE="${HERE#"$PROJ"/}" ;;
esac

if [ ! -e "$PROJ/.claude/settings.json" ]; then
  if [ -n "$REL_HERE" ] && [ "$REL_HERE" != ".orchestra" ]; then
    sed "s|\.orchestra|$REL_HERE|g" "$HERE/claude/settings.json" > "$PROJ/.claude/settings.json"
  else
    cp "$HERE/claude/settings.json" "$PROJ/.claude/settings.json"
  fi
  printf "${G}installed${N} %s/.claude/settings.json (lets Claude run orch without prompts)\n" "$PROJ"
else
  printf "${Y}kept${N} existing %s/.claude/settings.json; merge the allow list from %s/claude/settings.json if you want\n" "$PROJ" "$HERE"
fi

# Link orch and nova-agents without silently overwriting another install.
mkdir -p "$BIN"
link_bin() {
  local target="$1" link="$2" existing=""
  if [ -L "$link" ]; then
    existing="$(readlink "$link")"
    if [ "$existing" = "$target" ]; then
      printf "${G}linked${N} %s -> %s\n" "$link" "$target"
      return 0
    fi
    if [ "$FORCE" -eq 1 ]; then
      ln -sf "$target" "$link"
      printf "${Y}replaced${N} %s -> %s (was -> %s)\n" "$link" "$target" "$existing"
      return 0
    fi
    printf "${Y}kept${N} %s -> %s (points at another install; re-run with --force to replace)\n" "$link" "$existing"
    return 0
  elif [ -e "$link" ]; then
    if [ "$FORCE" -eq 1 ]; then
      ln -sf "$target" "$link"
      printf "${Y}replaced${N} existing file %s -> %s\n" "$link" "$target"
      return 0
    fi
    printf "${Y}kept${N} existing file %s (not a symlink; re-run with --force to replace)\n" "$link"
    return 0
  fi
  ln -s "$target" "$link"
  printf "${G}linked${N} %s -> %s\n" "$link" "$target"
}

link_bin "$HERE/bin/orch" "$BIN/orch"
link_bin "$HERE/start.sh" "$BIN/nova-agents"

case ":$PATH:" in
  *":$BIN:"*) ;;
  *)
    case "${SHELL:-}" in
      */bash) RC="$HOME/.bashrc" ;;
      *)      RC="$HOME/.zshrc" ;;
    esac
    if ! grep -qE 'NOVA (AGENTS|ORCHESTRA)' "$RC" 2>/dev/null; then
      printf '\n# NOVA AGENTS\nexport PATH="%s:$PATH"\n' "$BIN" >> "$RC"
      printf "${Y}added %s to PATH in %s${N} (run: source %s)\n" "$BIN" "$RC" "$RC"
    fi ;;
esac

# Determine chosen architect (honours existing settings.json without modifying it).
ARCH_PROVIDER="${ORCH_ARCHITECT:-claude}"
if command -v python3 >/dev/null 2>&1; then
  "$HERE/bin/orch" init >/dev/null 2>&1 || true
  DETECTED="$("$HERE/bin/orch" architect --json 2>/dev/null | python3 -I -c '
import json, sys
try:
    print(json.load(sys.stdin).get("provider") or "")
except Exception:
    print("")
')"
  [ -n "$DETECTED" ] && ARCH_PROVIDER="$DETECTED"
fi

# Collect required CLIs: chosen architect + enabled agents.
REQ_CLIS=" "
EXTRA_BINS=()
ENABLED_AGENTS=""
add_req() {
  local bin="$1"
  [ -n "$bin" ] || return 0
  case "$REQ_CLIS" in
    *" $bin "*) ;;
    *)
      REQ_CLIS="$REQ_CLIS$bin "
      case "$bin" in
        tmux|python3|claude|codex|agy) ;;
        *) EXTRA_BINS+=("$bin") ;;
      esac ;;
  esac
}

case "$ARCH_PROVIDER" in
  claude) add_req claude ;;
  codex)  add_req codex ;;
  gemini) add_req agy ;;
esac

if command -v python3 >/dev/null 2>&1; then
  while IFS='|' read -r aid abin; do
    [ -n "$aid" ] || continue
    ENABLED_AGENTS="${ENABLED_AGENTS:+$ENABLED_AGENTS }$aid"
    add_req "$abin"
  done <<EOF
$("$HERE/bin/orch" agent --json 2>/dev/null | python3 -I -c '
import json, sys
try:
    rows = json.load(sys.stdin)
except Exception:
    sys.exit(0)
if not isinstance(rows, list):
    sys.exit(0)
for row in rows:
    if not isinstance(row, dict) or not row.get("enabled"):
        continue
    aid = str(row.get("id") or "")
    abin = str(row.get("bin") or "")
    if aid:
        print("%s|%s" % (aid, abin))
')
EOF
else
  ENABLED_AGENTS="$ORCH_WORKERS"
  for LANE in $ORCH_WORKERS; do
    case "$LANE" in
      codex)  add_req codex ;;
      gemini) add_req agy ;;
      sonnet) add_req claude ;;
    esac
  done
fi

is_req() {
  case "$REQ_CLIS" in
    *" $1 "*) return 0 ;;
    *) return 1 ;;
  esac
}

echo
echo "Checking tools (architect: $ARCH_PROVIDER, workers: ${ENABLED_AGENTS:-none}):"
MISSING_REQ=0
check_tool() {
  local bin="$1" hint="$2" required="$3"
  if command -v "$bin" >/dev/null 2>&1; then
    printf "  ${G}✔${N} %-8s %s\n" "$bin" "$("$bin" --version 2>/dev/null | head -n1)"
  elif [ "$required" = "1" ]; then
    printf "  ${R}✖${N} %-8s (required) -> %s\n" "$bin" "$hint"
    MISSING_REQ=1
  else
    printf "  ${Y}-${N} %-8s (optional, not enabled) -> %s\n" "$bin" "$hint"
  fi
}

check_extra_tool() {
  local bin="$1" hint="$2" found=""
  if found="$(command -v "$bin" 2>/dev/null)"; then
    printf "  ${G}✔${N} %-8s %s\n" "$bin" "$found"
  else
    printf "  ${R}✖${N} %-8s (required) -> %s\n" "$bin" "$hint"
    MISSING_REQ=1
  fi
}

check_tool tmux    "brew install tmux" 1
check_tool python3 "xcode-select --install" 1
check_tool claude  "npm i -g @anthropic-ai/claude-code   (then: claude, /login)" "$(is_req claude && echo 1 || echo 0)"
check_tool codex   "npm i -g @openai/codex   (then: codex login)" "$(is_req codex && echo 1 || echo 0)"
check_tool agy     "Antigravity CLI from https://antigravity.google   (then: agy login)" "$(is_req agy && echo 1 || echo 0)"
I=0
EXTRA_COUNT=${#EXTRA_BINS[@]}
while [ "$I" -lt "$EXTRA_COUNT" ]; do
  check_extra_tool "${EXTRA_BINS[$I]}" "install ${EXTRA_BINS[$I]} (needed by an enabled agent)"
  I=$((I + 1))
done

echo
if [ "$MISSING_REQ" -ne 0 ]; then
  printf "${R}Missing one or more required tools.${N} Install them, then run: ${G}nova-agents${N}\n"
  exit 1
fi
printf "Done. Start the team with: ${G}nova-agents${N}   or   ${G}nova-agents \"<goal>\"${N}\n"
exit 0
