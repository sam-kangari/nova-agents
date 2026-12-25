# Architecture

Nova Agents coordinates a lead agent and multiple headless builder workers using plain JSON files on disk, Unix file locking, and a multi-pane `tmux` layout.

## Workspace layout

`start.sh` opens a single `nova-agents` window in `tmux`:

```
+----------------------+---------------------------+
|                      |  DASHBOARD (dashboard.py) |
|  ARCHITECT           +---------+--------+--------+
|  (interactive CLI)   |  CODEX  | GEMINI | SONNET |
|                      |  worker | worker | worker |
+----------------------+---------+--------+--------+
|  SHELL (orch commands, git, tests)               |
+--------------------------------------------------+
```

Window and pane metadata are stored in `tmux` user options (`@orch_id`, `@orch_run`, `@orch_win`, `@orch_role`, `@title`). That lets `start.sh` and `orch nudge` locate panes accurately even if you rename windows or move them across sessions.

## Architect identity and playbook

- The lead agent's board ID is always `architect`, regardless of whether it runs `claude`, `codex`, or `gemini` (`agy`).
- Worker lanes keep their own IDs: `codex`, `gemini`, and `sonnet`. Keeping `architect` separate allows running Codex as the architect alongside the `codex` worker lane without colliding on claims or heartbeats.
- `claude` remains accepted everywhere as an alias for `architect` (`--to claude`, `inbox claude`, `hb claude`, `--from claude`, `ORCH_AGENT=claude`) and is normalized on write. Legacy records using `claude` are read as `architect`.
- The single source of truth for the lead playbook is `claude/skills/orchestrator/SKILL.md`. Claude receives it as a skill in `.claude/skills/orchestrator/SKILL.md`; `bin/architect` instructs Codex and Gemini architects to read that file before acting.
- `bin/architect` exports `ORCH_AGENT=architect`, sends heartbeats with `provider`, `model`, and `effort`, and handles exit behavior: if the architect exits cleanly (`0`) with no `running` tasks, the team closes automatically; otherwise it prompts before closing and requeues interrupted tasks.

## Board state on disk

All mutable state lives under `$ORCH_HOME/state/` (git-ignored):

```
.orchestra/
  settings.json           runtime architect and lane model overrides (git-ignored)
  archive/<timestamp>/    previous boards archived by `orch reset --yes`
  state/
    .lock                 fcntl.flock exclusive lock file for all writes
    .counter              monotonic integer counter for T-XXXX task IDs
    events.jsonl          append-only JSON lines event log
    tasks/
      T-0001.json         one JSON file per active or finished task
    agents/
      architect.json      architect heartbeat (includes provider, model, effort, session)
      codex.json          worker heartbeat
      gemini.json         worker heartbeat
      sonnet.json         worker heartbeat
    inbox/
      <agent>.jsonl       pending messages for <agent>, cleared on `orch inbox`
    logs/
      T-0001.log          combined worker stdout/stderr log
      T-0001.prompt.md    full prompt sent to the worker CLI
      T-0001.result.md    extracted ## RESULT section (or tail fallback)
    trash/                tasks and logs moved by `orch rm` (restorable via `orch restore`)
```

### Locking and atomicity

- Every mutation in `bin/orch` acquires an exclusive `fcntl.flock` lock on `state/.lock`.
- Task files, agent heartbeats, and `settings.json` are written to a `.tmp` file and moved into place with `os.replace`.
- Task IDs come from `state/.counter` and are never reused, even after `orch rm` or `orch cancel`.

### Task schema

Each task file (`state/tasks/T-XXXX.json`) stores:
- Identity and routing: `id`, `title`, `body`, `to`, `from`, `priority` (`1`-`3`), `effort` (`low|medium|high`), `deps`, `files`, `cwd`, `accept`.
- Execution metadata: `model_override`, `model` (what it actually ran on), `run_effort`, `attempts`, `runs` (list of `{"agent", "model", "effort", "started", "finished", "outcome"}`).
- State and output: `status`, `created`, `updated`, `started`, `finished`, `notes`, `result`.

## Task lifecycle

```
               orch claim (deps done)
  [queued] -----------------------------> [running]
     ^                                     |  |  |  \
     | orch reject / orch requeue          |  |  |   \ orch cancel
     |                                     |  |  |    v
  [review] <--- orch submit ---------------+  |  |  [cancelled]
     |                                        |  |
     | orch approve                           |  +-- orch fail --> [failed]
     v                                        |
   [done]                                     +----- orch block -> [blocked]
```

Notes:
- `orch claim` selects the highest-priority (lowest `priority` number), oldest `queued` task assigned to the worker or `any` whose `deps` are all `done`.
- `orch submit`, `orch fail`, and `orch block` require the task to still be `running`; otherwise they leave the task unchanged and exit `5`.
- Any non-`running` task can be moved to `state/trash/` with `orch rm` and brought back to its prior status with `orch restore`.

## Worker loop (`bin/worker`)

Each worker pane runs `bin/worker <codex|gemini|sonnet> <run_id>`:

1. **Startup**: validates that the configured CLI binary exists on `PATH` and records an initial `idle` heartbeat.
2. **Poll**: calls `orch claim <agent>` every `ORCH_POLL` seconds, refreshing the `idle` heartbeat every 5 poll ticks.
3. **Prompt assembly**: reads `title`, `cwd`, `model`, and `run_effort` from the claimed task, verifies `$ORCH_PROJECT_ROOT/$cwd` exists (otherwise marks the task `blocked`), and builds `state/logs/T-XXXX.prompt.md` from:
   - `prompts/<agent>.md`
   - `orch show T-XXXX`
   - `orch inbox <agent>` (if non-empty)
   - `orch list --status running,queued,review` (file ownership awareness)
   - Reminder to finish with a `## RESULT` section
4. **Execution and 5-second watch loop**: launches the headless CLI inside the working directory with `< /dev/null`, logging to `state/logs/T-XXXX.log` and streaming to the pane. Every 5 seconds it:
   - refreshes the `working` heartbeat
   - checks whether `ORCH_TASK_TIMEOUT_MIN` has elapsed
   - checks the task's current status; if it is no longer `running` (for example after `orch cancel`), it kills the subprocess tree and returns to idle polling without calling `submit` or `fail`
5. **Result extraction**: strips ANSI escape sequences and echoed prompt text, extracts the last `## RESULT` heading (or the last 40 lines if missing), and calls `orch submit` or `orch fail`.
6. **Shutdown cleanup**: on `INT`, `TERM`, or `HUP`, kills any active child process tree, requeues the active task, notifies `architect`, and sets the worker heartbeat to `offline`.

## Dashboard (`dashboard.py` and `dash/`)

- The TUI reads `state/` and `settings.json` directly in read-only mode.
- All state changes (creating tasks, editing fields, approving, rejecting, requeuing, cancelling, removing, restoring, changing models) invoke `bin/orch` via `subprocess` using argument lists without a shell.
- Task titles, bodies, notes, and worker logs are treated as untrusted text: control characters and escape sequences are stripped before rendering, and column widths account for wide characters so layouts hold down to `44x12` terminals.
