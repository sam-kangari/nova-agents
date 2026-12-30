# Nova Agents Desktop App Guide

Use Nova Agents in a desktop window on Mac, Windows (WSL2), or Linux. It connects to the same `.orchestra` engine and task board as the terminal version.

Want to see it first? Watch the [app video](nova-agents-app.mp4), with sound. For the terminal (`tmux`) version, see the [Handbook](handbook.md).

## 1. Install

| System | Download | How to start |
|---|---|---|
| Mac (Apple Silicon) | [Nova-Agents-mac-arm64.dmg](https://github.com/sam-kangari/nova-agents/releases/latest/download/Nova-Agents-mac-arm64.dmg) | Drag to Applications, open, allow in System Settings |
| Mac (Intel) | [Nova-Agents-mac-x64.dmg](https://github.com/sam-kangari/nova-agents/releases/latest/download/Nova-Agents-mac-x64.dmg) | Drag to Applications, open, allow in System Settings |
| Windows (WSL2), beta | [nova-agents-linux-amd64.deb](https://github.com/sam-kangari/nova-agents/releases/latest/download/nova-agents-linux-amd64.deb) | Install in Ubuntu WSL2 with `apt`, run `nova-agents-app` |
| Windows on ARM (WSL2), beta | [nova-agents-linux-arm64.deb](https://github.com/sam-kangari/nova-agents/releases/latest/download/nova-agents-linux-arm64.deb) | Install in Ubuntu WSL2 with `apt`, run `nova-agents-app` |
| Linux (Ubuntu or Debian, x64) | [nova-agents-linux-amd64.deb](https://github.com/sam-kangari/nova-agents/releases/latest/download/nova-agents-linux-amd64.deb) | `sudo apt install ./nova-agents-linux-amd64.deb`, run `nova-agents-app` |
| Linux (Ubuntu or Debian, ARM64) | [nova-agents-linux-arm64.deb](https://github.com/sam-kangari/nova-agents/releases/latest/download/nova-agents-linux-arm64.deb) | `sudo apt install ./nova-agents-linux-arm64.deb`, run `nova-agents-app` |

Checksum file for all downloads: [SHA256SUMS.txt](https://github.com/sam-kangari/nova-agents/releases/latest/download/SHA256SUMS.txt).

### Mac

1. Check which Mac you have: open **Apple menu > About This Mac**.
   - **Chip: Apple M1/M2/M3/M4...** means Apple Silicon (`Nova-Agents-mac-arm64.dmg`).
   - **Processor: Intel...** means Intel (`Nova-Agents-mac-x64.dmg`).
2. Download the matching `.dmg` and open it.
3. Drag **Nova Agents** to your **Applications** folder.
4. Open **Nova Agents**. The app is ad-hoc signed and not notarized by Apple, so macOS blocks the first open.
5. Open **System Settings > Privacy & Security**, scroll down, and click **Open Anyway**. Confirm if asked.

To verify your download before opening, compare `shasum -a 256 Nova-Agents-mac-*.dmg` against [SHA256SUMS.txt](https://github.com/sam-kangari/nova-agents/releases/latest/download/SHA256SUMS.txt). You can also [build the app from source](../desktop/README.md).

### Windows (WSL2), beta

On Windows, the Linux app runs inside WSL2 and opens as a normal Windows window through WSLg. This works on Windows 11, or on Windows 10 with WSL installed from the Microsoft Store.

1. Open PowerShell or Windows Terminal and install Ubuntu in WSL2:
   ```powershell
   wsl --install -d Ubuntu
   ```
   Restart Windows if prompted, then open Ubuntu and pick a username and password.
2. In Ubuntu, download the `.deb` package (use `nova-agents-linux-arm64.deb` on Windows on ARM):
   ```bash
   curl -LO https://github.com/sam-kangari/nova-agents/releases/latest/download/nova-agents-linux-amd64.deb
   ```
3. Install it:
   ```bash
   sudo apt update
   sudo apt install ./nova-agents-linux-amd64.deb
   ```
4. Start the app by running `nova-agents-app` in Ubuntu, or open **Nova Agents** from the Windows Start menu.
5. Install and sign in to your agent CLIs (`claude`, `codex`, `agy`) inside Ubuntu WSL2 too. Keep your project folders in the WSL file system (such as `~/projects/...`), not under `/mnt/c`.

### Linux (Ubuntu or Debian)

1. Download [nova-agents-linux-amd64.deb](https://github.com/sam-kangari/nova-agents/releases/latest/download/nova-agents-linux-amd64.deb) (or [nova-agents-linux-arm64.deb](https://github.com/sam-kangari/nova-agents/releases/latest/download/nova-agents-linux-arm64.deb) on ARM64).
2. Install it:
   ```bash
   sudo apt update
   sudo apt install ./nova-agents-linux-amd64.deb
   ```
3. Start the app with `nova-agents-app`, or open **Nova Agents** from your desktop app launcher.

## 2. Prepare a project folder

The desktop app reads your project's `.orchestra` folder, and it never clones or runs `install.sh` by itself. Before opening a new project:

1. Open a terminal (inside Ubuntu WSL2 on Windows) and `cd` into your git repository.
2. Run:
   ```bash
   git clone https://github.com/sam-kangari/nova-agents.git .orchestra
   bash .orchestra/install.sh
   ```
3. Also make sure at least the CLIs you plan to use are installed and signed in:
   - `claude`: install `@anthropic-ai/claude-code`, run `claude`, then `/login`
   - `codex`: install `@openai/codex`, run `codex login`
   - `agy`: install Antigravity CLI, run `agy login`
   - `ollama` or LM Studio (optional, for local models)
   - `python3` and `git` (required by the engine and diff viewer)

## 3. Welcome screen

When you open the app with no project selected, you see:

- **Your project**: click **Choose project folder** to open a repository, or pick one from **Recent** (up to 20 recent projects). If the folder does not have `.orchestra` yet or has an older engine, the app shows the exact `git` and `install.sh` commands to copy and run, plus a **Check again** button.
- **Tools**: checks whether `claude`, `codex`, `agy`, `ollama`, `python3`, and `git` are installed, using your login shell `PATH` and common install folders (`~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, `~/.npm-global/bin`, `~/.volta/bin`, `~/.nvm/versions/node/*/bin`). Sign-in commands are shown below each found CLI.

## 4. Using the app

The left rail lets you switch projects, move between **Team** (`1`), **Board** (`2`), **History** (`3`), **Agents** (`4`), and **Insights** (`5`), create a **New task** (`N`), view **Shortcuts** (`?`), **Start team** / **Stop team**, and switch theme (**Auto**, **Light**, **Dark**).

### Team (`1`)

- **Architect terminal**: an embedded terminal running the architect (`claude`, `codex`, or `gemini`). Click **Start architect** or type a goal in the box below to start it and send your first goal. Press `Ctrl+Tab` to move focus out of the terminal.
- **Continuing architect chats**: starting an architect chat saves its session ID and first goal title in `.orchestra/state/architect-chats.json` (up to 50 newest chats). After you stop the architect or quit and reopen the app, **Continue last chat** reopens that saved session in the same CLI (`claude`, `codex`, or `agy`), and **New chat** starts a fresh one. Unlike continuing a task, this is a real CLI session resume; the chat transcript stays in the CLI's own storage. If a saved chat was deleted from the CLI's storage or removed from the list, the app shows a message saying it could not be reopened and does not start a new chat by itself.
- **Continue on phone** (Claude only): while a Claude architect runs, **Continue on phone**, then **Show the code**, types `/remote-control` into it and presses Return. If Claude is asking you something, such as a permission question, answer that first. Claude shows a link and a QR code in the architect panel: scan it, or open the Claude app and tap **Code**. The first time, Claude asks you to turn Remote Control on. This computer must stay awake with the architect running. Messages pass through Anthropic, and the work stays on this computer. It needs a Claude subscription login, not an API key. Press the button again to reopen Claude's panel, where you can disconnect.
- **Messages for the architect**: when a worker sends a message to the architect, it waits in a box above the goal field until you click **Send** or **Dismiss**.
- **Needs you**: lists tasks in `review`, `blocked`, or `failed` so you can jump straight to them.
- **Agents**: live cards showing each worker (`Working`, `Free`, or `Off`), its active task, progress bar, elapsed time, model, and latest output line.
- **Stage bar and board progress**: top counts for `Queued`, `Running`, `Review`, `Needs help`, and `Done` (click any stage to jump to that column on the Board), plus a board progress bar whenever tasks are open.

### Board (`2`)

- **Columns**: `Queued`, `Running`, `Review`, `Needs help` (`blocked` and `failed`), and `Done` (with a button to show or hide `cancelled` tasks).
- **Progress bars**: while tasks are open, a progress bar at the top of **Team** and **Board** shows how many tasks in the current batch are done, waiting for review, or running. Each running task also shows its own progress bar on its board card, agent card, and task panel. When the agent prints a progress line (such as `PROGRESS 2/5: writing the checks`), the bar fills by reported step; when no step has been reported, the app shows an indeterminate bar and elapsed time without inventing a percentage.
- **Search and filter**: press `/` to search tasks, or click an agent chip at the top to filter by one agent.
- **Reorder and assign**: drag a queued task up or down inside **Queued** (or press `Alt+Up` / `Alt+Down`) to change its order and priority. Drag a queued task onto an agent chip at the top to assign it to that agent.
- **Card actions**: right-click a card, click its `...` button, or press `Shift+F10` to open the card menu (open, approve, send back, move up/down/top, give to an agent, change effort, edit, queue again, stop/cancel, or remove). On a focused card in review, press `A` to approve or `R` to send back; on a blocked or failed card, press `R` to queue again.

### History (`3`)

- **Tasks**: lists every finished (`done`), `failed`, and `cancelled` task, newest first, grouped by day (`Today`, `Yesterday`, and date). Press `/` to search across task IDs, titles, briefs, and results, or filter by agent and outcome (`All`, `Done`, `Failed`, `Cancelled`). Click any row to open its **Conversation** tab, or click **Continue** to open the task with the follow-up box focused.
- **Architect chats**: switch to **Architect chats** to view saved architect sessions, newest first, with provider and last-used time. Click **Continue** to reopen a chat in the **Team** terminal using the CLI that created it, or **Remove from list** to take it off Nova Agents' list without deleting it from the CLI's own history. Projects on an older `.orchestra` engine hide this toggle.

### Task panel

Click any card (or press `Enter` / `Space`) to open its panel with five tabs:

- **Brief**: shows the task description, any previous send-back or follow-up notes, acceptance check (`Done when`), allowed files, folder, priority, and who added it. Click **Edit** to change a non-running task.
- **Live log**: shows the newest 256 KB of `state/logs/<id>.log` and refreshes automatically while the task runs.
- **Changes**: shows a best-guess git diff for the task's listed files (including untracked files, capped at 1 MB). Because agents share one working folder, lines from another task may appear here too.
- **Result**: parses the agent's `## RESULT` section into status, summary, files changed, checks reported by the agent, and notes.
- **Conversation**: shows the brief, each run and its result, follow-up and send-back messages, and small events in order. For any task in `review`, `done`, `failed`, `blocked`, or `cancelled`, a **Continue this task** box at the bottom lets you write what should happen next (optionally picking a different agent or effort) and put the same ticket back in the queue (`Cmd+Return` or `Ctrl+Return` sends). Continuing a task gives the agent the written conversation and the files already on disk, not its old CLI session. On an older `.orchestra` engine without `orch continue`, the app falls back to sending the task back with your note.

At the bottom of the panel, you can **Approve** (`A`), **Send back** (`R`, requires a note; `Cmd+Return` or `Ctrl+Return` sends), **Continue** (jumps to the Conversation message box), **Stop** / **Cancel task**, **Queue again** (`R`), or **Remove** (with an **Undo** toast).

### Agents and models (`4`)

- **Architect**: choose `claude`, `codex`, or `gemini` (takes effect the next time the architect starts).
- **Workers**: turn each worker agent on or off, or set the model for `low`, `medium`, and `high` effort. Built-in overrides show a **Reset** link to return to `config.sh` defaults.
- **Add local model**: add an `Ollama` or `LM Studio` agent (up to 8 total agents).
- **Find a model for this computer**: reads the chip, memory, graphics, and free disk, then ranks Ollama models that can use tools. Each one is marked `Fits well`, `Just fits`, `Runs, but slowly`, or `Too big`. For a model you do not have, copy the `ollama pull` command and run it yourself; the app downloads nothing. For an installed one, click **Use this model** to fill in the add form. Memory needs are estimates, and the order is our own pick, not a benchmark.
- **Context size for local models**: coding agents need about 64,000 tokens, but Ollama starts with 4,000 on computers with less than 24 GB of graphics memory. Move the context slider in the Ollama app, or start it with `OLLAMA_CONTEXT_LENGTH=64000 ollama serve`.
- **Background Claude workers stay off**: in the desktop app, `sonnet` and any other `claude`-type background worker are disabled. Claude runs interactively as the architect in the app's terminal, while Codex, Gemini, and local models run tasks in the background. To run background Claude workers, use the terminal version (`nova-agents`).

### Insights (`5`)

Charts of the current board, for `Today`, `7 days`, `30 days`, or `All`, and for one agent or all of them:

- Tasks done, first-time approval (done tasks that needed only one run), average agent time per finished task, and total agent time.
- Tasks done over time, agent time per agent, outcome per agent, and runs per model.

Tokens and cost are not shown, because the board does not record them. `orch reset` archives the board, so the numbers start again.

### Keep running and agent time

- **Closing while tasks run**: closing the window or quitting while tasks are running asks whether to **Keep running** (the window closes and a tray icon lets you reopen or quit), **Stop and requeue** (stops workers cleanly and puts running tasks back in `Queued`), or **Cancel**.
- **Agent time**: the Board header and task panel show total agent time (the sum of active run durations across tasks). To start a fresh board with zero time, run `orch reset --yes` in a terminal after tasks finish. That moves the current board into `.orchestra/archive/`.

Press `?` anywhere in the app to open the full **Keyboard shortcuts** sheet.

## 5. Troubleshooting

### Mac blocks the first open

Because the Mac app is ad-hoc signed and not notarized by Apple, Gatekeeper blocks launching it by double-click the first time.

1. Try to open **Nova Agents** once (so macOS records the attempt) and close the warning dialog.
2. Open **System Settings > Privacy & Security**.
3. Scroll down to the **Security** section and click **Open Anyway** next to the Nova Agents message.

Do not turn Gatekeeper off globally or run `xattr` commands to bypass it.

### Missing tools on the Welcome screen

- Make sure the missing tool is installed and on your shell `PATH`. Click **Check again** after installing.
- If the Welcome screen says your shell did not answer, check your shell startup files (`~/.zshrc` or `~/.bashrc`) for slow prompts or errors, or install tools into a standard location like `/opt/homebrew/bin`, `/usr/local/bin`, or `~/.local/bin`.
- On **Windows (WSL2)**, install and sign in to `claude`, `codex`, `agy`, `python3`, and `git` inside **Ubuntu WSL2**. Tools installed only on Windows (outside WSL2) are not visible to the Linux app.

### Folder is not ready or too old

- The Welcome screen shows **"Nova Agents is not installed in this folder"** if `.orchestra/bin/orch` is missing. Clone `.orchestra` and run `bash .orchestra/install.sh` inside that folder.
- It shows **"Nova Agents in this folder is too old for the app"** if `.orchestra` is missing recent `orch team`, `orch snapshot`, or `--if-status` support. Run:
  ```bash
  git -C .orchestra pull
  bash .orchestra/install.sh
  ```
  Then click **Check again**.

### No window opens in Windows (WSL2)

WSLg (which renders Linux windows on Windows) may be missing or out of date.

1. In Windows PowerShell or Windows Terminal, run:
   ```powershell
   wsl --update
   wsl --shutdown
   ```
2. Reopen Ubuntu and run `nova-agents-app`.
3. Make sure you are on Windows 11, or on Windows 10 with the Microsoft Store version of WSL installed.

### "The team is already running in the terminal"

Only one team runner can own a project at a time. If `nova-agents` is running in a terminal (`tmux`), the app shows a warning banner. You can still view the board and approve or send back tasks, while starting the team or architect inside the app stays off. Run `nova-agents kill` in your terminal to stop the terminal session and run from the app instead.

### Uninstall

- **Mac**: quit Nova Agents, then drag **Nova Agents** from **Applications** to the Trash.
- **Windows (WSL2) and Linux**:
  ```bash
  sudo apt remove nova-agents-app
  ```
- Removing the app does not delete your projects or `.orchestra` folders. To remove `.orchestra` from one project, delete that project's `.orchestra` directory.

## Names and logos

The OpenAI, Gemini and Claude names and logos belong to their owners. Nova Agents is independent and not affiliated with them.
