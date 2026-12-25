# Nova Agents

One terminal where a lead agent (Claude Code, Codex, or Gemini) plans and reviews while Codex, Gemini, and Sonnet workers build in parallel on a shared task board.

![Nova Agents dashboard](docs/dashboard.svg)

## Why

Running multiple coding CLIs across separate tabs quickly turns into copy-pasting context and resolving file conflicts. Nova Agents puts a lead architect in one pane, three headless worker lanes in parallel panes, a live terminal dashboard, and a plain JSON task bus in `.orchestra/state/`. The architect splits work with explicit file ownership, workers execute and submit results for review, and you stay in control from one tmux window.

## Quick start

Run these three commands inside your project directory:

```bash
git clone https://github.com/sam-kangari/nova-agents.git .orchestra
bash .orchestra/install.sh
nova-agents "add tests and health check endpoint"
```

If `~/.local/bin` was not already on your `PATH`, reload your shell (`source ~/.zshrc`) before running `nova-agents`.

## Requirements and logins

Base tools: `tmux`, `python3` (3.9+, standard library only), and `bash` (3.2+ on macOS or Linux).

Each agent uses the CLI account you are already logged into:

| Agent | Install | Login | Used for |
|---|---|---|---|
| `claude` | `npm i -g @anthropic-ai/claude-code` | `claude` then `/login` (Claude Pro/Max) | Claude architect and `sonnet` worker lane |
| `codex` | `npm i -g @openai/codex` | `codex login` (ChatGPT Plus/Pro) | Codex architect and `codex` worker lane |
| `gemini` | Antigravity CLI (`agy`), `https://antigravity.google` | `agy login` (Google account) | Gemini architect and `gemini` worker lane |

You only need the CLIs for the architect and worker lanes you enable.

## Choosing the architect

The team lead always uses the `architect` board ID, backed by `claude` (default), `codex`, or `gemini`:

```bash
nova-agents --architect codex "build the API"   # save choice and open
nova-agents architect gemini                    # set without opening (or omit name to show)
nova-agents restart --architect claude          # switch architect and reopen panes
```

You can also configure architect provider, model, and effort with `orch architect` or press `M` in the dashboard.

## Dashboard keys

The default view shows team status, progress bar, grouped task tabs, agent activity, and live details/feed (`b` switches to the classic kanban board):

| Keys | Action |
|---|---|
| `1`-`5`, arrows / `hjkl`, `Tab`, `0` | Switch status tabs (`QUEUED`, `RUNNING`, `REVIEW`, `ISSUES`, `HISTORY`), select, auto-follow |
| `Enter` / `Esc` | Open full task detail, press `Enter` again for live worker log, `Esc` to go back |
| `n` / `e` | Create a new task / edit selected task (body opens `$EDITOR`) |
| `+` / `-` | Raise or lower selected task effort (`low`, `medium`, `high`) |
| `a` / `R` / `r` | Approve / reject with a note / requeue |
| `x` / `D` / `u` | Cancel running task (confirm) / remove to trash (confirm) / undo last remove |
| `M` / `s` | Open models screen (architect + lane grid) / stats screen |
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

- Workers run headless with auto-approval inside their CLI sandbox (`codex exec --sandbox workspace-write -c approval_policy=never`, `agy --sandbox --mode auto`).
- The `sonnet` worker lane runs with `--permission-mode bypassPermissions` so headless Claude can edit files and run commands without prompting.
- Usage counts against your own CLI subscriptions. Note that running Claude as architect alongside the `sonnet` lane shares your Claude plan's limits.
- Use Nova Agents on a git repository you can inspect and roll back (`git diff`, `git restore`), and do not assign tasks that deploy, push, delete production data, or handle secrets.

## Windows via WSL2

Use WSL2 (Ubuntu). Inside WSL, `tmux`, `bash`, `python3`, and the agent CLIs run the same as on macOS and Linux. Keep your project inside the WSL filesystem (`~/projects/...`), not under `/mnt/c`, to avoid slow git and file operations across the Windows boundary. Run `bash .orchestra/install.sh` inside WSL from Windows Terminal.

Native Windows without WSL is not supported because there is no `tmux` and `orch` relies on Unix file locking.

## Documentation

- [docs/commands.md](docs/commands.md): `nova-agents` and `orch` CLI reference
- [docs/configuration.md](docs/configuration.md): `config.sh`, `settings.json`, and precedence
- [docs/architecture.md](docs/architecture.md): board files, task lifecycle, and worker loop

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for test instructions, Python/Bash style rules, and how to add a new worker lane.

## License

MIT. See [LICENSE](LICENSE).
