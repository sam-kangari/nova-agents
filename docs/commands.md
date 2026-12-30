# Commands reference

This page documents the `nova-agents` launcher (`start.sh`), the `orch` task and message bus CLI (`bin/orch`), and the headless worker supervisor (`bin/team`).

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
- Before opening or closing panes, `start.sh` checks `orch team --json`. If a live `app` or `headless` team holds the lock, `start.sh` prints `team held by <owner> run <run>; use that frontend to stop it` to stderr and exits `6` without opening or stopping anything (`nova-agents kill` also refuses to stop an `app` or `headless` team).
- `start.sh` acquires the team lock as `tmux`, and `bin/architect` re-acquires for the same run with its own PID while open. When `ORCH_FRONTEND=app` is set, `bin/architect` skips acquiring the `tmux` lock, skips closing the team on exit, and skips interactive prompts (exiting with the CLI's exit code, or `127` if the CLI binary is missing).
- Architect chats started in either frontend are remembered. `bin/architect RUN [GOAL]` starts a new chat unless `ORCH_ARCHITECT_RESUME=ID` is set. To reopen a saved chat directly in a terminal, run `ORCH_ARCHITECT_RESUME=ID "$ORCH_HOME/bin/architect" RUN [GOAL]`, using the team's run id (see `orch team --json`) if it is still running. The saved chat's provider wins over current settings; settings themselves do not change. An unknown or invalid id exits `4` before opening a provider or acquiring the team lock.
- Resume uses `claude --resume ID`, `codex [configured options] resume [run options] ID`, or `agy --conversation ID`. The initial architect prompt is not sent again. An optional goal is the next message. `ARCHITECT_CLAUDE_CMD`, `ARCHITECT_CODEX_CMD`, and `ARCHITECT_GEMINI_CMD` still supply the executable and base options. No latest-chat shortcut is used, so a worker's chat cannot be chosen by mistake.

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
Print a summary of all registered agents (`architect`, built-in lanes `codex`, `gemini`, `sonnet`, and any added agents), active tasks, models, heartbeat ages, task status counts, and a completion bar. Disabled agents appear as `off`.
- `--plain`: disable ANSI colors.
- `--tips`: print a short command reminder line at the bottom.

#### `orch list` (alias `orch ls`) `[--status LIST] [--to AGENT] [--all] [--json]`
List tasks on the board. By default, shows open tasks (`queued`, `running`, `review`, `blocked`) plus tasks finished within the last hour.
- `--status`: comma-separated statuses to include (`queued`, `running`, `review`, `blocked`, `done`, `failed`, `cancelled`).
- `--to`: filter by assigned lane (any registered agent, `architect`, `claude`, or `any`).
- `--all`: include all finished tasks regardless of age.
- `--json`: output a JSON array of matching task objects.

#### `orch show ID [--json]`
The `Time` line shows agent time across all runs and the number of runs. A `Progress` line shows the latest run's reported step when one exists. If the task belongs to any joint check, `orch show` prints `Joint check: C-0001 [pending] with T-0002: CMD` (and workers see the same line in their prompt). Full task details include status, owner, priority, effort, model, working directory, dependencies, owned files, acceptance criteria, body, notes, `## RESULT`, and log path. `orch status` also shows running tasks' reported steps and elapsed time. Without a report it shows that it is waiting, with no estimated percentage.

#### `orch tail ID [-n N]`
Print the last `N` lines (default `40`) of `state/logs/ID.log`.

#### `orch log [-n N]`
Print the last `N` events (default `30`) from `state/events.jsonl`.

#### `orch stats [--json]`
Show agent time by lane and for the whole board. Agent time adds up the time spent on each run, including retries. Two agents working for 10 minutes in parallel count as 20 minutes. Running tasks count up to now. Other tasks only count runs with both a start and a finish. The average covers finished runs.

Use `--json` for per-lane and overall metrics (`done`, `failed`, `review`, `queued`, `rework`, `avg_seconds`, `busy_seconds`) and a 24-hour completion histogram (`per_hour`, oldest hour first). `rework` counts `reject` events.

#### `orch reset --yes`
Run this in the terminal once all running tasks finish. It refuses while any task is running. The command moves the board, joint checks, and time history to `.orchestra/archive/YYYYMMDD-HHMMSS/` and starts a clean board at zero agent time. Nothing is deleted. `--yes` is required. Keeps `state/.lock`, `state/.counter`, and `state/team.json` in place.

#### `orch snapshot --json [--events N]`
Read the board, config, agent registry, heartbeats, team status, and recent events under the board lock (`state/.lock`) and print one JSON object (`schema: 1`).
- `--json` is required.
- `--events N`: number of recent events to include (`0` to `1000`, default `100`, newest last; exits `1` if out of range).
- Returns `{"schema", "now", "project", "team", "architect", "agents", "tasks", "checks", "counts", "config", "events"}`:
  - `project`: `{"name", "root"}` resolved from `ORCH_PROJECT_ROOT`.
  - `team`: same structure as `orch team --json`.
  - `architect`: `orch architect --json` fields plus `heartbeat` (`null` if absent) and `chats` (the array returned by `orch architect-chat list --json`). Older engines omit `chats`; clients should hide chat history in that case.
  - `agents`: `orch agent --json` entries, each with `heartbeat` (`null` if absent) and `models` (`low`, `medium`, `high`).
  - `tasks`: valid task objects sorted by `id` (unreadable or invalid task files are skipped rather than failing).
  - `checks`: joint check records sorted by `id`, each including its computed `state` (`pending`, `stale`, `passed`, or `failed`).
  - `counts`: counts for every status (`queued`, `running`, `review`, `blocked`, `done`, `failed`, `cancelled`).
  - `config`: same structure as `orch config --json`.

### Task creation and editing

#### `orch add --to AGENT --title TITLE [options]`
Create a new `queued` task and print its generated `T-XXXX` ID.
- `--to AGENT`: any registered agent, `architect`, `claude`, or `any`. Assigning to a disabled agent still queues the task and prints a warning to stderr.
- `--title TITLE`: short task title.
- `--body TEXT|-`: task instructions (`-` reads from stdin).
- `--body-file PATH`: read body from a file.
- `--deps ID,...`: comma-separated task IDs that must reach `done` before this task can be claimed. Refused if it would make two members of the same joint check depend on each other directly or transitively.
- `--files PATH,...`: comma-separated file paths or globs owned by this task.
- `--cwd DIR`: subdirectory relative to `ORCH_PROJECT_ROOT` where the worker runs. A folder outside the project, also through a link, blocks the task.
- `--accept TEXT`: acceptance criteria and verification commands.
- `--priority 1|2|3`: `1` high, `2` normal (default), `3` low.
- `--effort low|medium|high`: task effort tier (default `medium`).
- `--model MODEL`: per-task model override (`model_override`, letters, digits and `._:/-`, starting with a letter or digit, max 80 chars).
- `--from AGENT`: override creator identity.

#### `orch edit ID [options]`
Modify fields on an existing task. Only the flags you pass are changed; passing an empty string `""` clears `deps`, `files`, `cwd`, `accept`, or `model` (`model_override`). Emits an `edit` event.
- Allowed on any status except `running` (exits `1` if `running`; cancel the task first).
- Supported flags: `--title`, `--body`, `--body-file`, `--to`, `--priority`, `--effort`, `--model`, `--deps`, `--files`, `--cwd`, `--accept`.
- `--deps` validates that every referenced ID exists and rejects self-dependencies, cycles, and any direct or transitive dependency between two members of the same joint check.
- Changing `--priority` clears any saved `order` on the task.

#### `orch move ID (--before ID2 | --after ID2)`
Reorder a `queued` task relative to another distinct `queued` task (any agent mix is allowed). Copies `ID2`'s `priority`, sets a numeric `order` placing `ID` next to `ID2` (renumbering peers in that priority if the gap becomes too small), and logs one `move` event. Queue order everywhere is `(priority, order or created, id)`; `order` is omitted from task JSON and `orch snapshot --json` until set.

#### `orch note ID TEXT [--from AGENT]`
Append a timestamped note to a task without changing its status.

### Worker lifecycle

#### `orch claim AGENT [--model M] [--model-map MAP] [--force] [--json]`
Atomically claim the next `queued` task in `(priority, order or created, id)` order assigned to `AGENT` or `any` whose `--deps` are all `done`. Exits `3` if no task is ready or if `AGENT` is disabled in the registry (disabling an agent does not stop a task that is already `running`).
- Resolves the task model in precedence order: `model_override`, `settings.json` lane cell, `--model-map` (`low=a,medium=b,high=c`), `--model`, then type/lane defaults.
- Records `run_effort` on the task (from `settings.json` lane cell effort, else `*_EFFORT_MAP`, else task `effort`).
- Appends a run entry to `runs` on the task.
- `--force`: claim a new task even if another task is already `running` for `AGENT`.

#### `orch submit ID [--result TEXT | --result-file PATH] [--from AGENT]`
Move a `running` task to `review` and store its result. Exits `5` if the task is no longer `running`.

#### `orch fail ID [--result TEXT | --result-file PATH] [--from AGENT]`
Mark a `running` task `failed` and store its output. Exits `5` if the task is no longer `running`.

Both `submit` and `fail` save the result on the finished `runs` entry as well as keeping the existing `task.result` behavior. Each run's result is limited to 16 KB of UTF-8 text, including a final `(cut)` line when shortened. Earlier run results survive later runs. Old run entries without results remain readable.

#### `orch progress ID --step N --total M [--text T] [--from AGENT]`
Save the latest report on the open run of a `running` task. Step must be between `0` and total, and total between `1` and `100`. Text is optional, one line, at most 120 characters, with no control characters. Invalid input changes nothing. A task that is no longer running is unchanged and returns exit `5`.

The run stores `progress: {"step", "total", "text", "ts"}`. Identical values do not change the timestamp or rewrite the task, and reports write no events. A new run starts without progress. Workers read lines of the form `PROGRESS <step>/<total>: <what you do now>` from new log output on each watch tick and once at exit. They ignore prompt echoes and invalid reports. Output buffered by a CLI until exit is supported.

#### `orch block ID --reason TEXT [--from AGENT]`
Mark a `running` task `blocked` and append the reason as a note. Exits `5` if the task is no longer `running`.

#### `orch done ID [--result TEXT] [--force] [--from AGENT]`
Mark a task `done` directly without going through `review`. Exits `7` without changing the task while any joint check containing the task is not `passed` (printing the check ID, its state, and `orch check run C-XXXX`). Pass `--force` to skip the gate and append the note `JOINT CHECK SKIPPED: C-XXXX`. Worker lanes cannot skip it.

#### `orch wait [ID ...] [--timeout SEC] [--interval SEC]`
Block until all given task IDs (or all `queued`/`running` tasks if none are listed) leave `queued` and `running`.
- `--timeout`: max seconds to wait (`0` waits indefinitely; exits `4` on timeout).
- `--interval`: polling interval in seconds (default `5`).

### Review, rework, cancellation, and trash

#### `orch approve ID [--note TEXT] [--force] [--if-status STATUS] [--from AGENT]`
Mark a task `done` and record an optional approval note. Exits `7` and changes nothing while any joint check containing the task is not `passed` (printing the check ID, its state, and `orch check run C-XXXX`). Pass `--force` to skip the gate and append the note `JOINT CHECK SKIPPED: C-XXXX`. Worker lanes cannot skip it.

#### `orch reject ID --note TEXT [--to AGENT] [--effort low|medium|high] [--model M] [--if-status STATUS] [--from AGENT]`
Return a task to `queued` with rework notes, clear any saved `order`, and emit a `reject` event. Optionally reassign `--to`, change `--effort`, or set a `--model` override.

#### `orch continue ID --note TEXT [--to AGENT] [--effort low|medium|high] [--model M] [--if-status STATUS] [--from AGENT]`
Continue the same ticket from `review`, `done`, `failed`, `blocked`, or `cancelled` with a new instruction. A nonempty, nonblank note is required. From `queued` or `running`, it exits nonzero without changing anything.

The task returns to `queued`, clears `started`, `finished`, and saved `order`, preserves earlier runs, and appends a `FOLLOW UP: <text>` note. It emits a `continue` event and prints `T-0001 -> queued (continued)`. Optional routing, effort, and model changes work like `reject`; `--model ""` clears an override.

The next worker sees `# THIS TASK CONTINUES` before the brief, earlier runs and messages in time order, and the newest message as the work to do now. It must inspect the existing files and build on them. This passes written history and files, without resuming the CLI's own session. Older results are shortened first when the conversation's result budget is exceeded. Sent-back tasks receive the same context.

#### `orch requeue ID [--to AGENT] [--effort low|medium|high] [--model M] [--if-status STATUS] [--from AGENT]`
Return a task to `queued` (for example after `blocked`, `failed`, or worker shutdown) and clear any saved `order`. Optionally update `--to`, `--effort`, or `--model`.

#### `orch cancel ID [--reason TEXT] [--if-status STATUS] [--from AGENT]`
Mark a task `cancelled`. If the task is `running`, the worker checks status every 5 seconds, kills the running subprocess tree, and returns to idle polling without submitting.

`--if-status STATUS` on `approve`, `reject`, `continue`, `requeue` and `cancel` changes nothing unless the task still has that status.

#### `orch rm ID [--force]`
Move a task JSON and its logs from `state/` to `state/trash/`.
- Refuses `running` tasks.
- Refuses tasks that unfinished tasks depend on unless `--force` is passed (which also removes that dependency from the dependent tasks).
- Refuses tasks that belong to a joint check unless `--force` is passed (which drops the task from the check, and removes the check if fewer than 2 members remain).
- Task IDs are never reused.

#### `orch restore ID`
Restore a removed task and its logs from `state/trash/` back to `state/` with its previous status.

#### `orch trash [--json]`
List tasks currently stored in `state/trash/`.

### Joint checks

A joint check ties one shell command to two or more tasks so they are verified together before any of them can be approved.

#### `orch check add ID1 ID2 [ID ...] --run CMD [--cwd DIR] [--timeout SEC]`
Create a joint check over two or more distinct existing tasks and print its generated `C-XXXX` ID (IDs are never reused). Appends a `check` event to `state/events.jsonl`.
- `--run CMD`: required nonblank command to run through the shell.
- `--cwd DIR`: subdirectory relative to `ORCH_PROJECT_ROOT` where the command runs (must stay inside the project, including through symlinks).
- `--timeout SEC`: timeout in seconds from `1` to `3600` (default `600`).
- Refuses member tasks that are already `done`, `failed`, or `cancelled`.
- Refuses if any member depends on another directly or transitively (the dependent could never start because the first could never be approved).
- Refused (exit `1`) when `ORCH_AGENT` is a worker lane.

#### `orch check run ID`
Run the joint check command on the shared project files.
- Every member task must be `review` or `done`; otherwise exits `5`, names the members that are not ready, and runs nothing.
- Refused (exit `1`) when `ORCH_AGENT` is a worker lane.
- Runs through the shell in its own process group from `ORCH_PROJECT_ROOT` plus `--cwd` with `stdin` connected to `/dev/null`, killing the whole process group on timeout or `Ctrl-C`.
- Does not hold `state/.lock` while the command runs. If the check is removed while running, saves nothing and exits `1`. Uses each member's pre-run `attempts` count when saving, so if a member is reworked during the run the check becomes `stale` and `run` does not report a pass.
- Writes the full output to `state/logs/C-XXXX.log`, stores the latest tail (up to 16 KB) and result in `state/checks/C-XXXX.json`, and appends a `check` event.
- Prints the output tail and `C-XXXX passed` (exit `0`), `C-XXXX failed (exit N)` (exit `1`), or `C-XXXX failed (timeout)` (exit `1`).

#### `orch check list [--json]`
List all joint checks with their member tasks and computed state (`pending`, `stale`, `passed`, or `failed`).

#### `orch check show ID [--json]`
Show full details for one joint check, including members, command, working directory, timeout, computed state, and last run result.

#### `orch check rm ID`
Remove a joint check and append a `check` event. Refused (exit `1`) when `ORCH_AGENT` is a worker lane.

### Messaging and heartbeats

#### `orch msg --to AGENT [--task ID] [--from AGENT] [TEXT...]`
Send a message to any registered agent, `architect` (`claude`), `user`, or `all`. Reads stdin if `TEXT` is omitted. Writes to `state/inbox/<agent>.jsonl` and `state/events.jsonl`. Passing `--to` for a disabled agent prints a warning to stderr.

#### `orch inbox AGENT [--peek]`
Print queued messages for `AGENT` and clear its inbox file. Pass `--peek` to read without clearing.

#### `orch heartbeat` (alias `orch hb`) `AGENT [--status S] [--task ID] [--note TEXT] [--pid PID] [--model M] [--provider P] [--effort E] [--announce]`
Update `state/agents/<agent>.json`. When `--announce` is set with `--note`, also appends a `status` event to `events.jsonl`.

#### `orch nudge AGENT TEXT...`
Deliver text to an interactive agent:
- If a live team lock in `state/team.json` has an `owner` other than `tmux` (such as `headless` or `app`), `orch nudge` skips `tmux`, writes a `nudge` event to `state/events.jsonl`, and prints `nudged`. An external frontend can watch `state/events.jsonl` for `type == "nudge"`.
- Otherwise, sends literal keystrokes followed by `Enter` to the `tmux` pane whose `@orch_id` matches `ORCH_SESSION` (default `nova-orch`) and `@orch_role` matches `AGENT`, writes the `nudge` event, and prints `nudged <agent>` (exits `1` if no matching pane is found).

### Team ownership

#### `orch team [--json]`
Show the active frontend lock from `state/team.json`.
- Prints `no team` when no record exists, or `<owner> <run> pid <pid> (live|stale)`.
- `--json`: prints `{"live": bool, "owner": ..., "run": ..., "pid": ..., "started": ...}` with `null` values when free.
- A record is `live` if `started` is less than 30 seconds ago, or if `pid` still exists (`os.kill(pid, 0)` succeeds or raises `PermissionError`); otherwise it is `stale`.

#### `orch team acquire --owner OWNER --run RUN --pid PID [--force]`
Acquire the team lock in `state/team.json` and append a `team` event. Refused (exit `1`) when `ORCH_AGENT` is a worker lane.
- `--owner`: `tmux`, `app`, or `headless` (required).
- `--run`: run ID matching `[A-Za-z0-9._-]{1,64}` (required).
- `--pid`: positive integer PID up to `2^31 - 1` (required).
- `--force`: take over the lock even if held by another live run.
- Succeeds when the lock is free, stale, or already held by the same `run` (updates `owner` and `pid`, keeping `started`). Exits `6` with `orch: team held by <owner> run <run>` on stderr if held by another live run without `--force`.

#### `orch team release --run RUN`
Remove `state/team.json` and append a `team` event if the stored `run` matches `RUN`. Exits `0` with no change if the record is missing or belongs to another run. Refused (exit `1`) when `ORCH_AGENT` is a worker lane.

### Agents and runtime settings

See [Configuration](configuration.md) for full details, precedence rules, and what applies immediately versus after `nova-agents restart`. Note that commands that mutate agent registration or `orch config` are refused when `ORCH_AGENT` is a worker lane.

#### `orch agent [--json]`
List all registered agents (built-in lanes followed by added agents in insertion order). With `--json`, prints an array of `{"id", "type", "role", "enabled", "builtin", "command", "bin"}` where `command` is the resolved command template and `bin` is its first token.

#### `orch agent show ID [--json]`
Show the resolved configuration for one registered agent.

#### `orch agent add ID --type TYPE [options]`
Register a new worker agent in `$ORCH_HOME/settings.json` (up to 8 total agents, including the 3 built-in lanes).
- `ID`: 1 to 16 characters matching `[a-z][a-z0-9_-]{0,15}`, and not reserved (`architect`, `claude`, `user`, `any`, `all`, `codex`, `gemini`, `sonnet`).
- `--type TYPE`: `claude | codex | gemini | ollama | lmstudio | custom`.
- `--model MODEL`: sets the initial model for all three task efforts (`low`, `medium`, `high`). Required for `ollama`, `lmstudio`, and `custom` commands containing `{model}`.
- `--effort E`: sets the initial run effort (`none | low | medium | high | xhigh | max`) across all three task efforts.
- `--command COMMAND`: required for `custom` (single line, 1-500 characters, no control characters). Runs directly with your user permissions and no sandbox.
- `--role ROLE`: short label shown on agent cards and prompts (default `builder`).
- `--disabled`: register the agent in the `off` state instead of enabled.

#### `orch agent set ID [--type TYPE] [--command COMMAND] [--role ROLE]`
Update an added agent's type, command, or role. Refused for built-in lanes (`codex`, `gemini`, `sonnet`).

#### `orch agent enable ID` / `orch agent disable ID`
Switch any registered agent (built-in or added) on or off in `$ORCH_HOME/settings.json`. Disabling stops future claims without interrupting a running task; enabling an agent that has no live worker pane requires `nova-agents restart` to open its pane.

#### `orch agent rm ID`
Remove an added agent and its `lanes.<ID>` overrides from `$ORCH_HOME/settings.json`. Refused for built-in lanes or while any `queued`, `blocked`, or `running` task is assigned to `ID`.

#### `orch agent test ID [--json]`
Verify that an agent is ready without running the agent itself (exits `1` if any check fails):
- `binary`: confirms the command's first word (`bin`) exists on `PATH`.
- `server` and `model.<effort>` (for `ollama` and `lmstudio`): sends an HTTP GET (2-second timeout) to `$OLLAMA_HOST/api/tags` (default `http://localhost:11434`) or `$LMSTUDIO_HOST/v1/models` (default `http://localhost:1234`) and checks that each configured effort model is present on the server.

#### `orch config [--json]`
Show all dashboard and worker settings with their effective values and sources (`settings` or `config`).

#### `orch config KEY [VALUE] [--json]`
Show one key, or save `VALUE` into `$ORCH_HOME/settings.json`:
- `dashboard.motion`: `on` | `off` (default from `ORCH_DASH_MOTION`, fallback `on`).
- `dashboard.agents`: `cards` | `table` (default `cards`).
- `worker.poll`: `1`-`60` seconds (default from `ORCH_POLL`, fallback `4`).
- `worker.timeout_min`: `0`-`1440` minutes, `0` disables timeout (default from `ORCH_TASK_TIMEOUT_MIN`, fallback `45`).

#### `orch config KEY --reset`
Remove the override for `KEY` from `$ORCH_HOME/settings.json` so it reverts to `config.sh` / environment defaults.

### Architect and lane model settings

See [Configuration](configuration.md) for full details and precedence rules.

#### `orch architect [--json]`
Show the effective architect settings: `{"provider", "model", "effort"}`.

#### `orch architect claude|codex|gemini [--model M] [--effort E]`
Save architect provider, model, and effort to `$ORCH_HOME/settings.json`. Takes effect on the next `nova-agents restart`. Changing provider clears any previous saved model and effort unless passed in the same command.

#### `orch architect --reset`
Remove saved architect overrides from `$ORCH_HOME/settings.json` and revert to `config.sh`.

#### `orch architect-chat save --provider claude|codex|gemini --id ID [--title T]`
Add or refresh chat metadata in `$ORCH_HOME/state/architect-chats.json`. Each entry has `{"id", "provider", "title", "started", "last"}`. The title is the first goal, reduced to one line of at most 80 characters, or empty. Times are epoch seconds. Saving an existing id updates `last` and keeps its original title and `started`. The list is newest first by `last`, with at most 50 entries. A missing or damaged file counts as empty.

Ids must match `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`. Paths, option-like ids, and malformed ids are refused. `gemini` is the provider name for `agy`.

New `claude` chats receive a generated `--session-id` and are saved by the launcher. For `codex` and `agy`, any `orch` invocation with exactly `ORCH_AGENT=architect` remembers `CODEX_THREAD_ID` or `ANTIGRAVITY_CONVERSATION_ID`, respectively. The latter name was verified in the installed `agy` binary. The launcher passes the first goal in `ORCH_ARCHITECT_TITLE` and the selected provider in `ORCH_ARCHITECT_PROVIDER`, and clears inherited provider session variables before starting the CLI. Worker identities do not trigger capture, even if they send an architect heartbeat. Until the first board call, a new `codex` or `agy` chat has no saved entry.

#### `orch architect-chat list [--json]`
List saved architect chats, newest first. `--json` prints the metadata array, or `[]` if no usable history exists. Chat contents stay in the provider's storage and are not read or copied by the engine.

#### `orch architect-chat forget ID`
Remove an id from this board's list only. It does not delete the provider's chat. Forgetting an unknown valid id has no effect. An active chat can be remembered again by its next board call.

#### `orch model [--json]`
Display the effective model, run effort, and source (`config` or `settings`) for every registered agent lane and task effort (`low`, `medium`, `high`).

#### `orch model LANE EFFORT [MODEL] [--effort E]`
Save a model and/or run effort for any registered `LANE` (built-in or added) at task tier `EFFORT` (`low`, `medium`, `high`) in `$ORCH_HOME/settings.json`. Applies to the next claimed task.

#### `orch model LANE EFFORT --reset`
Clear the `$ORCH_HOME/settings.json` override for that lane and effort tier so it falls back to `config.sh` (or unset for `ollama`, `lmstudio`, and `custom`).

## Headless team (`bin/team`)

`bin/team` is a foreground Python supervisor that runs enabled `bin/worker` processes directly without `tmux`.

#### `bin/team run [--owner app|headless] [--run ID] [--stdin-guard] [--skip-claude]`
- `--owner`: lock owner recorded in `state/team.json` (`app` or `headless`, default `headless`).
- `--run ID`: run identifier (default: generated UUID hex).
- `--stdin-guard`: stop cleanly when stdin reaches EOF.
- `--skip-claude`: never start a worker for an agent whose type is `claude` or whose command contains the program `claude`, including agents enabled or changed while the team is running (`any` tasks go to the other enabled workers).
- Acquires the team lock with its own PID (exits `6` if another live run holds it). If a stale previous run existed in `state/team.json`, terminates any leftover worker process groups from that run before spawning new ones.
- Starts `bin/worker <id> <run>` in its own session (`start_new_session=True`) for each enabled agent from `orch agent --json`.
- Polls every second: reloads agents when `settings.json` or `config.sh` changes, starts newly enabled workers, and restarts exited workers with exponential backoff (`1` s, `2` s, `4` s, ... up to `30` s; resets to `1` s after `60` s of running). Disabling an agent does not stop its worker from `bin/team` (the worker detects `settings.json` changes itself).
- Writes one flushed JSON line per event to stdout (`{"ts", "type", "run", ...}`) with types `started`, `worker_started` (`agent`, `pid`), `worker_output` (`agent`, `text`), `worker_exited` (`agent`, `code`), `stopping`, and `stopped`. Errors go to stderr.
- Exit behavior:
  - `SIGTERM`, `SIGINT`, `SIGHUP`, closed stdout pipe, or stdin EOF (with `--stdin-guard`): sends `SIGTERM` to its workers, waits up to `10` s so active tasks can requeue, sends `SIGKILL` to remaining worker process groups, releases the team lock, emits `stopped`, and exits `0`.
  - Lock lost (another run took `state/team.json` with `--force`): stops its workers without releasing `state/team.json`, emits `stopped`, and exits `7`.
  - Exits `1` after 10 consecutive read failures or an unexpected supervisor error.

## Dashboard keys

Overview and kanban board keys (press `?` inside the dashboard for the full list):

| Keys | Action |
|---|---|
| `1`-`5` | Switch overview groups (`QUEUED`, `RUNNING`, `REVIEW`, `ISSUES`, `HISTORY`) |
| `↑↓` / `j` `k` | Select a task |
| `←→` / `h` `l` / `Tab` | Switch group (or kanban column) |
| `0` | Follow the busiest group automatically |
| `Enter` / `Esc` | Open the task as a conversation, press `Enter` again for live log / go back |
| `PgUp` `PgDn` / `Home` `End` in detail | Scroll 10 lines / jump to the first or latest line |
| `/` in `HISTORY` | Filter by id, title, body, result, agent, or outcome (`Enter` keeps it, `Esc` clears it) |
| `b` / `c` | Toggle kanban board / toggle agent cards vs table |
| `f` / `m` | Toggle feed filter (all events vs messages) / toggle motion on or off |
| `n` / `e` | New task / edit selected task |
| `+` / `-` | Raise or lower selected task effort |
| `a` in review | Approve |
| `r` or `R` in review | Send back with a note |
| `r` outside review | Queue again (including blocked and failed tasks) |
| `C` | Continue a task in review, done, failed, blocked, or cancelled with a message |
| `x` / `D` / `u` | Cancel task / remove to trash / undo last remove |
| `M` / `S` / `s` | Models screen / settings screen / stats screen |
| `?` / `q` | Help screen / quit |

`HISTORY` (`5`) lists done, failed, and cancelled tasks, newest first under `Today`, `Yesterday`, and date headings. Each row shows the id, title, agent, outcome, agent time, and the number of runs when there is more than one. Failed tasks also stay in `ISSUES`.

`C` opens a form with a message, an agent, and an effort. Type the message in place: `Enter` starts a new line, `Ctrl-E` opens `$EDITOR`, and `Ctrl-S` sends. It runs `orch continue ID --from user --if-status STATUS --note TEXT`, adding `--to` and `--effort` only when you change them.

When a running task reports a step, the agent card, task row, kanban card, and detail show a bar with `step N/M` and its text. Step N means N-1 steps are finished, so the bar is never full while the task runs. Without a report no bar or percentage is shown.

Settings screen (`S`) keys:

| Keys | Action |
|---|---|
| `↑↓` / `j` `k` | Select an agent or option |
| `Space` | Enable or disable an agent, or toggle `motion` / `agents view` |
| `Enter` | Edit selected agent, models, `poll`, or `timeout`, or toggle `motion` / `agents view` |
| `A` | Open the add-agent form |
| `t` | Run `orch agent test` for the selected agent |
| `D` | Remove an added agent (with confirmation) |
| `r` / `Esc` | Reload settings / return to the previous view |
