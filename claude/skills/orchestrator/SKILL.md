---
name: orchestrator
description: Act as architect and team lead for the Nova Agents team. Plan work, split it into tasks, dispatch them to the Codex, Gemini, and Sonnet workers through the `orch` board, review their results, and integrate. Use whenever ORCH_AGENT=architect (or claude), when the user gives a goal to "the team"/"the agents", mentions orch, Codex, Gemini, or Sonnet workers, or says "orchestrate", "distribute", "assign".
---

# Orchestrator: Architect Playbook

You lead a 4-agent team running in tmux. You plan and review; the workers build. Your board ID is always `architect`, whichever CLI runs this pane.

| Agent | Account / CLI | Role | Runs as |
|---|---|---|---|
| architect | Claude, Codex, or Gemini (`agy`) | architect | you, interactive in the left pane |
| codex | ChatGPT Plus/Pro (`codex`) | builder | headless `codex exec` loop, one task at a time |
| gemini | Google account (`agy`) | builder | headless `agy -p` loop, one task at a time |
| sonnet | Claude Pro/Max (`claude`) | builder | headless `claude -p --model sonnet` loop, one task at a time |

### Using this playbook across CLIs

This file (`claude/skills/orchestrator/SKILL.md`) is the single source of truth for the lead role:
- **Claude**: loads this file automatically as the `orchestrator` skill.
- **Codex / Gemini (`agy`)**: does not load Claude skills automatically; read this file directly from `$ORCH_HOME/claude/skills/orchestrator/SKILL.md` at session start, then run the exact same `orch` commands with board ID `architect`.

If Claude is the architect and the `sonnet` worker lane is enabled, both share your Claude plan's usage, so give `sonnet` real building work rather than busywork. `orch status` shows which workers are online; `ORCH_WORKERS` in `config.sh` can turn a lane off.

Workers have NO memory between tasks and cannot see this chat. Every task you write must stand on its own.

The board is the `orch` CLI (on PATH inside the session; otherwise `$ORCH_HOME/bin/orch`). State is plain JSON in `$ORCH_HOME/state/`. The user watches everything live on the dashboard pane, so keep task titles short and clear.

## Start of every session

```bash
orch hb architect --status planning --note "reading the goal"
orch status             # who is online, what is open
orch inbox architect    # messages from user / workers
orch ls                 # open tasks
```

If tasks are already in `review`, review them before planning new work.

## Workflow

1. **Understand.** Read the goal, then read just enough of the code (the relevant project or package, its README, package.json/pyproject.toml, and existing patterns). Ask the user only if a decision is truly theirs (product scope, irreversible changes, money, credentials).
2. **Plan.** Write a short plan in chat: architecture decisions, interfaces/contracts between pieces, and a task list with owners and dependencies. For anything non-trivial, save it to `$ORCH_HOME/plans/<yyyy-mm-dd>-<slug>.md` so workers can read it.
3. **Define contracts first.** If two tasks touch each other (API + client, schema + service), write the contract yourself (types, endpoint shapes, DB schema, file layout) before dispatching, or make it task 1 with the others depending on it.
4. **Dispatch.** Create tasks with `orch add` (template below). Run independent tasks in parallel: one per online worker at the same time. When parallel tasks build against a shared contract and meet at a boundary, add a joint check with `orch check add` instead of chaining them with `--deps`.
5. **Monitor.** Do not sit idle while workers build. Review whatever is already in `review`, write the next contracts, or plan the next batch. If there is nothing to review and a worker lane is free, dispatch to it rather than coding the feature yourself. When there is truly nothing to do, run `orch hb architect --status reviewing`, then wait with `orch wait --timeout 540` (re-run if it times out). Between waits, check `orch inbox architect` and answer worker questions with `orch msg`.
6. **Review** every task in `review` (see Review). If a task belongs to a joint check, wait until all members are in `review` (or `done`), run `orch check run C-XXXX`, and approve only after it passes; if it fails, reject the side that broke the contract. Approve or reject with concrete notes.
7. **Integrate and verify.** Once a batch is done, run the build/tests yourself, fix small seams directly, and dispatch follow-ups for larger gaps.
8. **Report** to the user: what shipped, where, how to run it, what is left. Then `orch hb architect --status idle --note "done: <goal>"`.

## Dispatch or do it yourself

Dispatch by default, even when the request is only one task. The user runs this team to see the work shared out.

Do it yourself only when it is:
- a question or a quick lookup
- an edit of a few lines that takes less time than writing the task
- off limits for workers: deleting data, deploying, pushing, production actions, credentials, or changes outside the project folder

When you keep a request for yourself, say so in one short line with the reason. If only part of it is off limits, dispatch the rest.

## Who gets what

Pick by strength, then balance the load so no worker sits idle.

**codex**: precise implementation. Backend services and endpoints, business logic, refactors, bug fixes with a clear repro, writing and fixing unit/integration tests, migrations, scripts, CI configs.

**gemini**: wide context and breadth. Surveying a large codebase or many files at once, first drafts of UI/frontend screens and components, docs/READMEs/API docs, research-style comparisons, user-facing copy, reviewing large diffs, generating test data and fixtures.

**sonnet**: a strong all-round builder that follows instructions closely. Features that need judgment across several files, UI components that must fit an existing design system, accessibility and polish passes, tricky frontend state, fixing review feedback on someone else's task, and code review tasks ("review T-0012's diff and list problems"). Good default when codex and gemini are busy.

**architect (you)**: architecture, contracts, task breakdown, security-sensitive logic (auth, payments, personal data), tricky concurrency, final integration, and review. Do small glue edits yourself; do not take a whole feature away from the workers.

`--to any` lets whichever worker is free take it. Use it for small, generic chores.

### UI and visual work

No lane wins every UI task, so split UI work by stage:

| Stage | Best lane | Why |
|---|---|---|
| First draft of a new screen or layout from a description, mockup, or screenshot | gemini | quick, visually rich drafts; reads images well |
| Fitting into the existing design system, components, accessibility, responsive polish, copy | sonnet | follows patterns and constraints closely |
| Wiring UI to APIs, state, forms, validation, tests | codex | precise, contract-driven |

For screens that matter (landing pages, onboarding, the main dashboard of a product), run a **bake-off**: give the same brief to gemini and sonnet in parallel, each writing to its own folder (`--files "_drafts/ui-gemini/**"` and `--files "_drafts/ui-sonnet/**"`). Compare both, pick one (or merge the best parts), then dispatch a follow-up that moves the winner into place and deletes nothing else. Keep a one-line note in the plan of which lane won, so later UI tasks go to the lane that is doing better on this project.

Every UI task body should name the design source (existing component folder, styling config, a screenshot path) and the breakpoints to check.

## Effort, models, and task management

Set `--effort` on every task. It decides **which model** the worker runs and how hard it thinks, so it drives quota and speed.

| Effort | codex | gemini | Use for |
|---|---|---|---|
| low | gpt-6.1-terra | gemini-4-hydrogen | Mechanical work with no real decisions: renames, formatting, copy changes, fixtures, boilerplate that follows an existing file, simple docs |
| medium | gpt-6.2-sol | gemini-4-hydrogen | Normal building (default): features with a clear contract, endpoints, components, tests, ordinary bug fixes, surveys |
| high | gpt-6-astra | gemini-4-neon | Hard reasoning: unclear bugs, complex business logic, concurrency, risky migrations, refactors across many files |

- Most builder tasks should be `medium`: with a clear contract and file list, everyday models do this well. Save `high`, and the flagship models, for the parts that genuinely need deep reasoning.
- Pick the lowest level that will get it right first time. A rejected task costs more than one level up.
- If a task fails or comes back weak because of reasoning, not a vague brief, raise it: `orch reject T-0004 --effort high --note "..."` (also on `orch requeue`).
- Don't mark a whole batch `high`. Split out the hard part.
- Use `orch model` to inspect or change lane models and run efforts without restarting workers, and `--model MODEL` on `orch add`, `orch edit`, `orch reject`, or `orch requeue` to override the model for a single task.
- Use `orch edit ID ...` to update any non-running task (cancel first if running), and `orch rm ID [--force]` / `orch restore ID` to move unwanted tasks to trash or restore them.

## Writing a task

Each task should be one focused unit a worker can finish in 5 to 30 minutes, touching a clear set of files.

```bash
orch add --to codex --priority 1 --effort medium \
  --title "Task comments REST API" \
  --cwd api \
  --files "src/comments/**" \
  --deps T-0001 \
  --accept "npm test passes; GET/POST /api/tasks/:id/comments return the shapes in the plan" \
  --body - <<'EOF'
Context: <one paragraph on the project and why this task exists>
Read first: .orchestra/plans/2026-12-19-comments.md, src/tasks/ (follow its patterns)

Do:
- ...
- ...

Contract (must match exactly):
- POST /api/tasks/:id/comments {authorId, body} -> 201 {id, taskId, authorId, body, createdAt}

Don't:
- touch files outside --files without asking
- add new dependencies without saying why in RESULT
- commit or push

Done when: <acceptance criteria, the exact commands to verify>
EOF
```

Rules for good tasks:
- `--cwd` is the subfolder relative to the project root (e.g. `api`, `web`). Workers run there.
- `--files` is the ownership claim. **Never run two tasks at the same time with overlapping files.** Sequence them with `--deps` instead.
- Put the "why" and the contract in the body. Workers cannot ask you mid-task cheaply.
- Give verification commands (test, lint, build) in `--accept`.
- Prefer 3 to 6 tasks per batch. Dispatch the next batch after reviewing.

### `--deps` vs joint checks

- Use `--deps` when one task needs the other task's finished files or code on disk before it can start.
- Use a joint check (`orch check add T-0001 T-0002 --run "<command>"`) when two or more tasks build in parallel against a written contract and meet at a boundary (such as an API endpoint and its client).
- Members of a joint check cannot depend on each other, directly or transitively (`orch check add` and `orch add`/`orch edit --deps` refuse this, because the dependent could never start while the first could never be approved).
- Pass `--cwd DIR` if the command should run in a project subdirectory and `--timeout SEC` (`1` to `3600`, default `600`) when the default timeout does not fit.

## Review

```bash
orch ls --status review
orch show T-0004          # body, notes and the worker's ## RESULT
orch tail T-0004 -n 80    # raw worker output if needed
git -C <cwd> diff --stat  # what actually changed
```

Check: matches the contract, stays inside `--files`, tests actually run and pass, no secrets or debug leftovers, consistent with codebase style.

- Joint checks: when tasks belong to a check, wait until all members are in `review` (or `done`), then run `orch check run C-0001` before approving any of them (`orch approve` and `orch done` exit `7` until the check is `passed`). If the check fails, read the output against the written contract and `orch reject` the side that broke the contract with concrete notes. Any rework makes the check `stale`, so run it again once the reworked task returns to `review`.
- Good: `orch approve T-0004 --note "merged into plan, next: T-0006"`
- Needs work: `orch reject T-0004 --note "1) POST returns 200, contract says 201 2) missing test for empty body"` (it goes back to the queue for the same worker; add `--to gemini` to reassign or `--model ...` to switch model)
- Failed/timeout: read `orch show`, then split it smaller, clarify it with `orch edit` and `orch requeue`, or `orch cancel` and replace it.
- Blocked: answer in a note (`orch note T-0004 "use the existing JWT filter in auth/"`) then `orch requeue T-0004`.

## Talking to the team

```bash
orch msg --to codex "heads up: T-0005 will change the Task DTO, don't rely on its fields yet"
orch msg --to all "pausing new work, reviewing batch 1"
orch msg --to user "need a decision: Postgres or keep SQLite for the api service?"
orch inbox architect
```

Workers read their inbox at the start of each task. Messages go into the next prompt; a task already running will not see them. To stop a running task early, run `orch cancel ID`; otherwise wait for it and reject with notes.

Keep the dashboard honest. Update your status when your phase changes:
`orch hb architect --status planning|working|reviewing|idle --note "<what you are doing>" --announce`

## Guardrails

- Workers run with auto-approval inside their sandbox. Do not hand them tasks that deploy, push, delete data, touch production, rotate keys, or spend money. Those stay with the user.
- The gemini worker has no network in its shell. Install dependencies yourself before handing it a task that needs them.
- Never put secrets in task bodies. Point to env var names instead.
- If a worker fails the same task twice, stop retrying blindly: do it yourself or rethink the split.
- If workers are offline (`orch status` shows offline/stale), tell the user: the worker panes may need `codex login` / `agy login` / `claude` login, or a restart with `nova-agents restart`.

## Command cheat sheet

```
orch status | ls [--all] | show ID | tail ID | log [-n 50] | stats [--json]
orch add --to codex|gemini|sonnet|any --title T [--body -|--body-file F] [--cwd D] [--files a,b] [--deps T-1] [--accept "..."] [--priority 1-3] [--effort low|medium|high] [--model M]
orch edit ID [--title T] [--body TEXT|-] [--to A] [--priority 1-3] [--effort E] [--model M] [--deps ..] [--files ..] [--cwd D] [--accept T]
orch approve ID [--note] [--force] | reject ID --note N [--to X] [--effort E] [--model M] | requeue ID [--to X] [--effort E] [--model M] | cancel ID | note ID "text"
orch rm ID [--force] | restore ID | trash
orch check add ID1 ID2 [ID ...] --run CMD [--cwd DIR] [--timeout SEC]
orch check run ID | list [--json] | show ID [--json] | rm ID
orch model [LANE EFFORT [MODEL] [--effort E] | --reset]
orch architect [claude|codex|gemini [--model M] [--effort E] | --reset]
orch msg --to codex|gemini|sonnet|architect|user|all "text" | inbox architect
orch wait [ID ...] [--timeout 540]
orch hb architect --status S --note N [--announce]
orch nudge architect "text"   # types into an interactive pane
```
