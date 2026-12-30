# Nova Agents

One terminal where a lead agent (Claude Code, Codex, or Gemini) plans and reviews while Codex, Gemini, Sonnet, and any custom or local agents build in parallel on a shared task board.

[![Watch Nova Agents at work in the terminal and desktop app](docs/nova-agents.png)](docs/nova-agents.mp4)

*Click the picture to watch the video, with sound. It shows the terminal dashboard and the desktop app, recorded with stand-in agents.*

## Why

Running multiple coding CLIs across separate tabs quickly turns into copy-pasting context and resolving file conflicts. Nova Agents puts a lead architect in one place, background worker agents in parallel, a shared task board in `.orchestra/state/`, and live logs. You can run it in a terminal (`nova-agents`) or in the desktop app (`Nova Agents`). The architect splits work with explicit file ownership, workers build and submit results for review, and you stay in control.

## Install

Pick either the terminal version or the desktop app. Both share the same `.orchestra` project engine.

### Option 1: Terminal

Run these three commands inside your git project directory:

```bash
git clone https://github.com/sam-kangari/nova-agents.git .orchestra
bash .orchestra/install.sh
nova-agents "add tests and health check endpoint"
```

If `~/.local/bin` was not already on your `PATH`, reload your shell (`source ~/.zshrc` or open a new terminal) before running `nova-agents`.

### Option 2: App

[![Watch the Nova Agents app and its Kanban board](docs/nova-agents-app.png)](docs/nova-agents-app.mp4)

*Click the picture to watch the app video, with sound: the Kanban board, adding tasks, and reviewing the work.*

| System | Download | First start |
|---|---|---|
| Mac (Apple Silicon) | [Nova-Agents-mac-arm64.dmg](https://github.com/sam-kangari/nova-agents/releases/latest/download/Nova-Agents-mac-arm64.dmg) | Drag to Applications, open, allow in System Settings |
| Mac (Intel) | [Nova-Agents-mac-x64.dmg](https://github.com/sam-kangari/nova-agents/releases/latest/download/Nova-Agents-mac-x64.dmg) | Drag to Applications, open, allow in System Settings |
| Windows (WSL2), beta | [nova-agents-linux-amd64.deb](https://github.com/sam-kangari/nova-agents/releases/latest/download/nova-agents-linux-amd64.deb) | Install in Ubuntu WSL2 with `apt`, run `nova-agents-app` |
| Windows on ARM (WSL2), beta | [nova-agents-linux-arm64.deb](https://github.com/sam-kangari/nova-agents/releases/latest/download/nova-agents-linux-arm64.deb) | Install in Ubuntu WSL2 with `apt`, run `nova-agents-app` |
| Linux (Ubuntu or Debian, x64) | [nova-agents-linux-amd64.deb](https://github.com/sam-kangari/nova-agents/releases/latest/download/nova-agents-linux-amd64.deb) | `sudo apt install ./nova-agents-linux-amd64.deb`, run `nova-agents-app` |
| Linux (Ubuntu or Debian, ARM64) | [nova-agents-linux-arm64.deb](https://github.com/sam-kangari/nova-agents/releases/latest/download/nova-agents-linux-arm64.deb) | `sudo apt install ./nova-agents-linux-arm64.deb`, run `nova-agents-app` |

#### Mac

1. Download [Nova-Agents-mac-arm64.dmg](https://github.com/sam-kangari/nova-agents/releases/latest/download/Nova-Agents-mac-arm64.dmg) for Apple Silicon or [Nova-Agents-mac-x64.dmg](https://github.com/sam-kangari/nova-agents/releases/latest/download/Nova-Agents-mac-x64.dmg) for Intel. Not sure which Mac you have? Open the **Apple menu > About This Mac**. "Chip" with Apple M1, M2, M3, or M4 means Apple Silicon; "Processor" with Intel means Intel.
2. Open the DMG and drag **Nova Agents** into **Applications**.
3. Open **Nova Agents**. It is not notarized by Apple, so macOS blocks the first open.
4. Open **System Settings > Privacy & Security**, scroll down, and click **Open Anyway**. You only need to do this once.

You can also verify your download against [SHA256SUMS.txt](https://github.com/sam-kangari/nova-agents/releases/latest/download/SHA256SUMS.txt) or [build the app from source](desktop/README.md).

#### Windows (WSL2), beta

The app runs inside WSL2 and opens as a normal Windows window. It works on Windows 11, or on Windows 10 with WSL installed from the Microsoft Store.

1. Open PowerShell or Windows Terminal and install Ubuntu in WSL2:
   ```powershell
   wsl --install -d Ubuntu
   ```
   Restart Windows if asked, then finish creating your Ubuntu user.
2. Open Ubuntu and download the `.deb` file (use `nova-agents-linux-arm64.deb` on Windows on ARM):
   ```bash
   curl -LO https://github.com/sam-kangari/nova-agents/releases/latest/download/nova-agents-linux-amd64.deb
   ```
3. Install it:
   ```bash
   sudo apt update
   sudo apt install ./nova-agents-linux-amd64.deb
   ```
4. Start the app by running `nova-agents-app` in Ubuntu, or open **Nova Agents** from the Windows Start menu.
5. Install and sign in to your coding agent CLIs (`claude`, `codex`, `agy`) inside Ubuntu WSL2 too. Keep your project folders in the WSL file system (for example `~/projects/my-app`), not under `/mnt/c`.

#### Linux (Ubuntu or Debian)

1. Download [nova-agents-linux-amd64.deb](https://github.com/sam-kangari/nova-agents/releases/latest/download/nova-agents-linux-amd64.deb) (or [nova-agents-linux-arm64.deb](https://github.com/sam-kangari/nova-agents/releases/latest/download/nova-agents-linux-arm64.deb) for ARM64).
2. Install it:
   ```bash
   sudo apt install ./nova-agents-linux-amd64.deb
   ```
3. Start the app by running `nova-agents-app` or opening **Nova Agents** from your app launcher.

#### Prepare your project and start (all systems)

The app shows setup steps for new folders and does not modify your project for you. Before opening a project in the app:

1. In a terminal (inside Ubuntu WSL2 on Windows), open your git project folder and install `.orchestra`:
   ```bash
   git clone https://github.com/sam-kangari/nova-agents.git .orchestra
   bash .orchestra/install.sh
   ```
2. Open that folder in the Nova Agents app.
3. Click **Start team** in the left sidebar.
4. Type a goal for the architect on the **Team** screen, or click **New task** (`N`) to add a task yourself.

## What the app does

- **Kanban board**: View tasks across `Queued`, `Running`, `Review`, `Needs help`, and `Done` (plus a toggle for cancelled tasks). Add tasks, open any card to edit it, drag queued tasks to reorder them, or drop a queued task onto an agent chip at the top to hand it over. Right-click a card (or press `Shift+F10`) for its menu, and in review click **Approve** (`A`) or **Send back** (`R`) with a note.
- **Live agents**: See whether each agent is `Working`, `Free`, or `Off`, along with its active task, elapsed time, and latest output line. Tasks waiting on you appear in **Needs you**.
- **Architect terminal**: Chat directly with the architect (`claude`, `codex`, or `gemini`) in an embedded terminal, send goals from the box below it, and review messages from agents with **Send** or **Dismiss**.
- **Results and changed files**: Open any task to read its `Brief`, watch the `Live log` (newest 256 KB), inspect `Changes` (a best-guess git diff capped at 1 MB), read the structured `Result`, and check `History`.
- **Models**: Switch the architect provider (`claude`, `codex`, `gemini`), turn worker agents on or off, set models for `low`, `medium`, and `high` effort, and add local Ollama or LM Studio models (up to 8 agents total).
- **Claude workers in the app**: Background Claude workers stay off in the desktop app. Claude works interactively as the architect in the app's terminal, while Codex, Gemini, and local models run tasks in the background. To run background Claude workers, use the terminal version (`nova-agents`).

New to Nova Agents?

- [Catalog](docs/catalog.pdf): what it is, how it works, and its good sides, in a few pages.
- [App guide](docs/app.md): full guide for installing, using, and troubleshooting the desktop app.
- [Handbook](docs/handbook.md): set up the terminal version in 5 minutes, keyboard shortcuts, and common tasks.
- [Desktop developer guide](desktop/README.md): build, test, and package the Electron app from source.

In the terminal dashboard, press `a` to approve a task or `r` to send it back with a note. Press `s` to see how much time the agents spent, and run `orch reset --yes` to start from zero. The old board stays in `.orchestra/archive/`.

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

The default view shows team status, progress bar, grouped task tabs, agent cards (or table), and live details/feed (`b` switches to the classic kanban board). `HISTORY` lists finished tasks by day, and running tasks show the step their agent reports:

| Keys | Action |
|---|---|
| `1`-`5`, arrows / `hjkl`, `Tab`, `0` | Switch status tabs (`QUEUED`, `RUNNING`, `REVIEW`, `ISSUES`, `HISTORY`), select, auto-follow |
| `Enter` / `Esc` | Open the task as a conversation, press `Enter` again for live worker log, `Esc` to go back |
| `/` in `HISTORY` / `C` | Filter finished tasks / continue a finished or stopped task with a message |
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

When parallel tasks meet at a boundary (for example, an API task `T-0001` and a client task `T-0002`), tie them to a shared integration command with `orch check add T-0001 T-0002 --run "npm run test:e2e"`. Once both tasks reach `review`, run `orch check run C-0001`; `orch approve` blocks on either task until the check passes on their latest runs.

Task lifecycle: `queued -> running -> review -> done` (or `blocked`, `failed`, `cancelled`). See [docs/architecture.md](docs/architecture.md) and [docs/commands.md](docs/commands.md) for full details.

## Safety

- Built-in `codex` workers run headless with auto-approval in a workspace sandbox (`codex exec --sandbox workspace-write -c approval_policy=never`).
- Built-in `gemini` workers run headless with `agy --no-server --sandbox --mode auto`. The Gemini `--sandbox` covers shell commands; in `agy acp` tests its file tool wrote outside the project folder without asking, so do not rely on it to limit Gemini worker file edits to the project folder.
- `sonnet` (and added `claude`-type agents) run with `--permission-mode bypassPermissions` so headless Claude can edit files and run commands without prompting, streaming progress through `bin/claude-stream`.
- `custom` agents run their configured command directly with your user permissions and **no sandbox**.
- Usage counts against your own CLI subscriptions. Note that running Claude as architect alongside the `sonnet` lane shares your Claude plan's limits.
- Use Nova Agents on a git repository you can inspect and roll back (`git diff`, `git restore`), and do not assign tasks that deploy, push, delete production data, or handle secrets.

## Windows via WSL2

Use WSL2 (Ubuntu). Both the `nova-agents-app` desktop app (beta, via WSLg) and the `nova-agents` terminal version run inside WSL2 the same way as on Linux. Keep your project inside the WSL filesystem (`~/projects/...`), not under `/mnt/c`, to avoid slow git and file operations across the Windows boundary. Run `bash .orchestra/install.sh` inside Ubuntu WSL2 from Windows Terminal.

Native Windows without WSL is not supported because there is no `tmux` and `orch` relies on Unix file locking.

## Documentation

- [docs/app.md](docs/app.md): desktop app guide and troubleshooting
- [docs/handbook.md](docs/handbook.md): 5-minute terminal guide and keyboard cheat sheet
- [docs/commands.md](docs/commands.md): `nova-agents` and `orch` CLI reference
- [docs/configuration.md](docs/configuration.md): `config.sh`, `settings.json`, and precedence
- [docs/architecture.md](docs/architecture.md): board files, task lifecycle, and worker loop
- [desktop/README.md](desktop/README.md): building and packaging the desktop app from source

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for test instructions, Python/Bash style rules, and how to add a new worker lane.

## License

MIT. See [LICENSE](LICENSE).

The OpenAI, Gemini and Claude names and logos belong to their owners. Nova Agents is independent and not affiliated with them.
