// Records the real terminal version in a throwaway project, paced by the voice.
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { clock, file, REPO, sandbox, sleep } from "./sandbox.mjs";
import { LEAD } from "./voice.mjs";

const COLS = 150;
const ROWS = 42;
let box;

const tmux = (...args) => spawnSync(path.join(box.stubs, "tmux"), args, { env: box.env, encoding: "utf8" }).stdout ?? "";

function panes() {
  const format = "#{@orch_role}|#{pane_id}|#{pane_left}|#{pane_top}|#{pane_width}|#{pane_height}|#{pane_active}";
  const out = {};
  for (const line of tmux("list-panes", "-a", "-F", format).trim().split("\n")) {
    const [role, id, x, y, w, h, active] = line.split("|");
    if (role) out[role] = { id, x: +x, y: +y, w: +w, h: +h, active: active === "1" };
  }
  return out;
}

async function until(what, test, seconds = 30) {
  for (let i = 0; i < seconds * 10; i++) {
    if (test()) return;
    await sleep(0.1);
  }
  const screens = Object.entries(panes()).map(([role, pane]) => `--- ${role}\n${tmux("capture-pane", "-p", "-t", pane.id)}`);
  throw new Error(`timed out waiting for ${what}\n${screens.join("\n")}`);
}

const sees = (role, text) => () => {
  const pane = panes()[role];
  return !!pane && tmux("capture-pane", "-p", "-t", pane.id).includes(text);
};

const status = (id) => () => {
  try {
    return JSON.parse(readFileSync(path.join(box.install, "state/tasks", `${id.split(":")[0]}.json`), "utf8")).status === id.split(":")[1];
  } catch {
    return false;
  }
};

async function story(term, cast, clips) {
  const { now, cut } = clock();
  term.onData((data) => cast.output.push([now(), data]));
  const mark = (event) => cast.events.push({ t: now(), ...event });
  // a caption waits until the line before it has been heard
  let quietAt = 0;
  const heard = () => sleep(Math.max(0, quietAt - now()));
  async function say(caption, extra) {
    await heard();
    if (!clips[caption]) throw new Error(`no spoken line for: ${caption}`);
    mark({ caption, ...extra });
    quietAt = now() + LEAD + clips[caption].seconds + 0.4;
  }

  async function press(caps, bytes, after = 0.6) {
    mark({ keys: caps });
    await sleep(0.35);
    term.write(bytes);
    await sleep(after);
  }
  async function type(text, gap = 0.05) {
    for (const char of text) {
      term.write(char);
      await sleep(gap);
    }
  }
  // tmux picks the neighbour it used last, so keep going until the right pane has the focus
  async function focus(role, caps, arrows) {
    for (const arrow of arrows) {
      await press(caps[arrow], `\x02${arrow}`, 0.5);
      if (panes()[role].active) return;
    }
    throw new Error(`could not focus ${role}`);
  }
  const UP = "\x1b[A", DOWN = "\x1b[B", RIGHT = "\x1b[C";
  const ARROWS = { [UP]: ["Ctrl-b", "↑"], [DOWN]: ["Ctrl-b", "↓"], [RIGHT]: ["Ctrl-b", "→"] };

  await say("One command starts the team, with your goal.");
  await sleep(0.6);
  await type('nova-agents "Add gift cards to the shop"', 0.045);
  await sleep(0.5);
  await press(["Enter"], "\r", 0);
  await until("the dashboard", sees("dashboard", "NOVA AGENTS"));
  await until("the workers", sees("sonnet", "waiting for tasks"));
  await until("the architect", sees("architect", "Waiting to plan"));
  tmux("send-keys", "-t", panes().shell.id, "clear; git log --oneline; ls", "Enter");
  await sleep(0.8);

  const all = panes();
  const around = (...list) => {
    const x = Math.min(...list.map((p) => p.x)), y = Math.min(...list.map((p) => p.y)) - 1;
    return { x, y, w: Math.max(...list.map((p) => p.x + p.w)) - x, h: Math.max(...list.map((p) => p.y + p.h)) - y };
  };
  const tour = [
    ["Left: the architect. It plans your goal and checks the work.", around(all.architect)],
    ["Top right: the dashboard. Every task and agent, live.", around(all.dashboard)],
    ["Three workers. Each takes its tasks from the board.", around(all.codex, all.gemini, all.sonnet)],
    ["Bottom: your own shell, for tests and orch commands.", around(all.shell)],
  ];
  for (const [caption, rect] of tour) {
    await say(caption, { box: rect });
    await sleep(2.5);
  }
  await heard();
  mark({ box: null });

  await say("The architect splits the goal into tasks.");
  box.openGate("plan");
  await until("four tasks", status("T-0004:queued"));
  await sleep(1.4);
  await say("Workers run at the same time. One task waits for another.");
  await until("three running", () => ["T-0001", "T-0002", "T-0003"].every((id) => status(`${id}:running`)()));
  await sleep(2.2);
  await sleep(1.6);

  box.openGate("T-0001");
  await until("review of T-0001", status("T-0001:review"));
  await say("A task is ready for review. Go to the dashboard and zoom it.");
  await sleep(1.2);
  await focus("dashboard", ARROWS, [RIGHT, UP, UP]);
  await press(["Ctrl-b", "z"], "\x02z", 1.2);
  await press(["3"], "3", 1.0);
  await say("Press Enter to read what the worker did.");
  await press(["Enter"], "\r", 2.9);
  await say('Press "a" to approve it.');
  await sleep(1.5);
  await press(["a"], "a", 1.0);
  await until("T-0001 done", status("T-0001:done"));
  await until("T-0004 to start", status("T-0004:running"));
  await say("Approved. The task that was waiting starts by itself.");
  await press(["2"], "2", 1.8);
  for (const gate of ["T-0002", "T-0003", "T-0004"]) box.openGate(gate);

  await until("all runs to end", () => ["T-0002", "T-0003", "T-0004"].every((id) => status(`${id}:review`)()));
  await say("Press s for time spent. Agents working side by side add up.");
  await press(["s"], "s", 0.2);
  mark({ box: { x: 0, y: 0, w: 80, h: 13 } });
  await sleep(3.8);
  await heard();
  mark({ box: null });
  await press(["Esc"], "\x1b", 0.3);

  await say('"orch reset --yes" starts again from zero.');
  await press(["Ctrl-b", "z"], "\x02z", 0.6);
  await focus("shell", ARROWS, [DOWN, DOWN, DOWN]);
  term.write("\x0c");
  await sleep(0.4);
  await type("orch reset --yes", 0.055);
  await sleep(0.7);
  await press(["Enter"], "\r", 0);
  // after a reset the agents show as offline until their next heartbeat
  await cut(async () => {
    await until("the archive", sees("shell", "archived to"));
    await until("the agents to report again", () => ["codex", "gemini", "sonnet"].every((name) => {
      try {
        return JSON.parse(readFileSync(path.join(box.install, "state/agents", `${name}.json`), "utf8")).status === "idle";
      } catch {
        return false;
      }
    }), 45);
    await sleep(1.5);
  });
  await say("Nothing is deleted. The old board is kept in an archive.");
  await sleep(3.4);
  await heard();
  cast.length = now();
}

export async function recordTerminal(clips) {
  box = sandbox({ ORCH_SESSION: "shop-demo", ORCH_POLL: "1" });
  let term;
  // start.sh only signals workers whose command line holds this sandbox's path
  box.beforeClose(() => {
    spawnSync("/bin/bash", [path.join(box.install, "start.sh"), "kill"], { env: box.env, cwd: box.project, stdio: "ignore", timeout: 30000 });
    term?.kill();
  });
  const cast = { cols: COLS, rows: ROWS, output: [], events: [] };
  try {
    // without this file bin/worker prints an error on every poll
    file(path.join(box.install, "settings.json"), "{}\n");
    const pty = path.join(box.box, ".deps/node-pty");
    cpSync(path.join(REPO, "desktop/node_modules/node-pty"), pty, { recursive: true });
    chmodSync(path.join(pty, `prebuilds/darwin-${process.arch}/spawn-helper`), 0o755);
    const { spawn } = createRequire(import.meta.url)(pty);
    term = spawn("/bin/bash", ["--noprofile", "--rcfile", box.rc, "-i"], { name: "xterm-256color", cols: COLS, rows: ROWS, cwd: box.project, env: box.env });
    await story(term, cast, clips);
  } finally {
    box.close();
  }
  return cast;
}
