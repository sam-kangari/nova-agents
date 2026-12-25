# Nova Agents

One terminal where a lead agent (Claude Code, Codex, or Gemini) plans and reviews while Codex, Gemini, Sonnet, and any custom or local agents build in parallel on a shared task board.

[![Watch Nova Agents at work in a terminal](docs/nova-agents-tmux.png)](docs/nova-agents-tmux.mp4)

*Click the picture to watch the 96-second video, with sound. It shows the real app, recorded with stand-in agents.*

## Why

Running multiple coding CLIs across separate tabs quickly turns into copy-pasting context and resolving file conflicts. Nova Agents puts a lead architect in one pane, headless worker lanes in parallel panes, a live terminal dashboard with animated agent cards and a settings screen, and a plain JSON task bus in `.orchestra/state/`. The architect splits work with explicit file ownership, workers execute and submit results for review, and you stay in control from one tmux window.

## Quick start

Run these three commands inside your project directory:

```bash
git clone https://github.com/sam-kangari/nova-agents.git .orchestra
bash .orchestra/install.sh
nova-agents "add tests and health check endpoint"
```

If `~/.local/bin` was not already on your `PATH`, reload your shell (`source ~/.zshrc`) before running `nova-agents`.

New to Nova Agents?

- [Catalog](docs/catalog.pdf): what it is, how it works, and its good sides, in a few pages.
- [Handbook](docs/handbook.md): set it up in 5 minutes, every keyboard shortcut, and how to do common things.
- [Mac app preview](desktop/README.md): the same team in a window, with its own shortcuts sheet (press `?`).

In review, press `a` to approve a task or `r` to send it back with a note. Press `s` to see how much time the agents spent, and run `orch reset --yes` to start from zero. The old board stays in `.orchestra/archive/`.

## Requirements and logins

Base tools: `tmux`, `python3` (3.9+, standard library only), and `bash` (3.2+ on macOS or Linux).

Each agent uses the CLI account you are already logged into:

| Agent | Install | Login | Used for |
|---|---|---|---|
| `claude` | `npm i -g @anthropic-ai/claude-code` | `claude` then `/login` (Claude Pro/Max) | Claude architect and `sonnet` worker lane |
| `codex` | `npm i -g @openai/codex` | `codex login` (ChatGPT Plus/Pro) | Codex architect and `codex` worker lane |
| `gemini` | Antigravity CLI (`agy`), `https://antigravity.google` | `agy login` (Google account) | Gemini architect and `gemini` worker lane |

You only need the CLIs for the architect and worker agents you enable. `install.sh` checks only the tools required by your chosen architect and enabled agents.

## Choosing the architect

The team lead always uses the `architect` board ID, backed by `claude` (default), `codex`, or `gemini`:

```bash
nova-agents --architect codex "build the API"   # save choice and open
nova-agents architect gemini                    # set without opening (or omit name to show)
nova-agents restart --architect claude          # switch architect and reopen panes
```

You can also configure architect provider, model, and effort with `orch architect` or press `M` in the dashboard.

## Agent cards and settings

By default the dashboard shows one bordered card per agent (`architect` first, then your worker agents):

- Each card displays the agent state, heartbeat age (`hb`), active task, elapsed time, activity wave, output age (`out`), model and effort, and a progress bar with review or queue count.
- Motion reflects real activity. The spinner, pulsing border, and progress-bar glint animate only while the agent is working and its heartbeat is fresh. The activity wave also needs output: if a running worker writes nothing to its log for 60 seconds, the wave goes flat and shows how long it has been `quiet`.
- Cards wrap to two rows on narrower terminals, hide lower rows on short screens, and automatically fall back to a compact table if the terminal cannot fit both cards and a usable task list. Press `c` to switch between cards and table, or `m` to toggle motion on and off (both choices save to `settings.json`).

Press `S` to open the **settings screen**, which has three sections: `AGENTS` (type, binary, models, and `on`/`off` state), `DASHBOARD` (`motion` and `agents view`), and `WORKERS` (`poll` interval and `timeout`). Inside `S`:

| Keys | Action |
|---|---|
| `↑↓` / `j` `k` | Select an agent or option |
| `Space` | Enable or disable an agent, or toggle a dashboard option |
| `Enter` | Edit an agent (or models for built-in lanes), edit `poll` or `timeout`, or toggle a dashboard option |
| `A` | Open the add-agent form (`id`, `type`, `model`, `command` for `custom`, `role`) |
| `t` | Run `orch agent test` in the background and show the checks |
| `D` | Remove an added agent (with confirmation) |
| `r` / `Esc` | Reload settings / return to the dashboard |

Toggling `motion`, `agents view`, `poll`, `timeout`, or an agent that already has a pane takes effect without restarting. Adding an agent or enabling one that has no live pane displays `needs nova-agents restart`.

## Adding custom and local agents

Beyond the built-in `codex`, `gemini`, and `sonnet` lanes, you can register up to 8 total agents using `orch agent add` (or pressing `A` on the `S` settings screen). Supported types are `ollama`, `lmstudio`, `claude`, `codex`, `gemini`, and `custom`.

Example using a local Ollama model (via `codex exec --oss --local-provider ollama`):

```bash
orch agent add local --type ollama --model qwen2.5-coder:14b --role builder
orch agent test local       # checks binary, Ollama server, and model tag
nova-agents restart         # opens a worker pane for the new agent
```

Limits to keep in mind:
- **Local models (`ollama`, `lmstudio`)**: your local model server must already be running (`OLLAMA_HOST` / `LMSTUDIO_HOST`, defaulting to `localhost:11434` / `localhost:1234`), and the model must support tool calling so the coding CLI can read/edit files and run commands.
- **Custom commands (`custom`)**: your `--command` runs directly with your own user permissions and **no sandbox** (unless the command itself invokes one).

## Dashboard keys

The default view shows team status, progress bar, grouped task tabs, agent cards (or table), and live details/feed (`b` switches to the classic kanban board):

| Keys | Action |
|---|---|
| `1`-`5`, arrows / `hjkl`, `Tab`, `0` | Switch status tabs (`QUEUED`, `RUNNING`, `REVIEW`, `ISSUES`, `HISTORY`), select, auto-follow |
| `Enter` / `Esc` | Open full task detail, press `Enter` again for live worker log, `Esc` to go back |
| `n` / `e` | Create a new task / edit selected task (body opens `$EDITOR`) |
| `+` / `-` | Raise or lower selected task effort (`low`, `medium`, `high`) |
| `a` / `r` in review | Approve / send back with a note (`R` also works) |
| `r` outside review | Queue the task again |
| `x` / `D` / `u` | Cancel running task (confirm) / remove to trash (confirm) / undo last remove |
| `b` / `c` | Toggle kanban board / toggle agent cards vs table |
| `M` / `S` / `s` | Open models screen / settings screen / stats screen |
| `m`, `f`, `?`, `q` | Toggle motion, filter feed, help, quit |

## Changing models and effort

Task effort (`low`, `medium`, `high`) selects the tier model and thinking level configured in `config.sh` or overridden in `settings.json`:

```bash
orch model                                       # show effective lane x effort matrix
orch model codex medium gpt-6.2-sol --effort high
orch add --to gemini --title "Draft UI" --model gemini-4-neon
```

Press `M` in the dashboard to edit the architect provider/model/effort or any lane x effort cell interactively. See [docs/configuration.md](docs/configuration.md) for `config.sh`, `settings.json`, and precedence rules.

## Editing and removing tasks

Any task that is not currently `running` can be edited, and removed tasks move to `state/trash/` so they can be restored:

```bash
orch edit T-0004 --title "New title" --effort high
orch cancel T-0004                # stops a running worker and marks cancelled
orch rm T-0004                    # move to trash (add --force if tasks depend on it)
orch restore T-0004               # restore from trash with prior status
```

## How it works

```
you --goal--> architect (claude / codex / gemini)
                 |
                 +--> orch add --> board (.orchestra/state) <--claim-- codex / gemini / sonnet workers
                 |                                                              |
                 +--- orch approve / reject <--- review <--- ## RESULT ---------+
```

1. The architect reads the goal, plans work, and creates tasks with `orch add` (setting `--files`, `--deps`, `--effort`, and `--accept`).
2. Each `bin/worker` loop claims ready tasks, builds a prompt from `prompts/<agent>.md` plus the task and inbox, and runs the worker CLI headless.
3. Worker output streams to the pane and `state/logs/T-XXXX.log`; the `## RESULT` section is submitted for review.
4. The architect inspects the result and runs `orch approve` or `orch reject`.

Task lifecycle: `queued -> running -> review -> done` (or `blocked`, `failed`, `cancelled`). See [docs/architecture.md](docs/architecture.md) and [docs/commands.md](docs/commands.md) for full details.

## Safety

- Built-in `codex` workers run headless with auto-approval in a workspace sandbox (`codex exec --sandbox workspace-write -c approval_policy=never`).
- Built-in `gemini` workers run headless with `agy --no-server --sandbox --mode auto`. The Gemini `--sandbox` covers shell commands; in `agy acp` tests its file tool wrote outside the project folder without asking, so do not rely on it to limit Gemini worker file edits to the project folder.
- `sonnet` (and added `claude`-type agents) run with `--permission-mode bypassPermissions` so headless Claude can edit files and run commands without prompting, streaming progress through `bin/claude-stream`.
- `custom` agents run their configured command directly with your user permissions and **no sandbox**.
- Usage counts against your own CLI subscriptions. Note that running Claude as architect alongside the `sonnet` lane shares your Claude plan's limits.
- Use Nova Agents on a git repository you can inspect and roll back (`git diff`, `git restore`), and do not assign tasks that deploy, push, delete production data, or handle secrets.

## Windows via WSL2

Use WSL2 (Ubuntu). Inside WSL, `tmux`, `bash`, `python3`, and the agent CLIs run the same as on macOS and Linux. Keep your project inside the WSL filesystem (`~/projects/...`), not under `/mnt/c`, to avoid slow git and file operations across the Windows boundary. Run `bash .orchestra/install.sh` inside WSL from Windows Terminal.

Native Windows without WSL is not supported because there is no `tmux` and `orch` relies on Unix file locking.

## Documentation

- [docs/handbook.md](docs/handbook.md): 5-minute guide and keyboard cheat sheet
- [docs/commands.md](docs/commands.md): `nova-agents` and `orch` CLI reference
- [docs/configuration.md](docs/configuration.md): `config.sh`, `settings.json`, and precedence
- [docs/architecture.md](docs/architecture.md): board files, task lifecycle, and worker loop

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for test instructions, Python/Bash style rules, and how to add a new worker lane.

## License

MIT. See [LICENSE](LICENSE).
