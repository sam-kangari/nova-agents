# Configuration

Nova Agents uses two configuration layers:

1. `config.sh`: versioned shell defaults sourced by `start.sh`, `install.sh`, `bin/worker`, `bin/architect`, and loaded by `bin/orch` when environment variables are not already set.
2. `$ORCH_HOME/settings.json`: git-ignored runtime overrides written atomically under the board lock by `orch architect`, `orch model`, `orch agent`, `orch config`, `nova-agents --architect`, and the dashboard (`M`, `S`, `m`, `c`).

Never edit `settings.json` directly while the board is running; use `orch` or the dashboard so writes are locked and validated. Changes to `agents` or `orch config` are blocked when `ORCH_AGENT` is a worker lane so workers cannot register commands or alter their own limits.

## Precedence rules

In general, `$ORCH_HOME/settings.json` wins over `config.sh` and environment variables for every setting it manages (`architect`, `lanes`, `agents`, `dashboard`, and `worker`).

### Architect settings

1. `$ORCH_HOME/settings.json` (`architect.provider`, `architect.model`, `architect.effort`) when present and non-null.
2. `config.sh` / environment (`ORCH_ARCHITECT`, default `claude`, plus the matching `ARCHITECT_*_CMD`).

Changing the architect provider via `orch architect <provider>` drops any previously saved `model` and `effort` unless you pass them in the same command.

### Agent enablement and commands

1. `$ORCH_HOME/settings.json` (`agents.<id>.enabled`). Built-in lanes keep their type (`codex`, `gemini`, `claude`) and role (`builder`); added agents store `type`, `enabled`, `command`, and `role`.
2. For built-in lanes without a saved `enabled` boolean, `ORCH_WORKERS` in `config.sh` / environment decides whether the lane is enabled (default `codex gemini sonnet`). Added agents default to enabled unless `--disabled` is passed.

### Worker model resolution

When `orch claim` selects a task for a worker lane, it picks the model in this order:

1. Per-task `model_override` (`orch add --model`, `orch edit --model`, `orch reject --model`, `orch requeue --model`).
2. `$ORCH_HOME/settings.json` lane cell (`lanes.<lane>.<task_effort>.model`).
3. Type defaults from `config.sh` (for `codex`, `gemini`, and `claude` types, including added agents of those types: `CODEX_MODEL_*`, `GEMINI_MODEL_*`, `SONNET_MODEL_*`, passed via `--model-map` and `--model`).

`ollama`, `lmstudio`, and `custom` agents have no built-in model defaults in `config.sh`, so `--model` is required when adding `ollama`, `lmstudio`, or a `custom` command containing `{model}`.

### Worker run effort resolution

When `orch claim` records `run_effort` on a task, it resolves in this order:

1. `$ORCH_HOME/settings.json` lane cell (`lanes.<lane>.<task_effort>.effort`).
2. `config.sh` effort map (`CODEX_EFFORT_MAP`, `GEMINI_EFFORT_MAP`, `SONNET_EFFORT_MAP` for `codex`, `gemini`, and `claude` types), mapping `task-effort=run-effort`.
3. The task's own `effort` (`low`, `medium`, or `high`).

### Dashboard and worker options (`orch config`)

1. `$ORCH_HOME/settings.json` (`dashboard.motion`, `dashboard.agents`, `worker.poll`, `worker.timeout_min`).
2. Environment / `config.sh` (`ORCH_DASH_MOTION`, `ORCH_POLL`, `ORCH_TASK_TIMEOUT_MIN`).
3. Built-in fallbacks (`motion` on, `agents` cards, `poll` `4` s, `timeout_min` `45` min).

## What applies at once vs after a restart

| Change | When it takes effect | Notes |
|---|---|---|
| `dashboard.motion` (`m` or `orch config`) | At once | Dashboard watches `settings.json` and `config.sh` |
| `dashboard.agents` (`c` or `orch config`) | At once | Switches between cards and table immediately |
| `worker.poll` (`orch config` or `S`) | Next poll tick | Workers re-read `settings.json` whenever its checksum changes |
| `orch agent disable` (or `Space` in `S`) | Next poll tick | Currently running task finishes normally; no new tasks are claimed |
| `orch agent enable` on a pane already open | Next poll tick | Worker resumes claiming tasks |
| `orch model`, `orch agent set`, `worker.timeout_min` | Next claimed task | Re-read on `settings.json` change and before each task |
| `orch architect` (or `M` architect edit) | `nova-agents restart` | Relaunches the architect pane |
| Enabling or adding an agent without a live pane | `nova-agents restart` | `S` screen flags `needs nova-agents restart` |
| `config.sh` layout/session edits (`ORCH_SESSION`, `ORCH_WORKERS`) | `nova-agents restart` | `start.sh` reads pane layout only at launch |

## Agents and limits

Up to 8 agents may exist in the registry: the 3 built-in lanes (`codex`, `gemini`, `sonnet`) followed by up to 5 added agents. Built-in lanes can be disabled and have their models overridden, but cannot be removed or retyped.

Added agent IDs must match `[a-z][a-z0-9_-]{0,15}` and cannot be reserved (`architect`, `claude`, `user`, `any`, `all`, `codex`, `gemini`, `sonnet`).

Supported agent types and command templates:

| Type | Command source | Default command template |
|---|---|---|
| `claude` | `SONNET_CMD` | `claude -p --model {model} --effort {effort} --permission-mode bypassPermissions` |
| `codex` | `CODEX_CMD` | `codex exec --sandbox workspace-write -c approval_policy=never --skip-git-repo-check -m {model} -c model_reasoning_effort={effort}` |
| `gemini` | `GEMINI_CMD` | `agy --no-server --sandbox --mode auto --model {model}-{effort} -p` |
| `ollama` | `OLLAMA_CMD` | `codex exec --oss --local-provider ollama --sandbox workspace-write -c approval_policy=never --skip-git-repo-check -m {model}` |
| `lmstudio` | `LMSTUDIO_CMD` | `codex exec --oss --local-provider lmstudio --sandbox workspace-write -c approval_policy=never --skip-git-repo-check -m {model}` |
| `custom` | `agents.<id>.command` | User-supplied single line (1-500 chars, no control characters) |

Commands are split on whitespace into an argument list and executed directly without a shell or `eval`. Placeholders `{model}`, `{effort}`, and `{prompt_file}` are substituted before execution; if `{prompt_file}` does not appear, the prompt text is appended as the final argument. For `claude` agents, if `--effort` is `none`, the `--effort` flag is omitted, and if `--output-format` is not already present, output streams through `bin/claude-stream`.

Important limits:
- **Local models (`ollama`, `lmstudio`)**: your local inference server must already be running (`http://localhost:11434` for Ollama, `http://localhost:1234` for LM Studio, overridable with `OLLAMA_HOST` and `LMSTUDIO_HOST`), and the selected model must support tool calling so the agent can inspect files and run commands.
- **Custom commands (`custom`)**: custom commands execute directly with your user permissions and **no sandbox** unless your command provides one.

## `orch config` keys

| Key | Allowed values | Default / env fallback | Description |
|---|---|---|---|
| `dashboard.motion` | `on` \| `off` | `ORCH_DASH_MOTION` (`on`) | Spinners, pulsing borders, activity waves, bar glints, and status flashes |
| `dashboard.agents` | `cards` \| `table` | `cards` | Agent display mode on the overview screen |
| `worker.poll` | `1`-`60` | `ORCH_POLL` (`4`) | Seconds between `orch claim` polls while a worker is idle |
| `worker.timeout_min` | `0`-`1440` | `ORCH_TASK_TIMEOUT_MIN` (`45`) | Max minutes a task may run before the worker kills the process tree (`0` disables) |

## `settings.json` format

`$ORCH_HOME/settings.json` is optional. Any missing file or `null` field falls back to `config.sh`.

```json
{
  "architect": {
    "provider": "codex",
    "model": "gpt-6-astra",
    "effort": "high"
  },
  "agents": {
    "sonnet": {"enabled": false},
    "local": {"type": "ollama", "enabled": true, "command": null, "role": "builder"}
  },
  "lanes": {
    "codex": {
      "low": {"model": "gpt-6.1-terra", "effort": "low"},
      "high": {"model": "gpt-6-astra", "effort": "xhigh"}
    },
    "local": {
      "low": {"model": "qwen2.5-coder:14b"},
      "medium": {"model": "qwen2.5-coder:14b"},
      "high": {"model": "qwen2.5-coder:14b"}
    }
  },
  "dashboard": {"motion": true, "agents": "cards"},
  "worker": {"poll": 4, "timeout_min": 45}
}
```

Validation rules:
- Architect providers: `claude`, `codex`, `gemini`.
- Task efforts: `low`, `medium`, `high`.
- Run efforts: `none`, `low`, `medium`, `high`, `xhigh`, `max`.
- Model names: 1-80 characters matching `[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}`.

## `config.sh` reference

All variables in `config.sh` use `${VAR:-default}` so environment overrides work cleanly.

### Session and worker loop

| Variable | Default | Description |
|---|---|---|
| `ORCH_SESSION` | `nova-orch` | `tmux` session name when started outside an existing `tmux` session |
| `ORCH_PROJECT_ROOT` | Parent of `.orchestra` | Project directory where agents run |
| `ORCH_ARCHITECT` | `claude` | Default architect provider (`claude`, `codex`, or `gemini`) |
| `ORCH_WORKERS` | `codex gemini sonnet` | Default enabled built-in worker panes, left-to-right |
| `ORCH_POLL` | `4` | Seconds between `orch claim` polls while a worker is idle |
| `ORCH_TASK_TIMEOUT_MIN` | `45` | Max minutes per task before the worker kills the process tree (`0` disables) |
| `ORCH_DASH_MOTION` | `1` (env) | Environment default for dashboard animations when `dashboard.motion` is unset (`0` starts still) |
| `OLLAMA_HOST` | `http://localhost:11434` (env) | Base URL checked by `orch agent test` for `ollama` agents |
| `LMSTUDIO_HOST` | `http://localhost:1234` (env) | Base URL checked by `orch agent test` for `lmstudio` agents |

### Architect commands

| Variable | Default | Description |
|---|---|---|
| `ARCHITECT_CLAUDE_CMD` | `claude` | Interactive command when architect provider is `claude` |
| `ARCHITECT_CODEX_CMD` | `codex --sandbox workspace-write --ask-for-approval on-request` | Interactive command when architect provider is `codex` |
| `ARCHITECT_GEMINI_CMD` | `agy` | Interactive command when architect provider is `gemini` |
| `CLAUDE_CMD` | `claude` | Legacy alias honored when `ARCHITECT_CLAUDE_CMD` is unset |

### Worker commands and model tiers

Worker commands use `{model}`, `{effort}`, and optional `{prompt_file}` placeholders filled at runtime from the claimed task.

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
| `OLLAMA_CMD` | `codex exec --oss --local-provider ollama --sandbox workspace-write -c approval_policy=never --skip-git-repo-check -m {model}` |
| `LMSTUDIO_CMD` | `codex exec --oss --local-provider lmstudio --sandbox workspace-write -c approval_policy=never --skip-git-repo-check -m {model}` |

## Common customizations

### Disable a worker lane

To turn off `sonnet` (for example, to save Claude usage for the architect) without editing `config.sh`:

```bash
orch agent disable sonnet
```

Or toggle it with `Space` in the dashboard `S` settings screen. You can also edit `ORCH_WORKERS="codex gemini"` in `config.sh` as the versioned default.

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
orch config worker.poll --reset
```

### Use it in more than one project

`install.sh` links `nova-agents` to the first install and keeps that link when you install again elsewhere. For a second project, start its own copy with `bash .orchestra/start.sh` and give it its own `ORCH_SESSION` in `config.sh`, so the two teams stay separate.
