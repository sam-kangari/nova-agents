// End-to-end check against the packaged test and release apps.
// Uses temp folders, an engine copy, and fake CLIs only, never a real codex, agy, or claude.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  architectChatFakes,
  FIRST_RESULT,
  FOLLOW_UP,
  INITIAL_MESSAGE,
  installLegacyEngine,
  progressWorker,
  SECOND_RESULT,
} from "./continuation.ts";

const desktopDir = fileURLToPath(new URL("..", import.meta.url));
const repoDir = join(desktopDir, "..");
const isMac = process.platform === "darwin";
const binary = (kind) => {
  const dir = join(desktopDir, "out", kind, `Nova Agents-${process.platform}-${process.arch}`);
  return isMac ? join(dir, "Nova Agents.app", "Contents", "MacOS", "Nova Agents") : join(dir, "nova-agents-app");
};
const TEST_BIN = binary("test");
const RELEASE_BIN = binary("release");

const cacheDir = join(desktopDir, ".cache");
mkdirSync(cacheDir, { recursive: true });
const tmp = realpathSync(mkdtempSync(join(cacheDir, "app-check-")));
const ownPids = new Set();

function runNodeScript(scriptPath, args = []) {
  execFileSync(process.execPath, [scriptPath, ...args], { cwd: desktopDir, stdio: "inherit" });
}

function writeScript(file, body) {
  writeFileSync(file, `#!/bin/bash\n${body}\n`);
  chmodSync(file, 0o755);
}

function findBin(name) {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function psTable() {
  return execFileSync("/bin/ps", ["-A", "-ww", "-o", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 1 << 24 })
    .split("\n")
    .map((line) => line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/))
    .filter(Boolean)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] }));
}

function processTree(rootPid) {
  const table = psTable();
  const found = table.filter((p) => p.pid === rootPid);
  for (let i = 0; i < found.length; i++) {
    for (const child of table) {
      if (child.ppid === found[i].pid && !child.command.includes("<defunct>") && !child.command.startsWith("/bin/ps")) {
        if (!found.some((p) => p.pid === child.pid)) found.push(child);
      }
    }
  }
  for (const p of found) ownPids.add(p.pid);
  return found;
}

function survivors(procs) {
  const now = psTable();
  return now.filter((p) => !p.command.includes("<defunct>") && procs.some((q) => q.pid === p.pid && q.command === p.command));
}

async function until(what, fn, timeout = 20000) {
  const end = Date.now() + timeout;
  let lastError;
  while (Date.now() < end) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await sleep(40);
  }
  throw new Error(`timed out waiting for ${what}${lastError ? `: ${lastError.message}` : ""}`);
}

async function step(name, fn) {
  await fn();
  console.log(`ok   ${name}`);
}

const byKey = (key) => `Array.from(document.querySelectorAll("[data-key]")).find((el) => el.dataset.key === ${JSON.stringify(key)})`;

function countOccurrences(text, needle) {
  let count = 0;
  let at = 0;
  while ((at = text.indexOf(needle, at)) !== -1) {
    count += 1;
    at += needle.length;
  }
  return count;
}

function createTempProject(name) {
  const base = join(tmp, name);
  const project = join(base, "project");
  const engineHome = join(project, ".orchestra");
  const fakeBin = join(base, "fakebin");
  const home = join(base, "home");
  const data = join(base, "userdata");
  const modeFile = join(base, "cli-mode");
  const pidFile = join(base, "cli-pids");
  const archLog = join(base, "architect-input.log");

  for (const dir of [engineHome, fakeBin, home, data]) mkdirSync(dir, { recursive: true });
  for (const item of ["bin", "prompts", "config.sh", "start.sh"]) {
    cpSync(join(repoDir, item), join(engineHome, item), {
      recursive: true,
      filter: (src) => !src.endsWith("__pycache__"),
    });
  }

  for (const tool of ["python3", "git"]) {
    const resolved = findBin(tool);
    assert.ok(resolved, `${tool} is required for app-check`);
    symlinkSync(resolved, join(fakeBin, tool));
  }

  // Initialize a git repo in the temp project.
  execFileSync("git", ["init", "-q"], { cwd: project });
  execFileSync("git", ["config", "user.email", "check@example.com"], { cwd: project });
  execFileSync("git", ["config", "user.name", "Check"], { cwd: project });
  writeFileSync(join(project, "README.md"), "# Temp project\n");
  execFileSync("git", ["add", "README.md"], { cwd: project });
  execFileSync("git", ["commit", "-qm", "init"], { cwd: project });

  writeFileSync(modeFile, "result");

  // Fake worker CLIs (codex, agy).
  const restoreWorker = (cli) => {
    writeScript(
      join(fakeBin, cli),
      `echo $$ >> '${pidFile}'
case "$(cat '${modeFile}')" in
  sleep)
    sleep 60 &
    echo $! >> '${pidFile}'
    echo "worker sleeping"
    wait ;;
  *)
    echo "worker running on task"
    printf '## RESULT\\nStatus: done\\nSummary: fake worker completed\\n' ;;
esac`,
    );
  };
  for (const cli of ["codex", "agy"]) restoreWorker(cli);

  // Fake interactive architect CLI (claude).
  writeScript(
    join(fakeBin, "claude"),
    `echo $$ >> '${pidFile}'
echo "ARCH_READY"
while IFS= read -r line; do
  printf '%s\\n' "$line" >> '${archLog}'
  clean=$(printf '%s' "$line" | tr -d '\\r')
  case "$clean" in
    *CHECK_SIZE*)
      echo "TTY_SIZE:$(stty size)" ;;
    *)
      echo "ARCH_ECHO:$clean" ;;
  esac
done`,
  );

  writeFileSync(
    join(engineHome, "settings.json"),
    JSON.stringify({
      agents: { gemini: { enabled: false }, sonnet: { enabled: false } },
      worker: { poll: 1 },
    }),
  );

  // Throwaway HOME whose login shell resolves PATH to our fakeBin first.
  writeFileSync(join(home, isMac ? ".zshrc" : ".bash_profile"), `export PATH="${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin"\n`);
  const seedProjects = (paths) =>
    writeFileSync(
      join(data, "projects.json"),
      JSON.stringify({ projects: paths.map((path, i) => ({ path, opened: Date.now() - i * 1000 })) }, null, 2),
    );
  // Pre-seed recent projects so the app opens the temp project through the real Recent flow.
  seedProjects([project]);

  const env = {
    HOME: home,
    PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`,
    SHELL: isMac ? "/bin/zsh" : "/bin/bash",
    ...(isMac ? {} : Object.fromEntries(["DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "XAUTHORITY"].flatMap((key) => process.env[key] ? [[key, process.env[key]]] : []))),
    USER: process.env.USER ?? "user",
    LOGNAME: process.env.USER ?? "user",
    TMPDIR: process.env.TMPDIR ?? "/tmp",
    LANG: "en_US.UTF-8",
    PYTHONDONTWRITEBYTECODE: "1",
  };

  const trackedCliPids = () =>
    existsSync(pidFile)
      ? readFileSync(pidFile, "utf8")
          .split("\n")
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isInteger(n) && n > 0)
      : [];

  return {
    base,
    project,
    engineHome,
    fakeBin,
    home,
    data,
    pidFile,
    archLog,
    env,
    setMode: (mode) => writeFileSync(modeFile, mode),
    restoreWorker,
    seedProjects,
    trackedCliPids,
  };
}

async function launchTestApp(fixture) {
  const portFile = join(fixture.data, "DevToolsActivePort");
  // Clear any port file from an earlier run sharing the same userDataDir.
  rmSync(portFile, { force: true });
  const stderrChunks = [];
  const child = spawn(TEST_BIN, ["--remote-debugging-port=0", `--user-data-dir=${fixture.data}`], {
    env: fixture.env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  ownPids.add(child.pid);
  child.stderr.on("data", (chunk) => stderrChunks.push(chunk.toString("utf8")));
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));

  const port = await until("DevToolsActivePort", () => {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`app exited early (${child.exitCode ?? child.signalCode}): ${stderrChunks.join("")}`);
    }
    return existsSync(portFile) && Number(readFileSync(portFile, "utf8").split("\n")[0]);
  }, 60000);

  const target = await until("app://nova/index.html target", async () => {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`);
    const list = await res.json();
    return list.find((t) => t.url === "app://nova/index.html");
  });

  let ws;
  let nextId = 0;
  const pending = new Map();
  const drop = () => {
    for (const answer of pending.values()) answer({ error: { message: "the page is gone" } });
    pending.clear();
  };
  const connect = async (url) => {
    if (ws) ws.onclose = null;
    ws?.close();
    drop();
    ws = new WebSocket(url);
    await new Promise((ok, fail) => {
      ws.onopen = ok;
      ws.onerror = fail;
    });
    ws.onclose = drop;
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    };
  };
  await connect(target.webSocketDebuggerUrl);

  const cdp = (method, params = {}) =>
    new Promise((resolve, reject) => {
      if (ws.readyState !== WebSocket.OPEN) return reject(new Error("the page is gone"));
      const id = ++nextId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`no answer to ${method}`));
      }, 10000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const js = async (expression) => {
    const r = await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    }
    return r.result.value;
  };

  const waitTaskStatus = (id, status, timeout = 20000) =>
    until(
      `task ${id} -> ${status}`,
      async () => {
        const board = await js("window.nova.board.current()");
        const task = board?.snapshot?.tasks?.find((t) => t.id === id);
        return task?.status === status ? task : null;
      },
      timeout,
    );

  const clickKey = async (key, timeout = 20000) => {
    await until(`enabled element ${key}`, () =>
      js(`(() => {
        const el = ${byKey(key)};
        return Boolean(el && !el.disabled);
      })()`),
      timeout,
    );
    await js(`${byKey(key)}.click()`);
  };

  const setField = async (key, value, timeout = 20000) => {
    await until(`field ${key}`, () => js(`Boolean(${byKey(key)})`), timeout);
    const updated = await js(`(() => {
      const el = ${byKey(key)};
      if (!el) return false;
      const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
      setter.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    })()`);
    assert.equal(updated, true, `could not set field ${key}`);
  };

  // The target is listed before the page has loaded.
  await until("the page to load", () => js(`document.readyState === "complete" && location.href === "app://nova/index.html"`));

  return {
    child,
    exited,
    port,
    connect,
    cdp,
    js,
    waitTaskStatus,
    clickKey,
    setField,
    isOpen: () => ws.readyState === WebSocket.OPEN,
  };
}

/** Asks the app to quit, as Cmd+Q does, and clicks a button of the question. */
async function quitAnd(app, label, waitMs = 0) {
  // Not answered while the app still runs.
  app.cdp("Browser.close").catch(() => {});
  const button = `Array.from(document.querySelectorAll("dialog[open] button")).find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
  await until(`quit question with "${label}"`, () => app.js(`Boolean(${button})`));
  if (waitMs) await sleep(waitMs);
  await app.js(`void setTimeout(() => ${button}.click(), 20)`);
}

try {
  await step("build and package test app", () => {
    runNodeScript("scripts/package.mjs", ["--test"]);
  });

  await step("build and package release app", () => {
    runNodeScript("scripts/package.mjs");
  });

  // --- Main end-to-end run against the test build ---
  const f1 = createTempProject("run1");
  const app1 = await launchTestApp(f1);

  await step("renderer isolation and CSP hold", async () => {
    assert.equal(await app1.js("window.nova.platform"), process.platform);
    assert.deepEqual(await app1.js("[typeof require, typeof process, typeof module, typeof window.nova]"), [
      "undefined",
      "undefined",
      "undefined",
      "object",
    ]);
    const blockedFetch = await app1.js("fetch('https://example.com').then(() => false, () => true)");
    assert.equal(blockedFetch, true, "network fetch must be blocked by CSP");
    await app1.js("const s = document.createElement('script'); s.textContent = 'window.__xss = 1'; document.body.append(s)");
    assert.equal(await app1.js("window.__xss ?? null"), null, "inline script must be blocked by CSP");
    // Unlisted folder must be refused by projects.open.
    const refused = await app1.js("window.nova.projects.open('/tmp')");
    assert.equal(refused.ok, false);
  });

  await step("open temp project from recent list", async () => {
    const key = JSON.stringify(`recent-${f1.project}`);
    await until("welcome recent button", () =>
      app1.js(`Boolean(document.querySelector('[data-key=' + ${JSON.stringify(key)} + ']'))`),
    );
    await app1.js(`document.querySelector('[data-key=' + ${JSON.stringify(key)} + ']').click()`);
    await until("project open", async () => {
      const cur = await app1.js("window.nova.projects.current()");
      return cur && cur.path === f1.project;
    });
    await until("initial board snapshot", async () => {
      const board = await app1.js("window.nova.board.current()");
      return Boolean(board?.snapshot);
    });
  });

  await step("start team and move one task from queued to approved", async () => {
    const teamState = await app1.js("window.nova.team.start()");
    assert.equal(teamState.status, "running");

    const added = await app1.js(
      `window.nova.actions.add({ title: 'Check task', to: 'codex', body: 'Run fake worker' })`,
    );
    assert.equal(added.ok, true, added.ok ? "" : added.message);
    const idMatch = /T-\d+/.exec(added.stdout);
    assert.ok(idMatch, `expected task id in: ${added.stdout}`);
    const taskId = idMatch[0];

    await app1.waitTaskStatus(taskId, "review");
    const log = await app1.js(`window.nova.task.log(${JSON.stringify(taskId)})`);
    assert.match(log.text, /worker running on task/);

    const approved = await app1.js(`window.nova.actions.approve(${JSON.stringify(taskId)}, 'review', 'verified')`);
    assert.equal(approved.ok, true, approved.ok ? "" : approved.message);
    await app1.waitTaskStatus(taskId, "done");

    // A second click that still thinks the task is in review changes nothing.
    const stale = await app1.js(`window.nova.actions.cancel(${JSON.stringify(taskId)}, 'review')`);
    assert.equal(stale.ok, false);
    assert.match(stale.message, /is now done, so nothing was changed/);
  });

  await step("live progress, history screen, and continue task with conversation order", async () => {
    const worker = progressWorker(join(f1.fakeBin, "codex"), f1.base, f1.pidFile);
    try {
      const added = await app1.js(
        `window.nova.actions.add({ title: 'Progress and continue check', to: 'codex', body: ${JSON.stringify(INITIAL_MESSAGE)} })`,
      );
      assert.equal(added.ok, true, added.ok ? "" : added.message);
      const taskId = /T-\d+/.exec(added.stdout)[0];

      await until("run 1 started", () => worker.started(1));
      await app1.waitTaskStatus(taskId, "running");

      const boardProgressLabel = await until("board progress bar", () =>
        app1.js(`(() => {
          const bar = document.querySelector('[role="progressbar"][aria-label="Board progress"]');
          return bar ? bar.getAttribute("aria-valuetext") : null;
        })()`),
      );
      assert.match(boardProgressLabel, /running/);

      const initialProgress = await until("indeterminate task progress bar", () =>
        app1.js(`(() => {
          const bar = document.querySelector('[role="progressbar"][aria-label=${JSON.stringify(`Progress for ${taskId}`)}]');
          if (!bar) return null;
          return {
            now: bar.getAttribute("aria-valuenow"),
            max: bar.getAttribute("aria-valuemax"),
            text: bar.getAttribute("aria-valuetext"),
          };
        })()`),
      );
      assert.equal(initialProgress.now, null, "no percentage before a progress report");
      assert.equal(initialProgress.max, null, "no max before a progress report");

      worker.progress(1);
      const reported = await until("reported progress step", () =>
        app1.js(`(() => {
          const bar = document.querySelector('[role="progressbar"][aria-label=${JSON.stringify(`Progress for ${taskId}`)}]');
          if (!bar) return null;
          const text = bar.getAttribute("aria-valuetext") || "";
          if (!text.includes("Step 2 of 5: writing the checks")) return null;
          return {
            now: bar.getAttribute("aria-valuenow"),
            max: bar.getAttribute("aria-valuemax"),
            text,
          };
        })()`),
      );
      assert.equal(reported.now, "1", "step 2 of 5 means 1 of 5 parts done while running");
      assert.equal(reported.max, "5");
      const agentCardText = await app1.js(`${byKey("agent-codex")}?.textContent ?? ""`);
      assert.ok(agentCardText.includes("Step 2 of 5: writing the checks"), `expected step on agent card: ${agentCardText}`);

      await app1.clickKey("agent-codex");
      await until("reported step in task panel", () =>
        app1.js(`(() => {
          const dialog = document.querySelector("dialog[open]");
          return Boolean(dialog && dialog.textContent.includes("Step 2 of 5: writing the checks"));
        })()`),
      );

      worker.finish(1);
      await app1.waitTaskStatus(taskId, "review");
      assert.equal(readFileSync(join(f1.project, "first-pass.txt"), "utf8"), "pass 1\n");

      await app1.clickKey("act-approve");
      await app1.waitTaskStatus(taskId, "done");
      await app1.clickKey("close");
      await until("task panel closed", () => app1.js(`!document.querySelector("dialog[open]")`));

      await app1.clickKey("nav-history");
      const rowText = await until("approved task on History screen", () =>
        app1.js(`${byKey(`history-${taskId}`)}?.textContent ?? null`),
      );
      assert.ok(rowText.includes("Progress and continue check"), `missing title in history row: ${rowText}`);
      assert.ok(rowText.includes(FIRST_RESULT), `missing summary in history row: ${rowText}`);

      await app1.setField("search", "original files");
      await until("History search filters rows", () =>
        app1.js(`Boolean(${byKey(`history-${taskId}`)}) && !${byKey("history-T-0001")}`),
      );
      await app1.setField("search", "");
      await until("History search cleared", () => app1.js(`Boolean(${byKey("history-T-0001")})`));

      await app1.clickKey(`history-continue-${taskId}`);
      await until("Conversation tab open with message box", () =>
        app1.js(`Boolean(${byKey("tab-history")}?.getAttribute("aria-selected") === "true" && ${byKey("next-note")})`),
      );
      await app1.setField("next-note", FOLLOW_UP);
      await app1.clickKey("next-send");

      await until("run 2 started", () => worker.started(2));
      const prompt2 = worker.prompt(2);
      assert.ok(prompt2.includes("# THIS TASK CONTINUES"), "run 2 prompt must have continuation heading");
      assert.ok(prompt2.includes(FIRST_RESULT), "run 2 prompt must include first result");
      assert.ok(prompt2.includes(FOLLOW_UP), "run 2 prompt must include follow-up message");
      assert.ok(prompt2.includes(INITIAL_MESSAGE), "run 2 prompt must include original brief");
      assert.ok(
        prompt2.indexOf(FIRST_RESULT) < prompt2.indexOf(FOLLOW_UP),
        "first result must come before the follow-up message in run 2 prompt",
      );

      worker.progress(2);
      worker.finish(2);
      await app1.waitTaskStatus(taskId, "review");
      assert.equal(readFileSync(join(f1.project, "first-pass.txt"), "utf8"), "pass 1\npass 2\n");

      const turns = await until("Conversation shows both runs and messages", async () => {
        const items = await app1.js(`Array.from(document.querySelectorAll('ol[aria-label="Conversation"] > li'))
          .map((li) => li.textContent.replace(/\\s+/g, " ").trim())`);
        return items.some((t) => t.includes(SECOND_RESULT)) ? items : null;
      });
      const whole = turns.join("\n");
      for (const expected of [INITIAL_MESSAGE, FIRST_RESULT, FOLLOW_UP, SECOND_RESULT, "Run 1", "Run 2"]) {
        assert.equal(countOccurrences(whole, expected), 1, `expected "${expected}" once in Conversation:\n${whole}`);
      }
      const briefIdx = turns.findIndex((t) => t.includes(INITIAL_MESSAGE));
      const run1Idx = turns.findIndex((t) => t.includes("Run 1") && t.includes(FIRST_RESULT));
      const followIdx = turns.findIndex((t) => t.includes(FOLLOW_UP));
      const run2Idx = turns.findIndex((t) => t.includes("Run 2") && t.includes(SECOND_RESULT));
      assert.ok(
        briefIdx >= 0 && briefIdx < run1Idx && run1Idx < followIdx && followIdx < run2Idx,
        `wrong Conversation order (${[briefIdx, run1Idx, followIdx, run2Idx].join(", ")}):\n${whole}`,
      );

      await app1.clickKey("close");
      await until("task panel closed after continuation", () => app1.js(`!document.querySelector("dialog[open]")`));
      await app1.clickKey("nav-team");
    } finally {
      f1.restoreWorker("codex");
    }
  });

  await step("architect terminal in/out, goal paste, and resize", async () => {
    const started = await app1.js("window.nova.architect.start({ cols: 80, rows: 24 })");
    assert.equal(started.status, "running");

    await until("architect ready output", async () => {
      const h = await app1.js("window.nova.architect.history()");
      return h.includes("ARCH_READY");
    });

    await app1.js("window.nova.architect.write('hello-terminal\\r')");
    await until("terminal echo", async () => {
      const h = await app1.js("window.nova.architect.history()");
      return h.includes("ARCH_ECHO:hello-terminal");
    });

    const goalRes = await app1.js("window.nova.architect.sendGoal('ship\\x1b[31m feature\\t1')");
    assert.equal(goalRes.ok, true);
    await until("goal text delivered", async () => {
      const h = await app1.js("window.nova.architect.history()");
      return h.includes("ship[31m feature\t1");
    });
    const rawLog = readFileSync(f1.archLog, "utf8");
    assert.ok(rawLog.includes("\x1b[200~ship[31m feature\t1\x1b[201~"), "expected bracketed paste with ESC stripped");

    // A goal that is too long is refused and the running architect is left alone.
    const tooLong = await app1.js(
      "window.nova.architect.start({ cols: 80, rows: 24 }, 'x'.repeat(70000)).then(() => 'started', (e) => e.message)",
    );
    assert.equal(tooLong, "The goal is too long. Keep it under 65,536 characters.");
    const longSend = await app1.js("window.nova.architect.sendGoal('x'.repeat(70000))");
    assert.equal(longSend.ok, false);
    assert.match(longSend.message, /too long/);
    assert.equal((await app1.js("window.nova.architect.state()")).status, "running");
    assert.match(await app1.js("window.nova.architect.history()"), /ARCH_ECHO:hello-terminal/);

    await app1.js("window.nova.architect.resize(112, 34)");
    await sleep(150);
    await app1.js("window.nova.architect.write('CHECK_SIZE\\r')");
    await until("resized tty size", async () => {
      const h = await app1.js("window.nova.architect.history()");
      return h.includes("TTY_SIZE:34 112");
    });
  });

  await step("nudges wait in the app until they are sent or dismissed", async () => {
    const nudge = (text) =>
      execFileSync(join(f1.engineHome, "bin", "orch"), ["nudge", "architect", text], {
        env: { ...f1.env, ORCH_HOME: f1.engineHome, ORCH_AGENT: "codex" },
      });
    const waiting = (text) =>
      until(`nudge "${text}"`, async () =>
        (await app1.js("window.nova.architect.nudges()")).find((n) => n.text === text),
      );
    const typed = () => readFileSync(f1.archLog, "utf8");

    nudge("!first nudge");
    const first = await waiting("!first nudge");
    assert.equal(first.from, "codex");
    // Longer than the old pause before a nudge was typed on its own.
    await sleep(3500);
    assert.equal(typed().includes("first nudge"), false, "a nudge must not be typed on its own");

    const sent = await app1.js(`window.nova.architect.answerNudge(${first.id}, true)`);
    assert.equal(sent.ok, true, sent.ok ? "" : sent.message);
    await until("nudge delivered", () => typed().includes("\x1b[200~[message from codex] !first nudge\x1b[201~"));

    nudge("second nudge");
    const second = await waiting("second nudge");
    const dropped = await app1.js(`window.nova.architect.answerNudge(${second.id}, false)`);
    assert.equal(dropped.ok, true);
    assert.deepEqual(await app1.js("window.nova.architect.nudges()"), []);
    await sleep(500);
    assert.equal(typed().includes("second nudge"), false, "a dismissed nudge is never typed");
  });

  await step("a crashed page starts again and the architect keeps running", async () => {
    app1.cdp("Page.crash").catch(() => {});
    await until("terminal history after the crash", async () => {
      const list = await (await fetch(`http://127.0.0.1:${app1.port}/json/list`)).json();
      const target = list.find((t) => t.url === "app://nova/index.html");
      if (!target) return false;
      await app1.connect(target.webSocketDebuggerUrl);
      return (await app1.js("window.nova.architect.history()")).includes("ARCH_READY");
    });
    assert.equal((await app1.js("window.nova.architect.state()")).status, "running");

    // Output reaches the new page as it comes, after it has asked for the history.
    await app1.js(
      "window.__seen = ''; window.nova.architect.onData((t) => (window.__seen += t)); window.nova.architect.history()",
    );
    await app1.js("window.nova.architect.write('after-crash\\r')");
    await until("live output after the crash", () => app1.js("window.__seen.includes('ARCH_ECHO:after-crash')"));
  });

  await step("quit cancel keeps window and task running; keep closes window into tray; SIGTERM stops everything", async () => {
    f1.setMode("sleep");
    const added = await app1.js(`window.nova.actions.add({ title: 'Long task', to: 'codex', body: 'Wait' })`);
    assert.equal(added.ok, true);
    const sleepTaskId = /T-\d+/.exec(added.stdout)[0];
    await app1.waitTaskStatus(sleepTaskId, "running");

    const beforeTree = processTree(app1.child.pid);

    // Cancel choice: trigger window close, click Cancel, verify window & task stay alive.
    await quitAnd(app1, "Cancel");
    await sleep(400);
    assert.equal(alive(app1.child.pid), true, "app must stay alive after cancel");
    const stillRunning = await app1.js(`window.nova.board.current()`);
    assert.equal(
      stillRunning.snapshot.tasks.find((t) => t.id === sleepTaskId)?.status,
      "running",
      "task must stay running after cancel",
    );

    // Keep closes into the Mac tray or minimizes the Linux window.
    // The user may think longer than the time the window has to show the question.
    await quitAnd(app1, "Keep running", 3600);
    if (isMac) await until("window closed on keep", () => !app1.isOpen());
    else assert.equal(await app1.js("Boolean(window.nova)"), true, "Linux keeps its window reachable without a tray");
    await sleep(400);
    assert.equal(alive(app1.child.pid), true, "app must stay running after keep");

    // SIGTERM: stops everything quietly with no question, leaves nothing running.
    const fullTree = [...beforeTree, ...processTree(app1.child.pid)];
    app1.child.kill("SIGTERM");
    await until("app1 exit on SIGTERM", () => app1.child.exitCode !== null || app1.child.signalCode !== null);
    await until("no app1 processes left", () => survivors(fullTree).length === 0, 10000);
    await until("no fake CLI processes left", () => f1.trackedCliPids().every((pid) => !alive(pid)), 10000);
  });

  // --- Second run: quit "stop" choice ---
  const f2 = createTempProject("run2");
  const app2 = await launchTestApp(f2);
  await step("quit stop stops team, architect, requeues task, and leaves nothing running", async () => {
    const open = `window.nova.projects.open(${JSON.stringify(f2.project)})`;
    const opened = await app2.js(`Promise.all([${open}, ${open}])`);
    assert.deepEqual(opened.map((r) => r.ok), [true, false], "one open at a time");
    await until("board snapshot", async () => Boolean((await app2.js("window.nova.board.current()"))?.snapshot));
    const ts = await app2.js("window.nova.team.start()");
    assert.equal(ts.status, "running");
    const as = await app2.js("window.nova.architect.start({ cols: 80, rows: 24 })");
    assert.equal(as.status, "running");

    f2.setMode("sleep");
    const added = await app2.js(`window.nova.actions.add({ title: 'Stop task', to: 'codex', body: 'Wait' })`);
    assert.equal(added.ok, true);
    const taskId = /T-\d+/.exec(added.stdout)[0];
    await app2.waitTaskStatus(taskId, "running");

    const procs = processTree(app2.child.pid);
    await quitAnd(app2, "Stop and requeue");

    await until("app2 exit on stop", () => app2.child.exitCode !== null || app2.child.signalCode !== null, 20000);
    await until("no app2 processes left", () => survivors(procs).length === 0, 10000);
    await until("no fake CLI processes left", () => f2.trackedCliPids().every((pid) => !alive(pid)), 10000);

    // Task was requeued when the team stopped.
    const taskJson = JSON.parse(readFileSync(join(f2.engineHome, "state", "tasks", `${taskId}.json`), "utf8"));
    assert.equal(taskJson.status, "queued");
  });

  // --- Third run: a question that stays unanswered ---
  const f3 = createTempProject("run3");
  const app3 = await launchTestApp(f3);
  await step("a second quit leaves an unanswered question to the system dialog", async () => {
    assert.equal((await app3.js(`window.nova.projects.open(${JSON.stringify(f3.project)})`)).ok, true);
    assert.equal((await app3.js("window.nova.team.start()")).status, "running");
    f3.setMode("sleep");
    const added = await app3.js(`window.nova.actions.add({ title: 'Held task', to: 'codex', body: 'Wait' })`);
    assert.equal(added.ok, true);
    await app3.waitTaskStatus(/T-\d+/.exec(added.stdout)[0], "running");

    const question = `Array.from(document.querySelectorAll("dialog[open] button")).find((b) => b.textContent.trim() === "Keep running")`;
    app3.cdp("Browser.close").catch(() => {});
    await until("quit question", () => app3.js(`Boolean(${question})`));
    await sleep(300);
    // A system dialog appears now. It cannot be clicked from here.
    app3.cdp("Browser.close").catch(() => {});
    await sleep(700);
    // The answer from the window no longer counts, so the window stays.
    await app3.js(`void setTimeout(() => ${question}.click(), 20)`);
    await sleep(700);
    assert.equal(app3.isOpen(), true, "the window must stay while the system dialog asks");
    assert.equal(alive(app3.child.pid), true);

    const procs = processTree(app3.child.pid);
    app3.child.kill("SIGTERM");
    await until("app3 exit on SIGTERM", () => app3.child.exitCode !== null || app3.child.signalCode !== null);
    await until("no app3 processes left", () => survivors(procs).length === 0, 10000);
    await until("no fake CLI processes left", () => f3.trackedCliPids().every((pid) => !alive(pid)), 10000);
  });

  // --- Fourth run: saved architect chats across restarts, missing chats, and legacy engine fallback ---
  const f4 = createTempProject("run4");
  const fLegacy = createTempProject("legacy");
  installLegacyEngine(fLegacy.engineHome);
  f4.seedProjects([f4.project, fLegacy.project]);
  const archFakes = architectChatFakes(f4.fakeBin, f4.base, f4.pidFile, f4.archLog);

  let savedChatId = "";
  const app4a = await launchTestApp(f4);
  try {
    await step("start architect chat, save metadata, and quit cleanly", async () => {
      assert.equal((await app4a.js(`window.nova.projects.open(${JSON.stringify(f4.project)})`)).ok, true);
      await until("f4 initial board snapshot", async () => Boolean((await app4a.js("window.nova.board.current()"))?.snapshot));
      await until("goal send ready", () => app4a.js(`Boolean(${byKey("goal-send")} && !${byKey("goal-send")}.disabled)`));

      await app4a.setField("goal", "Plan the release");
      await app4a.clickKey("goal-send");

      await until("architect started for new chat", async () => {
        const state = await app4a.js("window.nova.architect.state()");
        const h = await app4a.js("window.nova.architect.history()");
        return state?.status === "running" && h.includes("ARCH_READY");
      });

      const saved = await until("saved chat in snapshot", async () => {
        const board = await app4a.js("window.nova.board.current()");
        return board?.snapshot?.architect?.chats?.find((c) => c.title === "Plan the release") ?? null;
      });
      savedChatId = saved.id;
      assert.equal(saved.provider, "claude");

      const startCall = archFakes.calls().at(-1);
      assert.ok(startCall && startCall.cli === "claude", "expected claude architect start");
      assert.equal(startCall.argv[startCall.argv.indexOf("--session-id") + 1], savedChatId);

      await app4a.clickKey("nav-history");
      await app4a.clickKey("history-show-chats");
      await until("saved chat row in History", () => app4a.js(`Boolean(${byKey(`chat-continue-${savedChatId}`)})`));
    });
  } finally {
    const procs4a = processTree(app4a.child.pid);
    app4a.child.kill("SIGTERM");
    await until("app4a exit on SIGTERM", () => app4a.child.exitCode !== null || app4a.child.signalCode !== null);
    await until("no app4a processes left", () => survivors(procs4a).length === 0, 10000);
    await until("no f4 CLI processes left after quit", () => f4.trackedCliPids().every((pid) => !alive(pid)), 10000);
  }

  const app4b = await launchTestApp(f4);
  try {
    await step("reopen app, Continue last chat passes same id, and gone chats start nothing by themselves", async () => {
      await app4b.clickKey(`recent-${f4.project}`);
      await until("f4 reopened", async () => (await app4b.js("window.nova.projects.current()"))?.path === f4.project);
      await until("Continue last chat button ready", () =>
        app4b.js(`(() => {
          const btn = ${byKey("arch-start")};
          return Boolean(btn && !btn.disabled && btn.textContent.trim() === "Continue last chat");
        })()`),
      );

      const callsBeforeResume = archFakes.calls().length;
      await app4b.clickKey("arch-start");
      await until("resumed chat running with same id", async () => {
        const state = await app4b.js("window.nova.architect.state()");
        const h = await app4b.js("window.nova.architect.history()");
        return state?.status === "running" && state.chat === savedChatId && h.includes(`ARCH_RESUMED:${savedChatId}`);
      });
      const resumeCall = archFakes.calls().at(-1);
      assert.equal(archFakes.calls().length, callsBeforeResume + 1);
      assert.equal(resumeCall.cli, "claude");
      assert.equal(resumeCall.argv[resumeCall.argv.indexOf("--resume") + 1], savedChatId);
      assert.equal(resumeCall.argv.includes("--session-id"), false, "resume must not start a new session id");
      assert.equal(resumeCall.argv.includes("--last"), false, "resume must never pass --last");
      assert.equal(resumeCall.argv.includes("--continue"), false, "resume must never pass --continue");

      await app4b.js("window.nova.architect.stop()");
      await until("architect stopped", async () => (await app4b.js("window.nova.architect.state()"))?.status === "off");

      // A saved chat whose CLI exits with an error shows the message and starts nothing by itself.
      archFakes.markGone(savedChatId);
      const callsBeforeGone = archFakes.calls().length;
      await until("Continue last chat ready for gone check", () =>
        app4b.js(`(() => {
          const btn = ${byKey("arch-start")};
          return Boolean(btn && !btn.disabled && btn.textContent.trim() === "Continue last chat");
        })()`),
      );
      await app4b.clickKey("arch-start");
      await until("gone claude chat ends with reopenFailed", async () => {
        if (archFakes.calls().length !== callsBeforeGone + 1) return false;
        const state = await app4b.js("window.nova.architect.state()");
        return state?.status === "ended" && state.reopenFailed === true;
      });
      const goneStatus = await until("gone chat message shown", () =>
        app4b.js(`Array.from(document.querySelectorAll('[role="status"]'))
          .map((el) => el.textContent.replace(/\\s+/g, " ").trim())
          .find((text) => text.includes("This chat could not be reopened.")) || null`),
      );
      assert.match(goneStatus, /The command line may have deleted it/);
      assert.equal(
        await app4b.js(`${byKey("arch-start")}?.textContent?.trim()`),
        "New chat",
        "must offer New chat instead of retrying the gone chat",
      );
      assert.equal(archFakes.calls().length, callsBeforeGone + 1, "must not start a new chat by itself");

      // A CLI that only warns conversation not found and tries to stay open is stopped right away.
      execFileSync(
        join(f4.engineHome, "bin", "orch"),
        ["architect-chat", "save", "--provider=gemini", "--id=gone-gemini-chat", "--title=Old gemini chat"],
        { env: { ...f4.env, ORCH_HOME: f4.engineHome } },
      );
      archFakes.markGone("gone-gemini-chat");
      await until("gemini chat in snapshot", async () => {
        const board = await app4b.js("window.nova.board.current()");
        return board?.snapshot?.architect?.chats?.some((c) => c.id === "gone-gemini-chat");
      });

      const callsBeforeWarn = archFakes.calls().length;
      await app4b.clickKey("nav-history");
      await app4b.clickKey("history-show-chats");
      await app4b.clickKey("chat-continue-gone-gemini-chat");
      await until("warn-only gone chat stopped immediately", async () => {
        if (archFakes.calls().length !== callsBeforeWarn + 1) return false;
        const state = await app4b.js("window.nova.architect.state()");
        return state?.status === "ended" && state.reopenFailed === true;
      });
      await until("warn-only gone chat message shown", () =>
        app4b.js(`Array.from(document.querySelectorAll('[role="status"]'))
          .some((el) => el.textContent.includes("This chat could not be reopened."))`),
      );
      await until("no f4 CLI processes left after warn-only stop", () => f4.trackedCliPids().every((pid) => !alive(pid)), 10000);
      assert.equal(archFakes.calls().length, callsBeforeWarn + 1, "warn-only CLI must not be left running or restarted");

      // Removing a chat from the list keeps future attempts from spawning a CLI.
      await app4b.clickKey("nav-history");
      await app4b.clickKey("history-show-chats");
      await app4b.clickKey("chat-remove-gone-gemini-chat");
      await until("removed chat gone from snapshot", async () => {
        const board = await app4b.js("window.nova.board.current()");
        return !board?.snapshot?.architect?.chats?.some((c) => c.id === "gone-gemini-chat");
      });
      const callsBeforeRemoved = archFakes.calls().length;
      const refused = await app4b.js(`window.nova.architect.start({ cols: 80, rows: 24 }, undefined, "gone-gemini-chat")`);
      assert.equal(refused.status, "failed");
      assert.equal(refused.reopenFailed, true);
      assert.equal(archFakes.calls().length, callsBeforeRemoved, "unknown chat id must not spawn a CLI");
    });

    await step("legacy engine without continue falls back to reject and hides saved chats", async () => {
      assert.equal((await app4b.js("window.nova.projects.close()")).ok, true);
      assert.equal((await app4b.js(`window.nova.projects.open(${JSON.stringify(fLegacy.project)})`)).ok, true);
      const legacySnap = await until("legacy board snapshot", async () => (await app4b.js("window.nova.board.current()"))?.snapshot ?? null);
      assert.equal("chats" in legacySnap.architect, false, "legacy engine snapshot must not expose architect.chats");
      await until("Start architect on legacy engine", () =>
        app4b.js(`(() => {
          const btn = ${byKey("arch-start")};
          return Boolean(btn && btn.textContent.trim() === "Start architect");
        })()`),
      );

      const legacyAdd = await app4b.js(
        `window.nova.actions.add({ title: 'Legacy fallback task', to: 'codex', body: ${JSON.stringify(INITIAL_MESSAGE)} })`,
      );
      assert.equal(legacyAdd.ok, true, legacyAdd.ok ? "" : legacyAdd.message);
      const legacyId = /T-\d+/.exec(legacyAdd.stdout)[0];
      assert.equal((await app4b.js(`window.nova.actions.approve(${JSON.stringify(legacyId)}, 'queued')`)).ok, true);
      await app4b.waitTaskStatus(legacyId, "done");

      await app4b.clickKey("nav-history");
      await until("legacy task on History screen", () => app4b.js(`Boolean(${byKey(`history-${legacyId}`)})`));
      assert.equal(await app4b.js(`Boolean(${byKey("history-show-chats")})`), false, "legacy engine must hide Architect chats toggle");

      await app4b.clickKey(`history-continue-${legacyId}`);
      await until("legacy Conversation composer open", () => app4b.js(`Boolean(${byKey("next-note")})`));
      await app4b.setField("next-note", FOLLOW_UP);
      await app4b.clickKey("next-send");
      const continuedTask = await app4b.waitTaskStatus(legacyId, "queued");
      assert.equal(continuedTask.notes.at(-1)?.text, `CHANGES REQUESTED: ${FOLLOW_UP}`);
      const legacyTurns = await until("legacy Conversation shows follow-up", async () => {
        const items = await app4b.js(`Array.from(document.querySelectorAll('ol[aria-label="Conversation"] > li'))
          .map((li) => li.textContent.replace(/\\s+/g, " ").trim())`);
        return items.some((t) => t.includes(FOLLOW_UP)) ? items : null;
      });
      const legacyWhole = legacyTurns.join("\n");
      assert.equal(countOccurrences(legacyWhole, INITIAL_MESSAGE), 1);
      assert.equal(countOccurrences(legacyWhole, FOLLOW_UP), 1);
    });
  } finally {
    const procs4b = processTree(app4b.child.pid);
    app4b.child.kill("SIGTERM");
    await until("app4b exit on SIGTERM", () => app4b.child.exitCode !== null || app4b.child.signalCode !== null);
    await until("no app4b processes left", () => survivors(procs4b).length === 0, 10000);
    await until("no f4 CLI processes left", () => f4.trackedCliPids().every((pid) => !alive(pid)), 10000);
  }

  // --- Release build checks ---
  await step("release build refuses --remote-debugging-port", async () => {
    const data = join(tmp, "release-debug");
    mkdirSync(data, { recursive: true });
    const child = spawn(RELEASE_BIN, ["--remote-debugging-port=0", `--user-data-dir=${data}`], {
      env: { ...f1.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    ownPids.add(child.pid);
    const stderr = [];
    child.stderr.on("data", (c) => stderr.push(c.toString("utf8")));
    const code = await new Promise((resolve) => child.once("exit", (c) => resolve(c)));
    assert.notEqual(code, 0, "release build must refuse --remote-debugging-port");
    assert.match(stderr.join(""), /release builds do not allow remote debugging flags/, "must reject intentionally, not crash");
    assert.equal(existsSync(join(data, "DevToolsActivePort")), false, "must not open DevToolsActivePort");
  });

  await step("release build starts and stops cleanly on SIGTERM", async () => {
    const data = join(tmp, "release-run");
    mkdirSync(data, { recursive: true });
    const child = spawn(RELEASE_BIN, [`--user-data-dir=${data}`], {
      env: { ...f1.env },
      stdio: "ignore",
    });
    ownPids.add(child.pid);
    await sleep(1500);
    assert.equal(child.exitCode, null, "release build should stay running until stopped");
    const procs = processTree(child.pid);
    child.kill("SIGTERM");
    await until("release exit on SIGTERM", () => child.exitCode !== null || child.signalCode !== null, 10000);
    await until("no release processes left", () => survivors(procs).length === 0, 10000);
  });

  console.log("ALL APP CHECKS PASSED");
} finally {
  for (const pid of ownPids) {
    if (alive(pid)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already exited.
      }
    }
  }
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
