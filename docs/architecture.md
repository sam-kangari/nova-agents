# Architecture

Nova Agents coordinates a lead agent and multiple headless builder workers using plain JSON files on disk, Unix file locking, and either a multi-pane `tmux` layout or a headless foreground supervisor (`bin/team`).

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

`start.sh` queries `orch agent --json` and opens one worker pane per enabled agent under the dashboard. Up to 4 enabled workers share a single row; 5 to 8 workers split across two rows. `stop_workers` builds its process-matching pattern dynamically from the registered agent IDs so `nova-agents kill` and `nova-agents restart` stop all workers cleanly.

Window and pane metadata are stored in `tmux` user options (`@orch_id`, `@orch_run`, `@orch_win`, `@orch_role`, `@title`). That lets `start.sh` and `orch nudge` locate panes accurately even if you rename windows or move them across sessions.

## Architect identity and playbook

- The lead agent's board ID is always `architect`, regardless of whether it runs `claude`, `codex`, or `gemini` (`agy`).
- Worker lanes keep their own IDs (`codex`, `gemini`, `sonnet`, plus any added agents). Keeping `architect` separate allows running Codex as the architect alongside the `codex` worker lane without colliding on claims or heartbeats.
- `claude` remains accepted everywhere as an alias for `architect` (`--to claude`, `inbox claude`, `hb claude`, `--from claude`, `ORCH_AGENT=claude`) and is normalized on write. Legacy records using `claude` are read as `architect`.
- The single source of truth for the lead playbook is `claude/skills/orchestrator/SKILL.md`. Claude receives it as a skill in `.claude/skills/orchestrator/SKILL.md`; `bin/architect` instructs Codex and Gemini architects to read that file before acting.
- `bin/architect` exports `ORCH_AGENT=architect`, sends heartbeats with `provider`, `model`, and `effort`, and handles exit behavior: in `tmux` mode it re-acquires the team lock for the current run with its own PID, closes the team automatically if the architect exits cleanly (`0`) with no `running` tasks, and otherwise prompts before closing. With `ORCH_FRONTEND=app`, it skips team locking, close-on-exit, and exit prompts, exiting directly with the CLI's exit code (`127` if the CLI binary is missing).

## Agent registry

`bin/orch` is the single authority for the worker registry (`agent_registry()`):

1. **Built-in lanes**: `codex` (type `codex`), `gemini` (type `gemini`), and `sonnet` (type `claude`) always appear first with role `builder`. Their `enabled` state comes from `settings.json` (`agents.<id>.enabled`) when present, otherwise from `ORCH_WORKERS` in `config.sh`. They cannot be removed or retyped.
2. **Added agents**: `settings.json` (`agents.<id>`) may add agents up to a total registry cap of **8** agents. Valid IDs match `[a-z][a-z0-9_-]{0,15}` and exclude reserved names (`architect`, `claude`, `user`, `any`, `all`, `codex`, `gemini`, `sonnet`).
3. **Types and command resolution**:
   - `claude`, `codex`, `gemini`, `ollama`, and `lmstudio` resolve their command templates from `SONNET_CMD`, `CODEX_CMD`, `GEMINI_CMD`, `OLLAMA_CMD`, and `LMSTUDIO_CMD` in `config.sh` / environment (falling back to `bin/orch` defaults).
   - `custom` reads a single-line command (1-500 characters, no control characters) from `settings.json`.
   - Each registry entry exposes `id`, `type`, `role`, `enabled`, `builtin`, `command`, and `bin` (first token of `command`).
4. **Write guard**: when `ORCH_AGENT` resolves to a worker lane in the registry, `bin/orch` refuses `orch agent add|set|enable|disable|rm` and `orch config` writes so workers cannot register arbitrary commands or raise their own limits.
5. **Dashboard view**: the dashboard queries `orch agent --json` and `orch config --json` whenever `settings.json` or `config.sh` changes (with a read-only `dash/data.py` fallback if `orch` cannot answer).

## Board state on disk

All mutable state lives under `$ORCH_HOME/state/` (git-ignored):

```
.orchestra/
  settings.json           runtime architect, agent, model, dashboard, and worker overrides (git-ignored)
  archive/<timestamp>/    previous boards archived by `orch reset --yes`
  state/
    .lock                 fcntl.flock exclusive lock file for all writes
    .counter              monotonic integer counter for T-XXXX task IDs
    team.json             active frontend lock (owner, run, pid, started)
    events.jsonl          append-only JSON lines event log
    tasks/
      T-0001.json         one JSON file per active or finished task
    checks/
      C-0001.json         joint check definitions and latest run metadata
    agents/
      architect.json      architect heartbeat (includes provider, model, effort, session)
      <agent>.json        one heartbeat file per registered worker agent
    inbox/
      <agent>.jsonl       pending messages for <agent>, cleared on `orch inbox`
    logs/
      T-0001.log          combined worker stdout/stderr log
      T-0001.prompt.md    full prompt sent to the worker CLI
      T-0001.result.md    extracted ## RESULT section (or tail fallback)
      C-0001.log          full output from the latest joint check run
    trash/                tasks and logs moved by `orch rm` (restorable via `orch restore`)
```

### Locking and atomicity

- Every mutation in `bin/orch` acquires an exclusive `fcntl.flock` lock on `state/.lock`.
- Task files, check files, agent heartbeats, `state/team.json`, and `settings.json` are written to a `.tmp` file and moved into place with `os.replace`.
- Task IDs come from `state/.counter` and check IDs are tracked separately; neither is ever reused, even after `orch rm` or `orch cancel`.
- `orch reset --yes` keeps `state/.lock`, `state/.counter`, and `state/team.json` in place and archives `checks/` along with tasks and logs. Boards without a `checks/` folder keep working.
- `orch snapshot --json` reads `team.json`, `architect`, `agents`, `tasks`, `checks` (records plus computed `state`), `counts`, `config`, and recent `events` under a single `state/.lock` acquisition (`schema: 1`) so external frontends receive a consistent board view.
- `orch check run` never holds `state/.lock` while the check command executes: it reads member tasks and their `attempts` under the lock, releases the lock, runs the command through the shell in its own process group (with `stdin` as `/dev/null`, cwd confined inside `ORCH_PROJECT_ROOT` even across symlinks, killing the whole process group on timeout or `Ctrl-C`), then re-acquires the lock to save. If the check was removed while running, it saves nothing and exits `1`. Saving records the pre-run `attempts` snapshot, so any member reworked mid-run leaves the check `stale` instead of reporting a pass.

## Team lock

Only one frontend (`tmux`, `app`, or `headless`) may own a team at a time, coordinated via `state/team.json` (`{"owner", "run", "pid", "started"}`):

- **Live vs stale**: a lock record is considered **live** if `started` is less than 30 seconds ago or `pid` still exists (`os.kill(pid, 0)` succeeds or raises `PermissionError`); otherwise it is **stale**.
- **Acquire and release**: `orch team acquire` succeeds when free, stale, or already held by the same `run` (updating `owner` and `pid` while keeping `started`). Another live run is refused with exit `6` unless `--force` is given. `orch team release --run R` removes `team.json` only when `run` matches `R`. Worker lanes (`ORCH_AGENT` in the registry) are blocked from acquiring or releasing.
- **Launcher coordination**: `start.sh` checks `orch team --json` before opening or closing panes and exits `6` if a live `app` or `headless` run holds the lock (`nova-agents kill` also refuses to stop a non-`tmux` run). Before opening panes, `start.sh` acquires the lock as `tmux`, and `bin/architect` re-acquires the same run with its own PID so ownership stays alive for the lifetime of the architect pane.
- **Nudge routing**: `orch nudge` inspects `team.json` under the board lock; when a live non-`tmux` frontend holds the lock, it logs the `nudge` event to `state/events.jsonl` and prints `nudged` without invoking `tmux`.

### Task schema

Each task file (`state/tasks/T-XXXX.json`) stores:
- Identity and routing: `id`, `title`, `body`, `to`, `from`, `priority` (`1`-`3`), optional `order` (set by `orch move`), `effort` (`low|medium|high`), `deps`, `files`, `cwd`, `accept`.
- Execution metadata: `model_override`, `model` (what it actually ran on), `run_effort`, `attempts`, `runs` (list of `{"agent", "model", "effort", "started", "finished", "outcome"}`).
- State and output: `status`, `created`, `updated`, `started`, `finished`, `notes`, `result`.

Run entries may also have `result` (up to 16 KB of UTF-8 text, ending with a `(cut)` line when shortened) and `progress` (`{"step": int, "total": int, "text": string, "ts": float}`). These fields are optional for older boards. `submit` and `fail` retain each run's result, and the task-level result keeps its existing behavior. Notes retain `{from, ts, text}`, including `CHANGES REQUESTED: `, `APPROVED: `, `BLOCKED: `, and `FOLLOW UP: ` prefixes.

### Joint check schema

Each joint check file (`state/checks/C-XXXX.json`) stores:
`{"id", "tasks": [ids], "run", "cwd", "timeout", "from", "created", "updated", "last"}`

- `last` is `null` before the first run, or `{"outcome": "passed|failed|timeout", "exit": int|null, "started", "finished", "attempts": {"T-0001": 1}, "output": "tail, max 16 KB"}`. The full output of the latest run is stored in `state/logs/C-XXXX.log`.
- Check state is computed on read and never stored on disk:
  - `pending`: `last` is `null` (not run yet).
  - `stale`: any member task is not `review` or `done`, or its current `attempts` differs from `last.attempts`. Sending one member back therefore blocks approval of the others at once, before the rework is even claimed.
  - `passed` or `failed`: otherwise derived from `last.outcome` (`timeout` counts as `failed`).
- `orch check add`, `orch check run`, and `orch check rm` append a `check` event to `state/events.jsonl`. All three are refused (exit `1`) when `ORCH_AGENT` is a worker lane.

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
- `orch claim` selects the next `queued` task in `(priority, order or created, id)` order assigned to the worker or `any` whose `deps` are all `done`.
- If the claiming agent is disabled in the registry, `orch claim` exits `3` without claiming. Disabling an agent does not abort a task that is already `running`.
- `orch submit`, `orch fail`, and `orch block` require the task to still be `running`; otherwise they leave the task unchanged and exit `5`.
- `orch continue` accepts a nonblank note from review, done, failed, blocked, or cancelled. It preserves history, clears the current execution times and queue order, appends a `FOLLOW UP: ` note, emits a `continue` event, and queues the same task. Queued and running tasks are unchanged. Retry options and the status guard work like `reject`.
- `orch progress` validates the reported step and total (`0 <= step <= total`, `1 <= total <= 100`) and one-line text (at most 120 characters, no controls), then saves only to the open run of a running task. Identical reports do not rewrite it, and progress never adds events.
- **Joint check approval gate**: `orch approve` and `orch done` exit `7` and leave the task unchanged while any joint check containing the task has a computed state other than `passed` (naming the check ID, its state, and `orch check run C-XXXX`). Passing `--force` skips the gate and appends `JOINT CHECK SKIPPED: C-XXXX`.
- **Joint check dependency and removal rules**: two members of the same joint check cannot depend on each other directly or transitively (enforced by `orch check add` and `orch add`/`orch edit --deps`), because the first could never be approved while the dependent could never start. `orch rm` refuses removing a check member without `--force`; `--force` drops it from the check and deletes the check if fewer than 2 members remain.
- Any non-`running` task can be moved to `state/trash/` with `orch rm` and brought back to its prior status with `orch restore`.

## Worker loop (`bin/worker`)

Each worker pane runs `bin/worker <agent-id> <run_id>` for any registered agent:

1. **Startup**: loads agent metadata (`orch agent show`), config (`orch config`), and models (`orch model`), validates that `bin` exists on `PATH` when enabled, and records an initial `idle` or `off` heartbeat.
2. **Poll and hot reload**: on each poll (`worker.poll`, default `4` s), compares the `cksum` of `settings.json`. Only when `settings.json` changes does the worker re-read `orch agent show`, `orch config`, and `orch model`, keeping idle polling lightweight. If disabled, it sends an `off` heartbeat and waits without calling `orch claim`. While idle or off, it refreshes its heartbeat roughly every 24 seconds (or on every poll tick when `worker.poll` is 24 seconds or longer).
3. **Prompt assembly**: when `orch claim` returns a task, the worker re-reads agent, model, and worker settings for that task, verifies `$ORCH_PROJECT_ROOT/$cwd` exists (otherwise marks the task `blocked`), and builds `state/logs/T-XXXX.prompt.md` from:
   - `prompts/<agent>.md` if it exists, otherwise `prompts/worker.md` with `{agent}` and `{role}` substituted
   - Task details from the engine's shared renderer, including any `Joint check: C-XXXX [state] with T-YYYY: CMD` lines. Continued and sent-back tasks get `# THIS TASK CONTINUES` before the brief, with completed runs and notes in time order and the newest message highlighted as the next instruction. Run results have a combined 32 KB prompt budget, with older results shortened first. The worker must inspect existing work and continue it; the CLI session itself is new.
   - `orch inbox <agent>` (if non-empty)
   - `orch list --status running,queued,review` (file ownership awareness)
   - Reminder to finish with a `## RESULT` section
4. **Execution and streaming**: splits the resolved command template on whitespace without a shell, substitutes `{model}`, `{effort}`, and `{prompt_file}` (appending the prompt text as the last argument if `{prompt_file}` is absent), and launches the CLI inside `$WORKDIR` with `< /dev/null` in its own process group, logging to `state/logs/T-XXXX.log` and streaming to the pane.
   - For `claude`-type agents whose command omits `--output-format`, `bin/worker` adds `--output-format stream-json --verbose` and wraps the process with `bin/claude-stream`. `bin/claude-stream` flushes assistant text and short one-line tool summaries (`· Tool: detail`, max 160 chars) as events arrive, passes non-JSON lines through, avoids repeating already-emitted text from the final `result` event, exits non-zero on error, and kills child processes on cancel or timeout. That keeps `T-XXXX.log` updated live so the dashboard activity wave stays active.
5. **5-second watch loop**: every 5 seconds while the subprocess runs, the worker refreshes the `working` heartbeat, checks whether `worker.timeout_min` has elapsed, and checks the task's current status; if it is no longer `running` (for example after `orch cancel`), it kills the subprocess tree and returns to polling without calling `submit` or `fail`.
   - Progress reads seek to a saved byte offset and read only new log bytes in bounded chunks. A bounded partial line and prompt-echo state survive between ticks. The last valid `PROGRESS <step>/<total>: <what you do now>` line is sent through `orch progress`; invalid, missing, or echoed reports have no effect. One final read before submission captures buffered output. A new run resets the cursor and starts without a report.
6. **Result extraction**: strips ANSI escape sequences and echoed prompt text, extracts the last `## RESULT` heading (or the last 40 lines if missing), and calls `orch submit` or `orch fail`.
7. **Shutdown cleanup**: on `INT`, `TERM`, or `HUP`, kills any active child process tree, requeues the active task, notifies `architect`, and sets the worker heartbeat to `offline`.

## Headless team (`bin/team`)

`bin/team run` supervises enabled `bin/worker` processes in the foreground without `tmux`:

1. **Lock and stale cleanup**: acquires `state/team.json` as `app` or `headless` with its own PID (exits `6` if another live run holds it). If `state/team.json` held a stale previous run, terminates leftover worker process groups from that run before spawning new workers.
2. **Process supervision**: starts `bin/worker <id> <run>` in its own session (`start_new_session=True`) for each enabled agent (skipping `claude`-type agents and agents whose command contains the program `claude` when `--skip-claude` is set; workers check this again before each task). Every second, checks `settings.json` and `config.sh` timestamps to reload the registry, spawns workers for newly enabled agents, and restarts exited workers with exponential backoff (`1` s to `30` s, reset to `1` s after `60` s of healthy running). Disabling an agent leaves its worker process to detect the change and stop claiming on its own.
3. **Structured output**: streams worker output and supervisor lifecycle events as flushed JSON lines on stdout (`started`, `worker_started`, `worker_output`, `worker_exited`, `stopping`, `stopped`).
4. **Shutdown and lock loss**: on `SIGTERM`, `SIGINT`, `SIGHUP`, closed stdout pipe, or stdin EOF (with `--stdin-guard`), sends `SIGTERM` to its workers, waits up to `10` s so active tasks requeue cleanly, sends `SIGKILL` to remaining worker process groups, releases the lock, and exits `0`. If another run takes the lock with `--force`, `bin/team` stops its workers without releasing `state/team.json` and exits `7`.

## Dashboard (`dashboard.py` and `dash/`)

- The TUI (`dash/overview.py`, `dash/cards.py`, `dash/board.py`, `dash/settings.py`, `dash/screens.py`, `dash/panels.py`) reads `state/` and `settings.json` directly in read-only mode at most twice per second (0.5 s).
- Redraws run at 12 fps (`FPS = 12`) only while something on screen is animating (`app.animating()`), and drop to 2 redraws per second when idle or when motion is off.
- Agent cards (`dash/cards.py`) animate spinners, pulsing borders, and bar glints only while the agent is working with a fresh heartbeat. For workers the wave also needs the task log `mtime` updated within `QUIET_AFTER` (60 s); otherwise the wave flattens and displays `quiet`.
- All state changes (creating tasks, editing fields, approving, rejecting, requeuing, cancelling, removing, restoring, changing models, adding/editing/enabling/removing agents, and saving `dashboard.*` or `worker.*` config) invoke `bin/orch` via `subprocess` using argument lists without a shell.
- In the `S` settings screen (`dash/settings.py`), `orch agent test` runs on a background daemon thread so the interface stays responsive while waiting on local server checks.
- Task titles, bodies, notes, agent metadata, and worker logs are treated as untrusted text: control characters and escape sequences are stripped before rendering, and column widths account for wide characters so layouts hold down to `44x12` terminals.
