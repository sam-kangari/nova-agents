# Nova Agents Desktop (Mac preview)

A macOS desktop app for the same Nova Agents engine that runs in the terminal.

## What works

- **Welcome & project picker**: open any project folder containing `.orchestra` (from the folder dialog or recent list), see whether tools (`claude`, `codex`, `agy`, `ollama`, `python3`, `git`) are installed, and view setup/update steps when a folder is not ready.
- **Team & board**: start and stop the background team (`--skip-claude`, so Claude works as the interactive architect while background workers run Codex, Gemini, or local models), create/edit/move/approve/send back/requeue/cancel/remove tasks, and manage agents and models (including Ollama and LM Studio local models).
- **Architect terminal**: embedded `xterm.js` + `node-pty` terminal running `<engine>/bin/architect` with 1 MB history replay, flow control, bracketed-paste goal input, and messages from agents that wait until you press **Send** or **Dismiss**.
- **Task inspection**: view the newest 256 KB of a task's log (`state/logs/<id>.log`) and a best-guess git diff (including new untracked files, capped at 1 MB and confined to the project and task `cwd`).
- **Keep running in the menu bar**: closing the window or quitting while tasks run asks whether to keep running in the menu bar (`Open` / `Quit`), stop and requeue, or cancel. `SIGTERM` stops everything cleanly without prompting.

## Keyboard shortcuts

Press `?` in the app for the full list. It is also in the left rail and in the Help menu.

| Key | Does |
|---|---|
| `1` `2` `3` | Open Team, Board or Agents |
| `N` | New task |
| `/` | Search the board |
| `A` | Approve a task in review (open panel, or focused card on the Board) |
| `R` | Send back a task in review; queue a blocked or failed one again |
| arrows | Move between cards; `⌥ ↑` `⌥ ↓` moves a queued task |
| `⇧ F10` | Card menu |
| `⌘ Return` | Send the note that sends a task back |
| `⌃ Tab` | Leave the architect terminal |
| `Esc` | Close the panel, sheet or question |

`A` and `R` do nothing while you type, with `⌘`, `⌃`, `⌥` or `⇧`, when a key is held down, or when the button is off.

## Time spent

"Agent time" is the sum of the time agents worked, not the time on the clock: two agents working for 10 minutes at once make 20 minutes. The task panel shows it for one task and the Board header for the whole project. Only running tasks tick. To start from zero, run `orch reset --yes` in the terminal; it moves the board to `.orchestra/archive/` and deletes nothing. The app has no button for this yet.

## Layout

| Path | Role |
|---|---|
| `src/shared/types.ts` | Frozen data shapes and `Bridge` contract (`window.nova`) |
| `src/core/` | Engine client (`engine.ts`), board watcher (`board.ts`), team runner (`team.ts`), CLI discovery (`clis.ts`), project list (`projects.ts`), safe task logs & diffs (`tasks.ts`), subprocess runner (`process.ts`) |
| `src/main/` | Electron main process, `app://nova/` protocol & CSP, strict IPC validation, architect PTY, macOS menu & tray |
| `src/preload/index.ts` | Sandboxed, typed preload exposing `window.nova` |
| `src/window/` | React 19 UI and embedded `xterm.js` terminal |
| `scripts/build.mjs` | Bundles main, preload, window, and `node-pty` into `out/app` (or `out/app-test` with `--test`) |
| `scripts/package.mjs` | Packages `Nova Agents.app`, checks `spawn-helper`, flips Electron fuses, and ad-hoc signs |
| `testing/app-check.mjs` | End-to-end check driving the packaged test and release apps with a temp project and fake CLIs |

## Requirements

- macOS (Apple Silicon)
- Node.js 22.18 or newer
- Python 3 and git

## Build, test, and start

Run all commands from `desktop/`:

```bash
cd desktop
npm ci
```

### Type-check and unit tests

```bash
npm run typecheck
npm test
```

Unit tests run directly on Node's built-in test runner (`node --test`) using temporary folders and fake CLIs only, never a real `claude`, `codex`, or `agy`.

### Build and package the Mac app

```bash
npm run package
```

This builds `out/app` and packages:

```text
out/release/Nova Agents-darwin-arm64/Nova Agents.app
```

Packaging uses the pre-cached Electron zip in `desktop/.cache/electron` when present, flips Electron security fuses, verifies `node-pty`'s `spawn-helper` is unpacked and executable, and ad-hoc signs the app. Release builds refuse to start with `--remote-debugging-port`.

To build a separate test bundle that allows remote debugging for automated checks:

```bash
node scripts/build.mjs --test
node scripts/package.mjs --test
```

### Start the app

```bash
open "out/release/Nova Agents-darwin-arm64/Nova Agents.app"
```

### End-to-end packaged app check

```bash
npm run check
```

Runs `testing/app-check.mjs`: builds and packages the test app, opens a temporary project with an engine copy and fake CLIs in a throwaway `HOME`, runs a task from `queued` to `done`, tests terminal I/O, goal paste, resize, quit choices (`cancel`, `keep`, `stop`), `SIGTERM` cleanup, and checks that the release build starts and refuses `--remote-debugging-port`.

### UI preview (without Electron)

```bash
npm run dev
```

Builds a standalone browser preview of the window with mock data in `out/dev/index.html`.
