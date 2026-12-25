# Nova Agents configuration. Sourced by start.sh, bin/worker, bin/architect,
# install.sh, and loaded by bin/orch when environment defaults are not set.
# Edit freely. Each CLI runs under the account it is already logged into
# (codex login, agy login, or claude /login).

# Team name. Also the tmux session name when started outside tmux.
ORCH_SESSION="${ORCH_SESSION:-nova-orch}"

# Project root the agents work in (default: parent folder of this install).
ORCH_PROJECT_ROOT="${ORCH_PROJECT_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"

# Default architect provider: claude, codex, or gemini (gemini runs the agy CLI).
# Runtime overrides from `orch architect` live in settings.json.
ORCH_ARCHITECT="${ORCH_ARCHITECT:-claude}"

# ---- Model tiers -----------------------------------------------------------
# Task effort (low|medium|high) picks the model and thinking effort for each lane.
# A task that comes back weak can be re-run a tier up: orch reject T-0004 --effort high
# Runtime overrides from `orch model` live in settings.json.
#
# Codex: gpt-6-astra (flagship), gpt-6.2-sol (everyday coding), gpt-6.1-terra (fast/cheap).
CODEX_MODEL_LOW="${CODEX_MODEL_LOW:-gpt-6.1-terra}"
CODEX_MODEL_MEDIUM="${CODEX_MODEL_MEDIUM:-gpt-6.2-sol}"
CODEX_MODEL_HIGH="${CODEX_MODEL_HIGH:-gpt-6-astra}"
CODEX_EFFORT_MAP="${CODEX_EFFORT_MAP:-}"

# Gemini (Antigravity CLI names models <family>-<effort>, see `agy models`):
# gemini-4-neon (deeper reasoning), gemini-4-hydrogen (everyday coding).
GEMINI_MODEL_LOW="${GEMINI_MODEL_LOW:-gemini-4-hydrogen}"
GEMINI_MODEL_MEDIUM="${GEMINI_MODEL_MEDIUM:-gemini-4-hydrogen}"
GEMINI_MODEL_HIGH="${GEMINI_MODEL_HIGH:-gemini-4-neon}"
# Format: task-effort=run-effort, comma separated.
GEMINI_EFFORT_MAP="${GEMINI_EFFORT_MAP:-low=high,medium=high}"

# Claude builder lane (headless Claude on a cheaper model). Shares Claude plan
# usage with a Claude architect.
SONNET_MODEL="${SONNET_MODEL:-sonnet}"
SONNET_MODEL_LOW="${SONNET_MODEL_LOW:-$SONNET_MODEL}"
SONNET_MODEL_MEDIUM="${SONNET_MODEL_MEDIUM:-$SONNET_MODEL}"
SONNET_MODEL_HIGH="${SONNET_MODEL_HIGH:-$SONNET_MODEL}"
SONNET_EFFORT_MAP="${SONNET_EFFORT_MAP:-}"

# ---- Worker commands -------------------------------------------------------
# Headless commands used by bin/worker. The prompt is passed as the LAST argument
# unless {prompt_file} appears in the command.
# {model} and {effort} are substituted from the claimed task's model and run_effort.
[ -n "${CODEX_CMD:-}" ] || CODEX_CMD="codex exec --sandbox workspace-write -c approval_policy=never --skip-git-repo-check -m {model} -c model_reasoning_effort={effort}"
[ -n "${GEMINI_CMD:-}" ] || GEMINI_CMD="agy --no-server --sandbox --mode auto --model {model}-{effort} -p"
[ -n "${SONNET_CMD:-}" ] || SONNET_CMD="claude -p --model {model} --effort {effort} --permission-mode bypassPermissions"
[ -n "${OLLAMA_CMD:-}" ] || OLLAMA_CMD="codex exec --oss --local-provider ollama --sandbox workspace-write -c approval_policy=never --skip-git-repo-check -m {model}"
[ -n "${LMSTUDIO_CMD:-}" ] || LMSTUDIO_CMD="codex exec --oss --local-provider lmstudio --sandbox workspace-write -c approval_policy=never --skip-git-repo-check -m {model}"

# Which workers get a pane, left to right. Drop one to run without it,
# e.g. ORCH_WORKERS="codex gemini".
ORCH_WORKERS="${ORCH_WORKERS:-codex gemini sonnet}"

# ---- Architect commands ----------------------------------------------------
# Interactive commands for the architect pane. Approvals stay on request; never
# bypass permissions for the interactive architect.
# Legacy CLAUDE_CMD is still honoured when ARCHITECT_CLAUDE_CMD is unset.
CLAUDE_CMD="${CLAUDE_CMD:-claude}"
ARCHITECT_CLAUDE_CMD="${ARCHITECT_CLAUDE_CMD:-$CLAUDE_CMD}"
ARCHITECT_CODEX_CMD="${ARCHITECT_CODEX_CMD:-codex --sandbox workspace-write --ask-for-approval on-request}"
ARCHITECT_GEMINI_CMD="${ARCHITECT_GEMINI_CMD:-agy}"

# Seconds between queue polls when a worker is idle.
ORCH_POLL="${ORCH_POLL:-4}"

# Max minutes a single task may run before the worker kills it (0 = no limit).
ORCH_TASK_TIMEOUT_MIN="${ORCH_TASK_TIMEOUT_MIN:-45}"

export ORCH_SESSION ORCH_PROJECT_ROOT ORCH_ARCHITECT ORCH_WORKERS
export CODEX_MODEL_LOW CODEX_MODEL_MEDIUM CODEX_MODEL_HIGH CODEX_EFFORT_MAP
export GEMINI_MODEL_LOW GEMINI_MODEL_MEDIUM GEMINI_MODEL_HIGH GEMINI_EFFORT_MAP
export SONNET_MODEL SONNET_MODEL_LOW SONNET_MODEL_MEDIUM SONNET_MODEL_HIGH SONNET_EFFORT_MAP
