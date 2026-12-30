# Nova Agents Desktop (Developer Guide)

Electron desktop app for Nova Agents on macOS and Linux (including Windows via WSL2). For end-user install steps and troubleshooting, see [docs/app.md](../docs/app.md).

## Layout

| Path | Role |
|---|---|
| `src/shared/types.ts` | Frozen data shapes and `Bridge` contract (`window.nova`) |
| `src/core/` | Engine client (`engine.ts`), board watcher (`board.ts`), team runner (`team.ts`), CLI discovery (`clis.ts`), project list (`projects.ts`), safe task logs and diffs (`tasks.ts`), subprocess runner (`process.ts`) |
| `src/main/` | Electron main process, `app://nova/` protocol and CSP, strict IPC validation, architect PTY, app menu and tray |
| `src/preload/index.ts` | Sandboxed, typed preload exposing `window.nova` |
| `src/window/` | React 19 UI and embedded `xterm.js` terminal |
| `scripts/build.mjs` | Bundles main, preload, window, and `node-pty` into `out/app` (or `out/app-test` with `--test`) |
| `scripts/package.mjs` | Packages the app bundle, checks `spawn-helper`, flips Electron fuses, and ad-hoc signs on macOS |
| `testing/app-check.mjs` | End-to-end check driving the packaged test and release apps with a temp project and fake CLIs |

## Requirements

- macOS (Apple Silicon or Intel) or Linux (Ubuntu/Debian x64 or ARM64)
- Node.js 22.18 or newer
- Python 3 and git
- On Linux: standard Debian packaging tools (`dpkg-deb`) for `.deb` creation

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

### UI preview (without Electron)

```bash
npm run dev
```

Builds a standalone browser preview of the window with mock data in `out/dev/index.html`.

### Build and package locally

#### macOS

```bash
npm run package
```

This builds `out/app` and packages:

```text
out/release/Nova Agents-darwin-<arch>/Nova Agents.app
```

Where `<arch>` is `arm64` on Apple Silicon or `x64` on Intel. Packaging uses a pre-cached Electron zip in `desktop/.cache/electron` when present, flips Electron security fuses, verifies `node-pty`'s `spawn-helper` is unpacked and executable, and ad-hoc signs the `.app` bundle (`codesign --force --deep --sign -`). Release builds refuse to start with `--remote-debugging-port` or `--remote-debugging-pipe`.

Start the packaged Mac app with:

```bash
open "out/release/Nova Agents-darwin-$(uname -m | sed 's/x86_64/x64/')/Nova Agents.app"
```

To build a separate test bundle that allows remote debugging for automated checks:

```bash
node scripts/build.mjs --test
node scripts/package.mjs --test
```

#### Linux (and Windows WSL2)

The desktop app also builds for Linux (`x64` / `amd64` and `arm64`) and packages as a `.deb` installer (`nova-agents-app`), which installs the `nova-agents-app` command and a `Nova Agents` `.desktop` entry (used by Linux app launchers and WSLg's Windows Start menu integration). Keep the binary and package named `nova-agents-app` so the terminal `nova-agents` command stays free.

### End-to-end packaged app check

```bash
npm run check
```

Runs `testing/app-check.mjs`: builds and packages the test app, opens a temporary project with an engine copy and fake CLIs in a throwaway `HOME`, runs a task from `queued` to `done`, checks live task and board progress bars, finds and continues a finished task from the History screen while checking the second run's prompt and Conversation order, tests terminal I/O, goal paste, resize, nudges, saved architect chats across app restarts (including missing chats), a legacy engine fallback without `orch continue`, quit choices (`cancel`, `keep`, `stop`), `SIGTERM` cleanup, and checks that the release build starts and refuses `--remote-debugging-port`.

## Release workflow

Releases are tagged with `app-v<version>` (for example `app-v0.2.0`) and built by GitHub Actions as a **draft** GitHub release for the maintainer to review and publish.

Expected release assets for `https://github.com/sam-kangari/nova-agents/releases/latest/download/<asset>`:

- `Nova-Agents-mac-arm64.dmg` (macOS Apple Silicon DMG, ad-hoc signed)
- `Nova-Agents-mac-x64.dmg` (macOS Intel DMG, ad-hoc signed)
- `nova-agents-linux-amd64.deb` (Ubuntu/Debian x64 and Windows WSL2 beta)
- `nova-agents-linux-arm64.deb` (Ubuntu/Debian ARM64 and Windows on ARM WSL2 beta)
- `SHA256SUMS.txt` (SHA-256 checksums for all four installers)
