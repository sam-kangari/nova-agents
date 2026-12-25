# Contributing to Nova Agents

Contributions are welcome. Keep changes small, tested, and free of external runtime dependencies.

## Running tests and checks

Nova Agents has no third-party Python or shell dependencies.

Run the shell syntax check on all shell scripts:

```bash
bash -n start.sh install.sh config.sh bin/worker bin/architect
```

Run all tests in parallel, or one file on its own:

```bash
bash tests/run.sh
python3 -m unittest tests.test_orch
```

### Testing rules

- Tests live in `tests/test_*.py` using Python's `unittest` module.
- Each test file must be independent and complete in under 60 seconds so files can run in parallel.
- Always use a temporary `ORCH_HOME` directory and fake CLI scripts on `PATH`. Never invoke real `claude`, `codex`, or `agy` binaries in tests.
- Never touch a user's active tmux session in tests. Use a dedicated private tmux server (`tmux -L <unique-name>`) and kill it in `tearDown` / `addCleanup`.

## Style rules

### Python

- Target Python 3.9+ using the standard library only.
- Mutate board files (`state/`, `settings.json`) only through `bin/orch` under the `fcntl.flock` lock using atomic writes (`tmp` + `os.replace`).
- Invoke `bin/orch` and external binaries with argument lists (`subprocess.run([...])`), never `shell=True`.
- Strip control characters and ANSI escape sequences from task text and worker logs before rendering them in the dashboard or CLI output.
- Handle wide Unicode characters safely when aligning terminal columns.

### Bash

- Keep every shell script compatible with **Bash 3.2** (the macOS default `/bin/bash`).
- Avoid Bash 4+ features such as `declare -A`, `readarray`/`mapfile`, `${var,,}`/`${var^^}` case conversion (use `tr`), and `|&` or `&>>`.
- Avoid GNU-only flags such as `readlink -f` (macOS `readlink` does not support `-f`).
- Always quote path and variable expansions and handle `INT`, `TERM`, and `HUP` traps cleanly.

### Documentation and comments

- Use plain, direct language.
- Do not add emojis, em dashes, en dashes, personal names, emails, or private paths.

## How to add a worker lane

To register a local, custom, or extra worker agent for your own project without modifying code, use `orch agent add` (or press `A` on the dashboard `S` settings screen). See [docs/configuration.md](docs/configuration.md).

To add a new **built-in** lane to the repository itself (for example, `myagent`):

1. **Configure defaults in `config.sh`**:
   - Add `MYAGENT_MODEL_LOW`, `MYAGENT_MODEL_MEDIUM`, `MYAGENT_MODEL_HIGH`, `MYAGENT_EFFORT_MAP`, and `MYAGENT_CMD` (keeping `{model}` and `{effort}` placeholders if the CLI supports them).
   - Add the lane to `ORCH_WORKERS` if it should start by default, or leave it optional.
2. **Add a worker prompt in `prompts/myagent.md`**:
   - Describe the lane's focus, rules, and the required `## RESULT` output format (otherwise `bin/worker` falls back to `prompts/worker.md`).
3. **Register the built-in lane in `bin/orch` and `dash/`**:
   - Add the lane to `BUILTINS`, `AGENT_TYPES`, `COMMAND_DEFAULTS`, and `config_defaults()` in `bin/orch`.
   - Update `BUILTINS` in `dash/data.py`, and add a style entry in `dash/panels.py` (`AGENTS_STYLE`) and `dash/ui.py` (`Theme`).
   - Note that `bin/worker`, `start.sh`, and `install.sh` read registered agents dynamically from `orch agent --json` / `orch agent show`.
4. **Update the architect playbook**:
   - Document when the lead agent should dispatch tasks to `myagent` in `claude/skills/orchestrator/SKILL.md`, then re-run `bash install.sh` to refresh `.claude/skills/orchestrator/SKILL.md`.
5. **Add tests**:
   - Add test coverage in `tests/` using a fake executable on `PATH` and verify `bash -n` and `tests/test_*.py` pass.
