#!/usr/bin/env bash
# Nova Agents launcher.
#
#   nova-agents                              open the team, or jump to it if running
#   nova-agents "goal text"                  same, and hand the architect a goal
#   nova-agents --architect codex [goal]     save architect choice and open
#   nova-agents architect [NAME]             show or set architect without opening
#   nova-agents restart [--architect NAME]   close and start fresh (board is kept)
#   nova-agents kill                         stop everything: agents and dashboard
#
# Inside tmux the team opens as a tab in your current session. Outside tmux it
# gets its own session. Exiting the architect cleanly closes the whole team.
#
# Layout (tab "nova-agents"):
#   ┌──────────────────────┬──────────────────────┐
#   │                      │  dashboard (TUI)     │
#   │  ARCHITECT           ├───────┬───────┬──────┤
#   │  (claude/codex/agy)  │ CODEX │GEMINI │SONNET│
#   ├──────────────────────┴───────┴───────┴──────┤
#   │  shell (orch commands, git, tests)          │
#   └─────────────────────────────────────────────┘
# Worker panes follow enabled agents from `orch agent` (ORCH_WORKERS by default).

set -u
# Resolve symlinks fully (macOS readlink has no -f).
SRC="${BASH_SOURCE[0]}"
while [ -L "$SRC" ]; do
  DIR="$(cd -P "$(dirname "$SRC")" && pwd)"
  SRC="$(readlink "$SRC")"
  case "$SRC" in /*) ;; *) SRC="$DIR/$SRC" ;; esac
done
HERE="$(cd -P "$(dirname "$SRC")" && pwd)"

export ORCH_HOME="$HERE"
# shellcheck source=/dev/null
source "$HERE/config.sh"
S="$ORCH_SESSION"
ROOT="$ORCH_PROJECT_ROOT"
ORCH="$HERE/bin/orch"

# Refuse other frontends before inspecting panes or signalling any workers.
read_team() {
  local info
  info="$("$ORCH" team --json)" || return $?
  eval "$(printf '%s' "$info" | python3 -I -c '
import json, shlex, sys
d = json.load(sys.stdin)
for key in ("owner", "run", "live"):
    print("TEAM_%s=%s" % (key.upper(), shlex.quote(str(d.get(key) or ""))))
')"
}

check_frontend() {
  read_team || return $?
  if [ "$TEAM_LIVE" = True ] && [ "$TEAM_OWNER" != tmux ]; then
    echo "team held by $TEAM_OWNER run $TEAM_RUN; use that frontend to stop it" >&2
    return 6
  fi
}

# --- finding and closing a running team --------------------------------------
# Every window we open carries @orch_id (which team), @orch_run (which launch),
# @orch_win (main or monitor), and @orch_architect (provider), so nothing
# depends on session or tab names.

# team_windows [run]: window ids, main window last
team_windows() {
  tmux list-windows -a -F '#{@orch_id}|#{@orch_run}|#{@orch_win}|#{window_id}' 2>/dev/null |
    awk -F'|' -v id="$S" -v run="${1:-}" \
      '$1 == id && (run == "" || $2 == run) { print ($3 == "main" ? 1 : 0), $4 }' |
    sort -u | cut -d' ' -f2
}

# Tabs left by a reboot (tmux-resurrect brings them back as empty shells) or by
# an older launcher that used a separate session.
stale_windows() {
  local sess name id win
  tmux list-windows -a -F '#{session_name}|#{window_name}|#{@orch_id}|#{window_id}' 2>/dev/null |
  while IFS='|' read -r sess name id win; do
    [ -z "$id" ] || continue
    case "$sess|$name" in
      "$S|orchestra"|"$S|monitor") echo "$win" ;;
      *"|nova-agents"|*"|nova-monitor")
        tmux list-panes -t "$win" -F '#{pane_current_command}' | grep -qvE '^-?(zsh|bash|sh|fish)$' || echo "$win" ;;
    esac
  done
}

kill_windows() {
  local w
  for w in $1; do tmux kill-window -t "$w" 2>/dev/null; done
}

# worker_pattern [run]: ERE matching this install's registered worker ids only.
worker_pattern() {
  "$ORCH" agent --json 2>/dev/null | python3 -I -c '
import json, re, sys
here, run_id = sys.argv[1], sys.argv[2]
try:
    rows = json.load(sys.stdin)
except Exception:
    rows = []
ids = []
if isinstance(rows, list):
    for row in rows:
        if isinstance(row, dict):
            aid = row.get("id")
            if isinstance(aid, str) and re.fullmatch(r"[a-z][a-z0-9_-]{0,15}", aid) and aid not in ids:
                ids.append(aid)
if not ids:
    ids = ["codex", "gemini", "sonnet"]
def esc_ere(s):
    return re.sub(r"([\\.^$*+?()\[\]{}|])", r"\\\1", s)
pat = "%s/bin/worker (%s)" % (esc_ere(here), "|".join(ids))
if run_id:
    pat += " %s( |$)" % esc_ere(run_id)
else:
    pat += "( |$)"
print(pat)
' "$HERE" "${1:-}"
}

# stop_workers [run]: workers put a half-done task back in the queue on TERM.
stop_workers() {
  local pat i=0
  pat="$(worker_pattern "${1:-}")"
  [ -n "$pat" ] || return 0
  pkill -TERM -f "$pat" 2>/dev/null || return 0
  while pgrep -f "$pat" >/dev/null 2>&1 && [ $i -lt 50 ]; do sleep 0.2; i=$((i + 1)); done
}

# close_team [run]
close_team() {
  local wins release_run
  check_frontend || return $?
  release_run="${1:-$TEAM_RUN}"
  trap '' HUP
  stop_workers "${1:-}"
  wins="$(team_windows "${1:-}")"
  [ -n "${1:-}" ] || wins="$(stale_windows) $wins"
  if [ -z "${1:-}" ] || [ -z "$(team_windows | grep -vxF "$wins")" ]; then
    "$ORCH" hb architect --status offline --note "closed" >/dev/null 2>&1
  fi
  [ -z "$release_run" ] || "$ORCH" team release --run "$release_run" >/dev/null
  [ -n "${wins// /}" ] || return 1
  kill_windows "$wins"
}

# --- commands ----------------------------------------------------------------
if [ "${1:-}" = "--close-run" ]; then
  close_team "${2:?run id}"
  RC=$?
  [ "$RC" -eq 6 ] && exit 6
  exit 0
fi

if [ "${1:-}" = "architect" ]; then
  shift
  exec "$ORCH" architect "$@"
fi

CMD=""
RESTART=""
ARCH_ARG=""
while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help)
      CMD="help"; shift; break ;;
    --kill)
      CMD="kill"; shift; break ;;
    --restart)
      RESTART=1; shift ;;
    --architect)
      if [ $# -lt 2 ]; then
        echo "missing value for --architect (expected: claude, codex, or gemini)" >&2
        exit 1
      fi
      ARCH_ARG="$2"; shift 2 ;;
    --architect=*)
      ARCH_ARG="${1#--architect=}"; shift ;;
    --*)
      echo "unknown option $1 (try: nova-agents help)" >&2
      exit 1 ;;
    help|kill|stop|close|quit|exit)
      if [ -z "$CMD" ] && [ -z "$RESTART" ] && [ -z "$ARCH_ARG" ] && [ $# -eq 1 ]; then
        CMD="$1"; shift; break
      fi
      break ;;
    restart)
      if [ -z "$CMD" ] && [ -z "$RESTART" ]; then
        case "${2:-}" in
          ""|--architect|--architect=*)
            RESTART=1; shift; continue ;;
        esac
      fi
      break ;;
    *)
      break ;;
  esac
done

case "$CMD" in
  help) sed -n '2,22p' "$HERE/start.sh"; exit 0 ;;
esac

check_frontend || exit $?

if ! command -v tmux >/dev/null 2>&1; then
  echo "tmux not found. brew install tmux"; exit 1
fi

case "$CMD" in
  kill|stop|close|quit|exit)
    if close_team; then echo "team closed"; else echo "nothing was running"; fi
    exit 0 ;;
esac

if [ -n "$ARCH_ARG" ]; then
  "$ORCH" architect "$ARCH_ARG" >/dev/null || exit $?
fi

GOAL="${*:-}"

# Session to open in: the current one, or a separate one outside tmux.
SESS=""
if [ -n "${TMUX:-}" ]; then
  SESS="$(tmux display-message -p ${TMUX_PANE:+-t "$TMUX_PANE"} '#{session_id}')"
fi

# go_to <window>: show it here without leaving the current session
go_to() {
  if [ -n "${TMUX:-}" ]; then
    tmux select-window -t "$SESS:$1"
  else
    tmux select-window -t "$1"
    tmux attach -t "$(tmux display-message -p -t "$1" '#{session_id}')"
  fi
}

MAIN="$(team_windows | tail -n 1)"
if [ -n "$MAIN" ] && [ -z "$RESTART" ]; then
  RUNNING_ARCH="$(tmux show-window-options -t "$MAIN" -v @orch_architect 2>/dev/null || true)"
  if [ -z "$RUNNING_ARCH" ]; then
    RUNNING_ARCH="$(python3 -I -c '
import json, sys
try:
    print(json.load(open(sys.argv[1])).get("provider") or "")
except Exception:
    print("")
' "$HERE/state/agents/architect.json")"
  fi
  if [ -n "$ARCH_ARG" ] && [ -n "$RUNNING_ARCH" ] && [ "$RUNNING_ARCH" != "$ARCH_ARG" ]; then
    echo "Team is already running with architect '$RUNNING_ARCH' (saved '$ARCH_ARG'). Run: nova-agents restart"
    exit 0
  fi
  if [ -n "$SESS" ]; then
    for w in $MAIN $(team_windows | sed '$d'); do
      tmux list-windows -t "$SESS" -F '#{window_id}' | grep -qx "$w" || tmux move-window -d -s "$w" -t "$SESS:"
    done
  fi
  if [ -n "$GOAL" ]; then
    if [ "${RUNNING_ARCH:-claude}" = "claude" ]; then
      "$ORCH" nudge architect "Use the orchestrator skill. Goal: $GOAL"
    else
      "$ORCH" nudge architect "Read $HERE/claude/skills/orchestrator/SKILL.md and follow it. Goal: $GOAL"
    fi
  fi
  go_to "$MAIN"
  exit 0
fi

# Release only the observed tmux run, then acquire without force so a racing
# app launch cannot be overwritten between the ownership check and acquire.
RUN="$(date +%s)-$$"
check_frontend || exit $?
if [ "$TEAM_OWNER" = tmux ]; then
  "$ORCH" team release --run "$TEAM_RUN" >/dev/null || exit $?
fi
"$ORCH" team acquire --owner tmux --run "$RUN" --pid "$$" || exit $?
LAUNCH_READY=""
release_failed_launch() {
  [ -n "$LAUNCH_READY" ] || "$ORCH" team release --run "$RUN" >/dev/null 2>&1
}
trap release_failed_launch EXIT

# Anything older goes away once the new tabs exist. This may run inside one of
# the old panes, so they are closed last.
OLD="$(stale_windows) $(team_windows)"
[ -n "${OLD// /}" ] && stop_workers
if [ -z "$SESS" ]; then
  if [ -n "$MAIN" ]; then
    SESS="$(tmux display-message -p -t "$MAIN" '#{session_id}')"
  elif tmux has-session -t "=$S" 2>/dev/null; then
    SESS="$(tmux display-message -p -t "=$S:" '#{session_id}')"
  fi
fi

"$ORCH" init >/dev/null
ARCH_PROVIDER="$("$ORCH" architect --json 2>/dev/null | python3 -I -c '
import json, sys
try:
    print(json.load(sys.stdin).get("provider") or "claude")
except Exception:
    print("claude")
')"
[ -n "$ARCH_PROVIDER" ] || ARCH_PROVIDER="${ORCH_ARCHITECT:-claude}"

ENV_LINE="export ORCH_HOME='$HERE' ORCH_SESSION='$S' ORCH_WORKERS='$ORCH_WORKERS' ORCH_FRONTEND=tmux PATH='$HERE/bin':\$PATH"

# --- build layout -----------------------------------------------------------
OWN_SESSION=""
if [ -n "$SESS" ]; then
  P_ARCH=$(tmux new-window -d -t "$SESS:" -n nova-agents -c "$ROOT" -P -F '#{pane_id}')
else
  # tput reports 80x24 when its output is captured, so ask the terminal itself.
  read -r ROWS COLS < <(stty size < /dev/tty 2>/dev/null)
  [ "${COLS:-0}" -gt 0 ] || { ROWS=60; COLS=220; }
  P_ARCH=$(tmux new-session -d -s "$S" -n nova-agents -c "$ROOT" -x "$COLS" -y "$ROWS" -P -F '#{pane_id}')
  SESS="$(tmux display-message -p -t "$P_ARCH" '#{session_id}')"
  OWN_SESSION=1
fi
[ -n "$P_ARCH" ] || { echo "could not open a tmux window"; exit 1; }
W="$(tmux display-message -p -t "$P_ARCH" '#{window_id}')"

mark() {
  tmux set -w -t "$1" @orch_id "$S"
  tmux set -w -t "$1" @orch_run "$RUN"
  tmux set -w -t "$1" @orch_win "$2"
  [ -n "${3:-}" ] && tmux set -w -t "$1" @orch_architect "$3"
}
mark "$W" main "$ARCH_PROVIDER"

P_SHELL=$(tmux split-window -d -v -l 18% -t "$P_ARCH" -c "$ROOT" -P -F '#{pane_id}')
P_DASH=$(tmux split-window -d -h -l 50% -t "$P_ARCH" -c "$ROOT" -P -F '#{pane_id}')

# One pane per enabled agent under the dashboard. More than 4: two rows.
AGENT_IDS=()
AGENT_ROLES=()
while IFS='|' read -r aid arole; do
  [ -n "$aid" ] || continue
  AGENT_IDS+=("$aid")
  AGENT_ROLES+=("${arole:-builder}")
done <<EOF
$("$ORCH" agent --json 2>/dev/null | python3 -I -c '
import json, re, sys
try:
    rows = json.load(sys.stdin)
except Exception:
    sys.exit(0)
if not isinstance(rows, list):
    sys.exit(0)
for row in rows:
    if not isinstance(row, dict) or not row.get("enabled"):
        continue
    aid = row.get("id")
    role = str(row.get("role") or "builder").replace("\r", " ").replace("\n", " ").replace("|", " ")
    if isinstance(aid, str) and re.fullmatch(r"[a-z][a-z0-9_-]{0,15}", aid):
        print("%s|%s" % (aid, role))
')
EOF

N=${#AGENT_IDS[@]}
AGENT_PANES=()
if [ "$N" -gt 0 ] && [ "$N" -le 4 ]; then
  LAST=""
  I=0
  while [ "$I" -lt "$N" ]; do
    if [ -z "$LAST" ]; then
      LAST=$(tmux split-window -d -v -l 45% -t "$P_DASH" -c "$ROOT" -P -F '#{pane_id}')
    else
      LEFT=$((N - I))   # panes still to place, this one included
      LAST=$(tmux split-window -d -h -l $((LEFT * 100 / (LEFT + 1)))% -t "$LAST" -c "$ROOT" -P -F '#{pane_id}')
    fi
    AGENT_PANES+=("$LAST")
    I=$((I + 1))
  done
elif [ "$N" -gt 4 ]; then
  ROW1=$(( (N + 1) / 2 ))
  ROW2=$(( N - ROW1 ))
  R1_FIRST=$(tmux split-window -d -v -l 54% -t "$P_DASH" -c "$ROOT" -P -F '#{pane_id}')
  R2_FIRST=$(tmux split-window -d -v -l 50% -t "$R1_FIRST" -c "$ROOT" -P -F '#{pane_id}')
  LAST="$R1_FIRST"
  AGENT_PANES+=("$LAST")
  I=1
  while [ "$I" -lt "$ROW1" ]; do
    LEFT=$((ROW1 - I))
    LAST=$(tmux split-window -d -h -l $((LEFT * 100 / (LEFT + 1)))% -t "$LAST" -c "$ROOT" -P -F '#{pane_id}')
    AGENT_PANES+=("$LAST")
    I=$((I + 1))
  done
  LAST="$R2_FIRST"
  AGENT_PANES+=("$LAST")
  J=1
  while [ "$J" -lt "$ROW2" ]; do
    LEFT=$((ROW2 - J))
    LAST=$(tmux split-window -d -h -l $((LEFT * 100 / (LEFT + 1)))% -t "$LAST" -c "$ROOT" -P -F '#{pane_id}')
    AGENT_PANES+=("$LAST")
    J=$((J + 1))
  done
fi

# Roles let orch find a pane (agents rewrite pane titles).
label() {
  tmux select-pane -t "$1" -T "$3"
  tmux set -p -t "$1" @orch_role "$2"
  tmux set -p -t "$1" @title "$3"
}
ARCH_LABEL="$(echo "$ARCH_PROVIDER" | tr '[:lower:]' '[:upper:]') - architect"
label "$P_ARCH"   architect "$ARCH_LABEL"
label "$P_DASH"   dashboard "DASHBOARD"
I=0
while [ "$I" -lt "$N" ]; do
  AG="${AGENT_IDS[$I]}"
  AG_ROLE="${AGENT_ROLES[$I]}"
  label "${AGENT_PANES[$I]}" "$AG" "$(echo "$AG" | tr '[:lower:]' '[:upper:]') - $AG_ROLE"
  I=$((I + 1))
done
label "$P_SHELL"  shell     "SHELL"

# --- look & feel (this window only, other tabs keep their settings) ----------
tmux set -w -t "$W" allow-set-title off 2>/dev/null
tmux set -w -t "$W" allow-rename off
tmux set -w -t "$W" pane-border-status top
tmux set -w -t "$W" pane-border-format ' #{?pane_active,#[fg=cyan#,bold],#[fg=colour244]}#{?#{@title},#{@title},#{pane_title}} '
tmux set -w -t "$W" pane-active-border-style 'fg=cyan'
tmux set -w -t "$W" pane-border-style 'fg=colour238'
if [ -n "$OWN_SESSION" ]; then
  tmux set -t "$SESS" mouse on
  tmux set -t "$SESS" status-style 'bg=colour235,fg=colour250'
  tmux set -t "$SESS" status-left '#[fg=black,bg=cyan,bold] ◆ NOVA AGENTS #[default] '
  tmux set -t "$SESS" status-left-length 30
  tmux set -t "$SESS" status-right '#[fg=colour244]prefix+z zoom · prefix+arrows move · prefix+d detach  #[fg=cyan]%H:%M '
  tmux set -t "$SESS" status-right-length 80
fi

# --- start programs ----------------------------------------------------------
tmux send-keys -t "$P_DASH"   "$ENV_LINE; clear; python3 '$HERE/dashboard.py'" Enter
I=0
while [ "$I" -lt "$N" ]; do
  tmux send-keys -t "${AGENT_PANES[$I]}" "$ENV_LINE; '$HERE/bin/worker' ${AGENT_IDS[$I]} $RUN" Enter
  I=$((I + 1))
done
tmux send-keys -t "$P_SHELL"  "$ENV_LINE ORCH_AGENT=user; clear; orch status --tips" Enter

ARCH_LINE="$ENV_LINE ORCH_AGENT=architect; clear; '$HERE/bin/architect' $RUN"
if [ -n "$GOAL" ]; then
  # Quote goal safely for the shell inside the pane.
  QGOAL=$(printf '%s' "$GOAL" | sed "s/'/'\\\\''/g")
  ARCH_LINE="$ARCH_LINE '$QGOAL'"
fi
tmux send-keys -t "$P_ARCH" "$ARCH_LINE" Enter
LAUNCH_READY=1

tmux select-pane -t "$P_ARCH"
if [ -n "${TMUX:-}" ]; then
  go_to "$W"
  trap '' HUP
  kill_windows "$OLD"
else
  kill_windows "$OLD"
  go_to "$W"
fi
exit 0
