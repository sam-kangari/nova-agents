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

To add a new worker lane (for example, `myagent`):

1. **Configure defaults in `config.sh`**:
   - Add `MYAGENT_MODEL_LOW`, `MYAGENT_MODEL_MEDIUM`, `MYAGENT_MODEL_HIGH`, `MYAGENT_EFFORT_MAP`, and `MYAGENT_CMD` (keeping `{model}` and `{effort}` placeholders if the CLI supports them).
   - Add the lane to `ORCH_WORKERS` if it should start by default, or leave it optional.
2. **Add a worker prompt in `prompts/myagent.md`**:
   - Describe the lane's focus, rules, and the required `## RESULT` output format.
3. **Wire the lane in `bin/worker`**:
   - Add `myagent` to the allowed agent argument check and map its `CMD_STR`, color, model tier variables, and `EFFORT_MAP`.
4. **Register the lane in `bin/orch` and `start.sh`**:
   - Ensure `bin/orch` recognizes the lane in `WORKERS` / `KNOWN_AGENTS` and `settings.json` validation.
   - Update `stop_workers` in `start.sh` so `nova-agents kill` and `nova-agents restart` stop the new worker cleanly.
   - If the dashboard uses per-lane color maps (`dashboard.py` / `dash/`), add styling for the new lane.
5. **Update the architect playbook**:
   - Document when the lead agent should dispatch tasks to `myagent` in `claude/skills/orchestrator/SKILL.md`, then re-run `bash install.sh` to refresh `.claude/skills/orchestrator/SKILL.md`.
6. **Add tests**:
   - Add test coverage in `tests/` using a fake executable on `PATH` and verify `bash -n` and `tests/test_*.py` pass.
