# Commands reference

This page documents the `nova-agents` launcher (`start.sh`) and the `orch` task and message bus CLI (`bin/orch`).

## Launcher (`nova-agents`)

`install.sh` symlinks `start.sh` to `~/.local/bin/nova-agents`.

```bash
nova-agents                              # open the team, or jump to the running window
nova-agents "add auth tests to api"      # open and pass a goal to the architect
nova-agents --architect codex "goal"     # save architect choice (claude|codex|gemini) and open
nova-agents architect [NAME]             # show or set architect provider without opening
nova-agents restart [--architect NAME]   # close panes and reopen (keeps board state)
nova-agents kill                         # stop workers, dashboard, and architect pane
nova-agents help                         # print usage summary
```

Aliases for `kill`: `stop`, `close`, `quit`, `exit`.

Behavior notes:
- Inside an existing `tmux` session, the team opens as a `nova-agents` window in your current session. Outside `tmux`, it starts a dedicated session (`ORCH_SESSION`, default `nova-orch`).
- If a team is already running with a different architect and you pass `--architect NAME`, the launcher saves the new choice and tells you to run `nova-agents restart` to switch panes.

## Board CLI (`orch`)

`install.sh` symlinks `bin/orch` to `~/.local/bin/orch`.

Environment defaults:
- `ORCH_HOME`: board root (defaults to the `.orchestra` directory containing `bin/orch`).
- `ORCH_AGENT`: default sender for `--from` (defaults to `user`).
- `claude` is accepted everywhere as an alias for `architect` (`--to claude`, `inbox claude`, `hb claude`, `--from claude`, `ORCH_AGENT=claude`) and is normalized to `architect` on write.

### Setup and inspection

#### `orch init`
Initialize `$ORCH_HOME/state/` (`tasks/`, `agents/`, `logs/`, `inbox/`, `trash/`), `events.jsonl`, `.lock`, and default offline heartbeat files.

#### `orch status [--plain] [--tips]`
Print a summary of all agents (`architect`, `codex`, `gemini`, `sonnet`), active tasks, models, heartbeat ages, task status counts, and a completion bar.
- `--plain`: disable ANSI colors.
- `--tips`: print a short command reminder line at the bottom.

#### `orch list` (alias `orch ls`) `[--status LIST] [--to AGENT] [--all] [--json]`
List tasks on the board. By default, shows open tasks (`queued`, `running`, `review`, `blocked`) plus tasks finished within the last hour.
- `--status`: comma-separated statuses to include (`queued`, `running`, `review`, `blocked`, `done`, `failed`, `cancelled`).
- `--to`: filter by assigned lane (`architect`, `codex`, `gemini`, `sonnet`, `any`).
- `--all`: include all finished tasks regardless of age.
- `--json`: output a JSON array of matching task objects.

#### `orch show ID [--json]`
Show full task details: status, owner, priority, effort, model, working directory, dependencies, owned files, acceptance criteria, body, notes, `## RESULT`, and log path.

#### `orch tail ID [-n N]`
Print the last `N` lines (default `40`) of `state/logs/ID.log`.

#### `orch log [-n N]`
Print the last `N` events (default `30`) from `state/events.jsonl`.

#### `orch stats [--json]`
Show per-lane and overall metrics (`done`, `failed`, `review`, `queued`, `rework`, `avg_seconds`, `busy_seconds`) and a 24-hour completion histogram (`per_hour`, oldest hour first). `rework` counts `reject` events.

#### `orch reset --yes`
Archive the current `state/` folder to `archive/YYYYMMDD-HHMMSS/` and initialize a clean board. `--yes` is required.

### Task creation and editing

#### `orch add --to AGENT --title TITLE [options]`
Create a new `queued` task and print its generated `T-XXXX` ID.
- `--to AGENT`: `codex | gemini | sonnet | architect | claude | any`.
- `--title TITLE`: short task title.
- `--body TEXT|-`: task instructions (`-` reads from stdin).
- `--body-file PATH`: read body from a file.
- `--deps ID,...`: comma-separated task IDs that must reach `done` before this task can be claimed.
- `--files PATH,...`: comma-separated file paths or globs owned by this task.
- `--cwd DIR`: subdirectory relative to `ORCH_PROJECT_ROOT` where the worker runs.
- `--accept TEXT`: acceptance criteria and verification commands.
- `--priority 1|2|3`: `1` high, `2` normal (default), `3` low.
- `--effort low|medium|high`: task effort tier (default `medium`).
- `--model MODEL`: per-task model override (`model_override`, letters, digits and `._:/-`, starting with a letter or digit, max 80 chars).
- `--from AGENT`: override creator identity.

#### `orch edit ID [options]`
Modify fields on an existing task. Only the flags you pass are changed; passing an empty string `""` clears `deps`, `files`, `cwd`, `accept`, or `model` (`model_override`). Emits an `edit` event.
- Allowed on any status except `running` (exits `1` if `running`; cancel the task first).
- Supported flags: `--title`, `--body`, `--body-file`, `--to`, `--priority`, `--effort`, `--model`, `--deps`, `--files`, `--cwd`, `--accept`.
- `--deps` validates that every referenced ID exists and rejects self-dependencies or cycles.

#### `orch note ID TEXT [--from AGENT]`
Append a timestamped note to a task without changing its status.

### Worker lifecycle

#### `orch claim AGENT [--model M] [--model-map MAP] [--force] [--json]`
Atomically claim the highest-priority (then oldest) `queued` task assigned to `AGENT` or `any` whose `--deps` are all `done`. Exits `3` if no task is ready.
- Resolves the task model in precedence order: `model_override`, `settings.json` lane cell, `--model-map` (`low=a,medium=b,high=c`), `--model`.
- Records `run_effort` on the task (from `settings.json` lane cell effort, else `*_EFFORT_MAP`, else task `effort`).
- Appends a run entry to `runs` on the task.
- `--force`: claim a new task even if another task is already `running` for `AGENT`.

#### `orch submit ID [--result TEXT | --result-file PATH] [--from AGENT]`
Move a `running` task to `review` and store its result. Exits `5` if the task is no longer `running`.

#### `orch fail ID [--result TEXT | --result-file PATH] [--from AGENT]`
Mark a `running` task `failed` and store its output. Exits `5` if the task is no longer `running`.

#### `orch block ID --reason TEXT [--from AGENT]`
Mark a `running` task `blocked` and append the reason as a note. Exits `5` if the task is no longer `running`.

#### `orch done ID [--result TEXT] [--from AGENT]`
Mark a task `done` directly without going through `review`.

#### `orch wait [ID ...] [--timeout SEC] [--interval SEC]`
Block until all given task IDs (or all `queued`/`running` tasks if none are listed) leave `queued` and `running`.
- `--timeout`: max seconds to wait (`0` waits indefinitely; exits `4` on timeout).
- `--interval`: polling interval in seconds (default `5`).

### Review, rework, cancellation, and trash

#### `orch approve ID [--note TEXT] [--from AGENT]`
Mark a task `done` and record an optional approval note.

#### `orch reject ID --note TEXT [--to AGENT] [--effort low|medium|high] [--model M] [--from AGENT]`
Return a task to `queued` with rework notes and emit a `reject` event. Optionally reassign `--to`, change `--effort`, or set a `--model` override.

#### `orch requeue ID [--to AGENT] [--effort low|medium|high] [--model M] [--from AGENT]`
Return a task to `queued` (for example after `blocked`, `failed`, or worker shutdown). Optionally update `--to`, `--effort`, or `--model`.

#### `orch cancel ID [--reason TEXT] [--from AGENT]`
Mark a task `cancelled`. If the task is `running`, the worker checks status every 5 seconds, kills the running subprocess tree, and returns to idle polling without submitting.

#### `orch rm ID [--force]`
Move a task JSON and its logs from `state/` to `state/trash/`.
- Refuses `running` tasks.
- Refuses tasks that unfinished tasks depend on unless `--force` is passed (which also removes that dependency from the dependent tasks).
- Task IDs are never reused.

#### `orch restore ID`
Restore a removed task and its logs from `state/trash/` back to `state/` with its previous status.

#### `orch trash [--json]`
List tasks currently stored in `state/trash/`.

### Messaging and heartbeats

#### `orch msg --to AGENT [--task ID] [--from AGENT] [TEXT...]`
Send a message to `architect` (`claude`), `codex`, `gemini`, `sonnet`, `user`, or `all`. Reads stdin if `TEXT` is omitted. Writes to `state/inbox/<agent>.jsonl` and `state/events.jsonl`.

#### `orch inbox AGENT [--peek]`
Print queued messages for `AGENT` and clear its inbox file. Pass `--peek` to read without clearing.

#### `orch heartbeat` (alias `orch hb`) `AGENT [--status S] [--task ID] [--note TEXT] [--pid PID] [--model M] [--provider P] [--effort E] [--announce]`
Update `state/agents/<agent>.json`. When `--announce` is set with `--note`, also appends a `status` event to `events.jsonl`.

#### `orch nudge AGENT TEXT...`
Send literal keystrokes followed by `Enter` to the interactive `tmux` pane whose `@orch_role` matches `AGENT`.

### Architect and lane model settings

See [Configuration](configuration.md) for full details and precedence rules.

#### `orch architect [--json]`
Show the effective architect settings: `{"provider", "model", "effort"}`.

#### `orch architect claude|codex|gemini [--model M] [--effort E]`
Save architect provider, model, and effort to `$ORCH_HOME/settings.json`. Takes effect on the next `nova-agents restart`. Changing provider clears any previous saved model and effort unless passed in the same command.

#### `orch architect --reset`
Remove saved architect overrides from `$ORCH_HOME/settings.json` and revert to `config.sh`.

#### `orch model [--json]`
Display the effective model, run effort, and source (`config` or `settings`) for every worker lane and task effort (`low`, `medium`, `high`).

#### `orch model LANE EFFORT [MODEL] [--effort E]`
Save a model and/or run effort for `LANE` (`codex`, `gemini`, `sonnet`) at task tier `EFFORT` (`low`, `medium`, `high`) in `$ORCH_HOME/settings.json`. Applies to the next claimed task.

#### `orch model LANE EFFORT --reset`
Clear the `$ORCH_HOME/settings.json` override for that lane and effort tier so it falls back to `config.sh`.
