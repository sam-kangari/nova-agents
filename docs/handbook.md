# Nova Agents Handbook

A quick guide to running your agent team and using the dashboard.

Want to see it first? Watch the [video](nova-agents.mp4), with sound.

Prefer a desktop window instead of `tmux`? See the [App guide](app.md).

## 1. What it is

Nova Agents runs a team of coding agents inside one `tmux` window, which splits your terminal into panes. One lead agent, called the architect, plans your goal and checks the results. Worker agents claim tasks from a shared board and write code in parallel. You watch progress and steer the team from one live dashboard.

```
+---------------------+-------------------------------+
|                     | DASHBOARD                     |
| ARCHITECT           +---------+---------+-----------+
| (claude/codex/agy)  | CODEX   | GEMINI  | SONNET    |
+---------------------+---------+---------+-----------+
| SHELL                                               |
+-----------------------------------------------------+
```

- `ARCHITECT`: Chat with the lead agent and give it goals.
- `DASHBOARD`: Watch agent cards, view tasks and logs, and approve or cancel work.
- `CODEX` / `GEMINI` / `SONNET`: Worker panes that run tasks on their own and stream live output.
- `SHELL`: A normal shell in your project for `orch`, `git`, and tests.

## 2. Words to know

- **architect**: The lead agent (`claude`, `codex`, or `gemini`) that plans work and checks results.
- **worker**: A non-interactive agent pane that claims tasks and edits code on its own.
- **task**: One piece of work with an ID like `T-0001`, owned files, and a status.
- **board**: The shared task data saved as plain JSON files in `.orchestra/state/`.
- **lane**: A worker slot (like `codex`, `gemini`, `sonnet`, or a custom one) that takes tasks.
- **effort**: How hard a task works (`low`, `medium`, or `high`), which sets the model and thinking level.
- **review**: The step after a worker finishes, where the architect or you check the result.
- **joint check**: One verification command tied to two or more tasks that must pass before any of them can be approved.

## 3. Set up in 5 minutes

1. Install the base tools if you do not have them: `tmux`, `python3` (3.9 or newer), and `bash` (3.2 or newer). On macOS, run `brew install tmux`.
2. Install and log into the coding CLIs you want to use:
   - Claude (`claude` architect and `sonnet` worker): install `@anthropic-ai/claude-code`, run `claude`, then run `/login`.
   - Codex (`codex` architect and `codex` worker): install `@openai/codex`, then run `codex login`.
   - Gemini (`gemini` architect and `gemini` worker): install Antigravity CLI (`agy`), then run `agy login`.
3. Open a terminal in your git project folder and run:
   ```bash
   git clone https://github.com/sam-kangari/nova-agents.git .orchestra
   bash .orchestra/install.sh
   ```
4. If your shell says `nova-agents: command not found`, reload your shell config or open a new terminal.
5. Check that the setup works:
   ```bash
   orch status
   ```
   You should see a status table with `architect`, `codex`, `gemini`, and `sonnet`.

## 4. Your first task

1. In your project folder, start the team with a goal:
   ```bash
   nova-agents "add a health check endpoint and test"
   ```
2. A `tmux` window opens with the architect on the left, dashboard and workers on the right, and a shell at the bottom.
3. In the `ARCHITECT` pane, the lead agent reads your goal and creates tasks with `orch add`.
4. In the `DASHBOARD` pane, new tasks appear under `QUEUED` and move to `RUNNING` when workers claim them.
5. Watch the worker card spin and the worker pane stream output as it edits files and runs tests.
6. When a worker finishes, the task moves to `REVIEW` and the architect checks the result.
7. Often the architect approves or rejects it for you. You can also check it yourself.
8. To check a task yourself, focus the `DASHBOARD` pane, press `3` for `REVIEW`, and press `Enter` to read the result.
9. Press `a` to approve it (it moves to `HISTORY`), or press `r` to send it back with a note. `R` also works.
10. Run `git diff` in the `SHELL` pane to inspect changes. When done, exit the architect pane or run `nova-agents kill` to close the team.

## 5. Keyboard shortcuts

Keys are case sensitive. For example, `s` and `S`, `m` and `M`, and `d` and `D` do different things.

### Moving between panes (tmux)

The `tmux` prefix key is `Ctrl-b` by default (you can change it in your `tmux` config). Press the prefix keys, release them, then press the next key.

| Keys | Action |
|---|---|
| `prefix` then `↑ ↓ ← →` | Move focus to another pane |
| `prefix` then `z` | Zoom the active pane full screen, or unzoom it |
| `prefix` then `d` | Detach and leave the team running in the background |
| `prefix` then `[` | Enter scroll mode (`↑`/`↓` or `PgUp`/`PgDn` scrolls older output) |
| `q` (in scroll mode) | Leave scroll mode and return to live output |
| Mouse click / scroll | Focus a pane or scroll it (enabled in a dedicated session) |

### Dashboard main screen

| Keys | Action |
|---|---|
| `1`-`5` | Switch overview tabs (`QUEUED`, `RUNNING`, `REVIEW`, `ISSUES`, `HISTORY`) |
| `↑` `↓` or `k` `j` | Select previous or next task |
| `←` `→` or `h` `l` | Switch tab (or column in kanban board view) |
| `Tab` / `Shift-Tab` | Next / previous tab or column |
| `0` | Turn auto-follow back on (follows the busiest tab) |
| `Enter` | Open the task as a conversation (press `Enter` again for live worker log) |
| `Esc` | Go back from detail or another screen, or clear the `HISTORY` filter |
| `/` | In `HISTORY`: filter by id, title, body, result, agent, or outcome |
| `b` | Switch between overview and kanban board |
| `c` | Switch agents between cards and compact table |
| `f` | Switch event feed between all events and messages only |
| `m` | Turn screen motion (spinners, waves, flashes) on or off |
| `n` | Open the new task form |
| `e` | Edit the selected task (not while `running`) |
| `+` or `=` / `-` | Raise / lower task effort (`low`, `medium`, `high`) |
| `a` | Approve the selected task (must be in `REVIEW`) |
| `r` or `R` in `REVIEW` | Send the task back with a note |
| `r` outside `REVIEW` | Queue again (asks for confirmation if running) |
| `C` | Continue a task in review, done, failed, blocked, or cancelled with a message |
| `x` | Cancel an open task (asks confirmation) |
| `D` | Remove a task to trash (not while `running`; asks confirmation) |
| `u` | Undo the last task remove from this session |
| `M` | Open (or close) the models screen |
| `S` | Open (or close) the settings screen |
| `s` | Open (or close) the stats screen (`r` refreshes stats inside it) |
| `?` | Open (or close) the help screen (`↑`/`↓` or `k`/`j` scrolls) |
| `q` / `Q` / `Ctrl-C` | Quit the dashboard (workers and architect stay running) |

### Task detail and live log (`Enter`)

| Keys | Action |
|---|---|
| `Enter` | Switch between task detail and live worker log |
| `Esc` | Return to overview or kanban board |
| `↑` `↓` or `k` `j` | Scroll one line |
| `PgUp` / `PgDn` | Scroll 10 lines |
| `Home` / `End` | Jump to the first or latest line |
| `0` | Leave detail view and turn auto-follow back on |
| `e` `+` `=` `-` `a` `R` `r` `C` `x` `D` | Same as the main screen. In review, `a` approves and `r` or `R` sends back with a note. Elsewhere `r` queues again. `C` continues with a message. |
| `q` / `Q` / `Ctrl-C` | Quit the dashboard |

The detail view reads oldest first: the brief, each run with its agent, model or effort, time and result, the notes you or the architect sent (sent back, follow up, approved), and then where the task stands now. The small panel beside the lists stays short.

### History (`5`)

`HISTORY` lists done, failed, and cancelled tasks, newest first, under `Today`, `Yesterday`, and date headings. Failed tasks also stay in `ISSUES`.

| Keys | Action |
|---|---|
| `/` | Start typing a filter; the list narrows as you type |
| `Enter` | Keep the filter and go back to the list |
| `Esc` | Clear the filter |
| `↑` `↓` | Select a task, also while typing |

### Models screen (`M`)

| Keys | Action |
|---|---|
| `↑` `↓` or `k` `j` | Move between `ARCHITECT` and worker lanes |
| `←` `→` or `h` `l` or `Tab` | Move between `low`, `medium`, and `high` effort columns |
| `Enter` or `e` | Edit the architect or selected lane effort cell |
| `d` or `Delete` | Reset the architect or selected cell to config default (confirm) |
| `r` | Reload models |
| `Esc` or `M` | Return to the dashboard |
| `q` / `Q` / `Ctrl-C` | Quit the dashboard |

### Settings screen (`S`)

| Keys | Action |
|---|---|
| `↑` `↓` or `k` `j` | Move between agents and options (`motion`, `view`, `poll`, `timeout`) |
| `Space` | Turn selected agent on/off, or toggle `motion` or `agents view` |
| `Enter` | Edit selected agent or models, edit `poll` or `timeout`, or toggle option |
| `A` | Open the add-agent form |
| `t` | Test the selected agent (`↑`/`↓` scroll report; `Esc`/`Enter`/`q` close) |
| `D` or `Delete` | Remove an added agent (confirm; built-in lanes stay) |
| `r` | Reload settings |
| `Esc` or `S` | Return to the dashboard |
| `q` / `Q` / `Ctrl-C` | Quit the dashboard |

### Forms and confirm dialogs

| Keys | Action |
|---|---|
| `Tab` or `↓` | Move to the next field (or `[ Save ]`) |
| `Shift-Tab` or `↑` | Move to the previous field |
| `Enter` | Next field, open `$EDITOR` on `body`, or save on `[ Save ]` (submits quick forms) |
| `←` `→` or `Space` | Cycle options on a choice field |
| `←` `→` / `Home` `Ctrl-A` / `End` `Ctrl-E` | Move cursor inside a text field |
| `Backspace` / `Delete` / `Ctrl-U` | Delete character, or clear the text field (`Ctrl-U`) |
| `Ctrl-S` | Save and submit the form from any field |
| `Esc` or `Ctrl-C` | Cancel and close the form |
| `y` / `Y` (confirm dialog) | Confirm yes |
| `n` / `N` / `q` / `Esc` / `Ctrl-C` (confirm) | Cancel (no) |

## 6. How do I...

- **Give the team a goal**: Run `nova-agents "your goal"` in your project folder, or type directly in the `ARCHITECT` pane. If the team is already running, `nova-agents "your goal"` nudges the architect.
- **Add a task myself**: Press `n` in the dashboard, fill in the fields, and press `Ctrl-S`. Or run `orch add --to codex --title "Add tests"` in the shell pane.
- **Watch a worker live**: Move to the worker pane with `prefix` + arrow keys. You can also press `Enter` twice on a running task in the dashboard, or run `orch tail T-0001`.
- **Approve**: Select a task in `REVIEW` (`3`) and press `a` in the dashboard. Or run `orch approve T-0001` in the shell pane.
- **Verify two tasks together (joint check)**: Suppose `T-0001` updates an API endpoint and `T-0002` updates the client that calls it. Both tasks build in parallel and pass their own unit tests, so you tie them together with one integration command:
  ```bash
  orch check add T-0001 T-0002 --run "npm run test:e2e"
  ```
  Once both tasks reach `REVIEW` (or `done`), run the check before approving either task:
  ```bash
  orch check run C-0001
  ```
  `orch approve` refuses to approve either task until `C-0001` passes. If one task is sent back and re-runs, `C-0001` becomes `stale` and must pass again before approval.
- **Send back with a note**: Select a task in `REVIEW`, press `r` or `R`, type your note, and press `Enter`. Or run `orch reject T-0001 --note "Fix edge case"`.
- **Continue an earlier task**: Select it in the dashboard and press `C`. Type your message (`Enter` starts a new line, `Ctrl-E` opens `$EDITOR`), change the agent or effort if you want, and press `Ctrl-S`. Or run `orch continue T-0001 --note "Add the missing edge case"`. This works from review, done, failed, blocked, or cancelled and queues the same ticket again. Add `--to gemini`, `--effort high`, or `--model MODEL` if needed. The worker sees the earlier results, messages, and your newest instruction before the original brief. It reads the work already on disk and continues from there. It starts a fresh CLI session with this written history; it does not resume the old session. Each run keeps its own result, so the next result does not erase the earlier handoff.
- **Read task progress**: Look at the bar and `step 2/5` on the agent card, task row, or task detail in the dashboard. Step 2 of 5 means one step is finished. Or run `orch show T-0001` or `orch status`. Workers report the step they are starting, using 3 to 8 honest steps. Without a report, no percentage is guessed. Some CLIs show their reports only when they finish.
- **Stop a running task**: Select the task in the dashboard, press `x`, then press `y`. Or run `orch cancel T-0001`.
- **Undo a remove**: Press `u` in the dashboard to restore the last task removed in this session. Or run `orch restore T-0001` (use `orch trash` to list removed tasks).
- **Change a model**: Press `M` in the dashboard, pick a lane and effort cell, press `Enter`, set the model, and press `Ctrl-S`. Or run `orch model codex high gpt-6-astra`.
- **Make a task smarter or cheaper**: Select a non-running task in the dashboard and press `+` (smarter) or `-` (cheaper). Or run `orch edit T-0001 --effort high` (or `low`).
- **Change the architect**: Run `nova-agents restart --architect codex` (`claude`, `codex`, or `gemini`). You can also edit the `ARCHITECT` row in `M`, then run `nova-agents restart`.
- **Find past architect chats**: Run `orch architect-chat list`. Chats from both the app and terminal are remembered, newest first, with up to 50 entries. The first goal becomes the title. New Codex and Gemini chats appear after the architect first calls `orch`. The board saves only metadata; the conversation stays with the provider.
- **Reopen an architect chat in a terminal**: Run `ORCH_ARCHITECT_RESUME=ID "$ORCH_HOME/bin/architect" RUN "Next goal"`. Choose an id from `orch architect-chat list`; use the current team's run id from `orch team --json` if it is still running, or a new run name if it is closed. Omit the goal to reopen without sending a message. This resumes the provider's actual chat with its saved provider, even if you changed the architect setting. It sends no new startup instructions. An unknown or invalid id is refused. See [Commands](commands.md) for launcher details.
- **Forget an architect chat**: Run `orch architect-chat forget ID`. This removes it from the board's list and leaves the provider's chat untouched.
- **Turn a worker off**: Press `S` in the dashboard, select the worker, and press `Space`. Or run `orch agent disable sonnet` (any running task finishes first).
- **Add a local Ollama model**: Start Ollama with a tool-calling model pulled, then press `S` and `A` (or run `orch agent add local --type ollama --model qwen2.5-coder:14b`). Run `orch agent test local` (or `t` in `S`), then run `nova-agents restart`.
- **Message an agent**: Run `orch msg --to codex "check the API schema"` (`--to all` messages everyone; workers read messages on their next task). Use `orch nudge architect "your note"` to type into an open interactive pane now.
- **Detach and come back**: Press `prefix` then `d` to detach while the team keeps running. Run `nova-agents` in your project folder to attach again.
- **Close the team**: Exit the architect pane when no tasks are running, or run `nova-agents kill` in any terminal. Note that pressing `q` only closes the dashboard pane.
- **Reopen the dashboard after `q`**: In the `DASHBOARD` pane, press `↑` then `Enter` to run it again. Or run `python3 .orchestra/dashboard.py` in your project folder.
- **Restart it**: Run `nova-agents restart` in your project folder. Your board tasks and history are kept.
- **Use it in a second project**: Clone Nova Agents into `.orchestra` in the second project and set a unique `ORCH_SESSION` name in its `config.sh`. Start that second project with `bash .orchestra/start.sh`.
- **See how much time was spent**. Press `Enter` on a task or run `orch show T-0001` to see time across its runs. Press `s` or run `orch stats` to see total agent time for the board. Agent time adds up the time agents worked, including retries and work in progress. Two agents working for 10 minutes at the same time count as 20 minutes.
- **Start the time from zero**. Wait for all running tasks to finish, then run `orch reset --yes` in the terminal. This moves the whole board and its run history to `.orchestra/archive/` and opens an empty board with zero agent time. Nothing is deleted.

## 7. Task states

| State | Meaning | What you do next |
|---|---|---|
| `queued` | Waiting for a free worker or for `deps` to finish | Wait, edit (`e`), change effort (`+`/`-`), or cancel (`x`) |
| `running` | A worker is running this task right now | Watch its pane or live log (`Enter` twice), or cancel (`x`) |
| `review` | Worker finished and submitted a result | Inspect (`Enter`), then approve (`a`) or send back with a note (`r` or `R`) |
| `blocked` | Worker could not continue and recorded a reason | Read reason (`Enter`), fix the blocker, then requeue (`r`) |
| `failed` | Worker exited with an error or timed out | Read live log (`Enter` twice), fix or raise effort (`+`), then requeue (`r`) |
| `done` | Approved or marked done | Nothing needed; remove to trash (`D`) if you want to tidy up |
| `cancelled` | Stopped before finishing | Nothing needed; requeue (`r`) to run again or remove (`D`) |

## 8. When something goes wrong

| Problem | Fix |
|---|---|
| `command not found` | Reload your shell config or open a new terminal, or run `bash .orchestra/install.sh`. If a CLI (`claude`, `codex`, `agy`) is missing, install it, log in, and press `Enter` in the waiting pane. |
| Worker `offline` or `stale` | Run `nova-agents restart` to reopen worker panes. Check the worker pane if it asks you to install or log into a CLI. |
| Task `blocked` | Select the task and press `Enter` to read the `BLOCKED:` note. Fix the problem, then press `r` to requeue it. |
| Task `failed` or timed out | Select the task and press `Enter` twice to read the log. Fix the issue, raise effort (`+`) if needed, and press `r` (or `R` with a note). |
| Card says `quiet` | The worker wrote no output for 60 seconds. Wait briefly for slow commands, check its pane, or press `x` to cancel if stuck. |
| `needs nova-agents restart` | You added an agent, turned on one without a pane, or changed the architect. Run `nova-agents restart`. |
| `team held by ...` | Another front end (like a headless `bin/team` run) is already running the team. Stop it from that front end before starting or stopping `nova-agents`. |
| Keys do nothing | Another pane has focus (only the cyan-border pane gets keys). Click `DASHBOARD` or use `prefix` + arrow keys; press `Esc` if a modal is open, or `q` if in scroll mode. |

## 9. Safety

- Only run Nova Agents inside a git repository so you can review `git diff` and revert changes.
- Workers do not ask before they edit files or run commands.
- `codex` works inside a sandbox for your project folder.
- The `gemini` sandbox only covers shell commands. Do not rely on it to keep file edits inside your project.
- `sonnet` has no sandbox. It runs with `--permission-mode bypassPermissions`.
- Custom agents (`--type custom`) run directly with your user permissions and no sandbox.
- Never assign tasks that deploy, push code, delete real data, or handle secrets.
- Usage counts against your own CLI plans (using Claude as architect and `sonnet` as a worker shares your Claude plan limits).

## 10. Top 10 cheat sheet

1. `nova-agents "your goal"` - Open the team and give the architect a goal.
2. `prefix` then `↑ ↓ ← →` - Move focus between panes (`prefix` is `Ctrl-b` by default).
3. `prefix` then `z` - Zoom the active pane full screen, or unzoom it.
4. `prefix` then `d` - Detach while the team keeps running (`nova-agents` brings you back).
5. `1`-`5` (dashboard) - Switch tabs (`QUEUED`, `RUNNING`, `REVIEW`, `ISSUES`, `HISTORY`).
6. `Enter` (dashboard) - Open task detail; press `Enter` again for the live log (`Esc` goes back).
7. `a` / `r` (dashboard) - In `REVIEW`, approve or send back with a note (`R` also works). On blocked or failed tasks, `r` queues again.
8. `x` (dashboard) - Cancel an open or running task (confirm with `y`).
9. `M` / `S` (dashboard) - Open Models (`M`) or Settings (`S`) to change models or turn workers on/off.
10. `nova-agents kill` - Stop all workers and close the team cleanly.
