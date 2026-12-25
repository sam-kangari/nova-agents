# Configuration

Nova Agents uses two configuration layers:

1. `config.sh`: versioned shell defaults sourced by `start.sh`, `bin/worker`, `bin/architect`, and loaded by `bin/orch` when environment variables are not already set.
2. `$ORCH_HOME/settings.json`: git-ignored runtime overrides written atomically under the board lock by `orch architect`, `orch model`, `nova-agents --architect`, and the dashboard `M` screen.

Never edit `settings.json` directly while the board is running; use `orch` or the dashboard so writes are locked and validated.

## Precedence rules

### Architect settings

1. `$ORCH_HOME/settings.json` (`architect.provider`, `architect.model`, `architect.effort`) when present and non-null.
2. `config.sh` / environment (`ORCH_ARCHITECT`, default `claude`, plus the matching `ARCHITECT_*_CMD`).

Notes:
- Changing the architect provider via `orch architect <provider>` drops any previously saved `model` and `effort` unless you pass them in the same command.
- Architect changes apply on the next launch or `nova-agents restart`.

### Worker model resolution

When `orch claim` selects a task for a worker lane, it picks the model in this order:

1. Per-task `model_override` (`orch add --model`, `orch edit --model`, `orch reject --model`, `orch requeue --model`).
2. `$ORCH_HOME/settings.json` lane cell (`lanes.<lane>.<task_effort>.model`).
3. `--model-map` passed to `orch claim` (built from `config.sh` tier variables `*_MODEL_LOW|MEDIUM|HIGH`).
4. `--model` fallback passed to `orch claim`.

### Worker run effort resolution

When `orch claim` records `run_effort` on a task, it resolves in this order:

1. `$ORCH_HOME/settings.json` lane cell (`lanes.<lane>.<task_effort>.effort`).
2. `config.sh` effort map (`CODEX_EFFORT_MAP`, `GEMINI_EFFORT_MAP`, `SONNET_EFFORT_MAP`), mapping `task-effort=run-effort`.
3. The task's own `effort` (`low`, `medium`, or `high`).

Lane model and effort changes take effect on the next claimed task without restarting workers.

## `settings.json` format

`$ORCH_HOME/settings.json` is optional. Any missing file or `null` field falls back to `config.sh`.

```json
{
  "architect": {
    "provider": "codex",
    "model": "gpt-6-astra",
    "effort": "high"
  },
  "lanes": {
    "codex": {
      "low": {"model": "gpt-6.1-terra", "effort": "low"},
      "high": {"model": "gpt-6-astra", "effort": "xhigh"}
    }
  }
}
```

Validation rules:
- Architect providers: `claude`, `codex`, `gemini`.
- Worker lanes: `codex`, `gemini`, `sonnet`.
- Task efforts: `low`, `medium`, `high`.
- Run efforts: `none`, `low`, `medium`, `high`, `xhigh`, `max`.
- Model names: must match `[A-Za-z0-9._:/-]+` and be at most 80 characters.

## `config.sh` reference

All variables in `config.sh` use `${VAR:-default}` so environment overrides work cleanly.

### Session and worker loop

| Variable | Default | Description |
|---|---|---|
| `ORCH_SESSION` | `nova-orch` | `tmux` session name when started outside an existing `tmux` session |
| `ORCH_PROJECT_ROOT` | Parent of `.orchestra` | Project directory where agents run |
| `ORCH_ARCHITECT` | `claude` | Default architect provider (`claude`, `codex`, or `gemini`) |
| `ORCH_WORKERS` | `codex gemini sonnet` | Space-separated worker panes to launch left-to-right |
| `ORCH_POLL` | `4` | Seconds between `orch claim` polls while a worker is idle |
| `ORCH_TASK_TIMEOUT_MIN` | `45` | Max minutes per task before the worker kills the process tree (`0` disables) |
| `ORCH_DASH_MOTION` | `1` | Dashboard animations (`0` starts with motion off) |

### Architect commands

| Variable | Default | Description |
|---|---|---|
| `ARCHITECT_CLAUDE_CMD` | `claude` | Interactive command when architect provider is `claude` |
| `ARCHITECT_CODEX_CMD` | `codex --sandbox workspace-write --ask-for-approval on-request` | Interactive command when architect provider is `codex` |
| `ARCHITECT_GEMINI_CMD` | `agy` | Interactive command when architect provider is `gemini` |
| `CLAUDE_CMD` | `claude` | Legacy alias honored when `ARCHITECT_CLAUDE_CMD` is unset |

### Worker commands and model tiers

Worker commands use `{model}` and `{effort}` placeholders filled at runtime from the claimed task.

| Variable | Default |
|---|---|
| `CODEX_CMD` | `codex exec --sandbox workspace-write -c approval_policy=never --skip-git-repo-check -m {model} -c model_reasoning_effort={effort}` |
| `CODEX_MODEL_LOW` | `gpt-6.1-terra` |
| `CODEX_MODEL_MEDIUM` | `gpt-6.2-sol` |
| `CODEX_MODEL_HIGH` | `gpt-6-astra` |
| `CODEX_EFFORT_MAP` | `""` |
| `GEMINI_CMD` | `agy --no-server --sandbox --mode auto --model {model}-{effort} -p` |
| `GEMINI_MODEL_LOW` | `gemini-4-hydrogen` |
| `GEMINI_MODEL_MEDIUM` | `gemini-4-hydrogen` |
| `GEMINI_MODEL_HIGH` | `gemini-4-neon` |
| `GEMINI_EFFORT_MAP` | `low=high,medium=high` |
| `SONNET_CMD` | `claude -p --model {model} --effort {effort} --permission-mode bypassPermissions` |
| `SONNET_MODEL` | `sonnet` |
| `SONNET_MODEL_LOW` | `$SONNET_MODEL` |
| `SONNET_MODEL_MEDIUM` | `$SONNET_MODEL` |
| `SONNET_MODEL_HIGH` | `$SONNET_MODEL` |
| `SONNET_EFFORT_MAP` | `""` |

## Common customizations

### Disable a worker lane

To run without `sonnet` (for example, to save Claude usage for the architect), set in `config.sh`:

```bash
ORCH_WORKERS="codex gemini"
```

### Restrict worker permissions

For read-only inspection or safer dry runs, adjust the worker commands in `config.sh`:
- Codex: replace `--sandbox workspace-write` with `--sandbox read-only`.
- Gemini (`agy`): replace `--mode auto` with `--mode plan`.

Read-only modes prevent workers from editing files during headless runs.

### Resetting overrides

To discard runtime overrides in `settings.json` and go back to `config.sh` defaults:

```bash
orch architect --reset
orch model codex high --reset
```

### Use it in more than one project

`install.sh` links `nova-agents` to the first install and keeps that link when you install again elsewhere. For a second project, start its own copy with `bash .orchestra/start.sh` and give it its own `ORCH_SESSION` in `config.sh`, so the two teams stay separate.
