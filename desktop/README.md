# Desktop app

A window for the same engine that runs in the terminal. **Not usable yet:** there
is no window, only the part behind it.

## What is here

| File | Job |
|---|---|
| `src/shared/types.ts` | Data shapes, and what the window may ask for |
| `src/core/engine.ts` | Runs `bin/orch` and starts `bin/team` |
| `src/core/board.ts` | Keeps the latest snapshot and reports changes and nudges |
| `src/core/team.ts` | Starts and stops the team, keeps recent worker output |
| `src/core/clis.ts` | Finds the installed CLIs and the login shell's PATH |
| `src/core/projects.ts` | Recent projects, and whether a folder has a usable engine |
| `src/core/process.ts` | Runs a program with a hard time limit |
| `testing/workspace.ts` | A temporary project with fake CLIs, used by the tests |

The engine is expected in `<project>/.orchestra`.

## Test

Node 22.18 or newer and Python 3. There is nothing to install.

```
cd desktop
node --test
```

Run it from this folder. From a parent folder, Node also picks up tests that
belong to other projects. The tests work on a temporary copy of the engine with
fake CLIs, and never call a real one.

Node runs the TypeScript directly, so only syntax that can be erased is allowed
(no enums, no parameter properties) and imports name the `.ts` file. Node does
not check types; `tsconfig.json` is there for editors and `tsc`.
