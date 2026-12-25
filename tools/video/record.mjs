// Records the real terminal version in a throwaway project, paced by the voice, then renders the video.
// Run: node tools/video/record.mjs [--cast file.json]
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { LEAD, render } from "./render.mjs";
import { makeClips } from "./voice.mjs";

const HERE = import.meta.dirname;
const REPO = path.resolve(HERE, "../..");
const COLS = 150;
const ROWS = 42;
const sleep = (seconds) => new Promise((done) => setTimeout(done, seconds * 1000));

const box = realpathSync(mkdtempSync("/tmp/demo-"));
const project = path.join(box, "shop");
const install = path.join(project, ".orchestra");
const stubs = path.join(box, ".stubs");
const gates = path.join(box, ".gates");
const socket = path.join(box, ".tmux", "sock");
const conf = path.join(box, ".tmux.conf");
const rc = path.join(box, ".bashrc");

const found = (name) => execFileSync("/usr/bin/which", [name], { encoding: "utf8" }).trim();
const realTmux = found("tmux");
const realPython = found("python3");

// Built from nothing: no ORCH_*, TMUX or agent variables from the caller get in.
const env = {
  HOME: box,
  USER: "demo",
  LOGNAME: "demo",
  SHELL: "/bin/bash",
  PATH: [stubs, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
  TMUX_TMPDIR: path.join(box, ".tmux"),
  TERM: "xterm-256color",
  LANG: "en_US.UTF-8",
  LC_CTYPE: "en_US.UTF-8",
  BASH_SILENCE_DEPRECATION_WARNING: "1",
  PYTHONDONTWRITEBYTECODE: "1",
  ORCH_SESSION: "shop-demo",
  ORCH_POLL: "1",
};

function file(target, text, mode) {
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text);
  if (mode) chmodSync(target, mode);
}

function setUp() {
  for (const dir of [stubs, gates, path.dirname(socket)]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const name of ["claude", "codex", "agy"]) {
    copyFileSync(path.join(HERE, "standin.py"), path.join(stubs, name));
    chmodSync(path.join(stubs, name), 0o755);
  }
  symlinkSync(realPython, path.join(stubs, "python3"));
  // Every tmux call goes to our own socket, so the caller's tmux server is never touched.
  file(path.join(stubs, "tmux"), `#!/bin/sh\nexec '${realTmux}' -S '${socket}' -f '${conf}' "$@"\n`, 0o755);
  file(conf, [
    `set -g default-shell /bin/bash`,
    `set -g default-command "/bin/bash --noprofile --rcfile ${rc}"`,
    `set -g default-terminal screen-256color`,
    `set -sg escape-time 10`,
    "",
  ].join("\n"));
  file(rc, [
    `PS1='\\[\\e[1;32m\\]demo@shop\\[\\e[0m\\]:\\[\\e[1;34m\\]\\w\\[\\e[0m\\]$ '`,
    `HISTFILE=/dev/null`,
    `export PATH='${env.PATH}'`,
    "",
  ].join("\n"));

  file(path.join(project, "shop/models.py"), "class Product:\n    def __init__(self, name, cents):\n        self.name, self.cents = name, cents\n");
  file(path.join(project, "shop/checkout.py"), "def total(cart):\n    return sum(cart)\n");
  file(path.join(project, "templates/base.html"), "<title>Shop</title>\n");
  const git = (...args) => execFileSync("/usr/bin/git", args, { cwd: project, env, stdio: "ignore" });
  git("init", "-q");
  git("config", "user.name", "demo");
  git("config", "user.email", "demo@example.com");
  git("add", ".");
  git("commit", "-qm", "Start the shop");

  for (const part of ["bin", "dash", "claude", "prompts", "config.sh", "start.sh", "dashboard.py"]) {
    cpSync(path.join(REPO, part), path.join(install, part), {
      recursive: true,
      filter: (source) => !source.includes("__pycache__"),
    });
  }
  // without this file bin/worker prints an error on every poll
  file(path.join(install, "settings.json"), "{}\n");
  file(path.join(project, ".git/info/exclude"), ".orchestra/\n");
  symlinkSync(path.join(install, "start.sh"), path.join(stubs, "nova-agents"));
  symlinkSync(path.join(install, "bin/orch"), path.join(stubs, "orch"));

  for (const name of ["claude", "codex", "agy", "tmux"]) {
    const hit = spawnSync("/bin/bash", ["-c", `command -v ${name}`], { env, encoding: "utf8" }).stdout.trim();
    if (hit !== path.join(stubs, name)) throw new Error(`${name} does not resolve to the stand-in: ${hit}`);
  }

  const pty = path.join(box, ".deps/node-pty");
  cpSync(path.join(REPO, "desktop/node_modules/node-pty"), pty, { recursive: true });
  chmodSync(path.join(pty, `prebuilds/darwin-${process.arch}/spawn-helper`), 0o755);
  return createRequire(import.meta.url)(pty);
}

const tmux = (...args) => spawnSync(path.join(stubs, "tmux"), args, { env, encoding: "utf8" }).stdout ?? "";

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
    return JSON.parse(readFileSync(path.join(install, "state/tasks", `${id.split(":")[0]}.json`), "utf8")).status === id.split(":")[1];
  } catch {
    return false;
  }
};

const open = (gate) => writeFileSync(path.join(gates, gate), "");

async function story(term, cast, clips) {
  const start = Date.now();
  // the video's clock: it stands still while a long wait is cut out
  let skipped = 0, frozen = null;
  const real = () => (Date.now() - start) / 1000;
  const now = () => frozen ?? real() - skipped;
  async function cut(wait) {
    frozen = now();
    await wait();
    skipped = real() - frozen;
    frozen = null;
  }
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
    ["Bottom: your own shell, for git, tests and orch commands.", around(all.shell)],
  ];
  for (const [caption, rect] of tour) {
    await say(caption, { box: rect });
    await sleep(2.5);
  }
  await heard();
  mark({ box: null });

  await say("The architect splits the goal into tasks.");
  open("plan");
  await until("four tasks", status("T-0004:queued"));
  await sleep(1.4);
  await say("Workers run at the same time. One task waits for another.");
  await until("three running", () => ["T-0001", "T-0002", "T-0003"].every((id) => status(`${id}:running`)()));
  await sleep(2.2);
  mark({ poster: true });
  await sleep(1.6);

  open("T-0001");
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
  await press(["2"], "2", 2.6);

  open("T-0003");
  await until("review of T-0003", status("T-0003:review"));
  await say('Not right yet? Press "r" and say what to change.');
  await press(["3"], "3", 1.4);
  await press(["r"], "r", 0.8);
  await type("Show the balance on the page too", 0.05);
  await sleep(1.0);
  await press(["Enter"], "\r", 0.8);
  await say("It goes back to the worker, with your note.");
  await press(["2"], "2", 2.6);
  for (const gate of ["T-0002", "T-0003.2", "T-0004"]) open(gate);

  await say("Press M to change which model an agent uses.");
  await press(["M"], "M", 1.2);
  mark({ keys: ["↓", "↓", "↓", "→", "→"] });
  for (const key of [DOWN, DOWN, DOWN, RIGHT, RIGHT]) {
    await sleep(0.28);
    term.write(key);
  }
  await sleep(0.7);
  await say("Pick a cell, type the model, save with Ctrl-S.");
  await press(["Enter"], "\r", 0.9);
  await type("opus", 0.16);
  await sleep(0.8);
  await press(["Ctrl-S"], "\x13", 1.8);
  await press(["Esc"], "\x1b", 0.3);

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
        return JSON.parse(readFileSync(path.join(install, "state/agents", `${name}.json`), "utf8")).status === "idle";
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

let term;
let cleaned = false;

function cleanUp() {
  if (cleaned) return;
  cleaned = true;
  if (!box.startsWith("/private/tmp/demo-")) throw new Error(`unexpected sandbox ${box}`);
  // start.sh only signals workers whose command line holds this sandbox's path
  if (existsSync(path.join(install, "start.sh"))) spawnSync("/bin/bash", [path.join(install, "start.sh"), "kill"], { env, cwd: project, stdio: "ignore", timeout: 30000 });
  if (existsSync(socket)) spawnSync(realTmux, ["-S", socket, "kill-server"], { env, stdio: "ignore" });
  try {
    term?.kill();
  } catch {}
  const leftovers = () => spawnSync("/usr/bin/pgrep", ["-f", box], { encoding: "utf8" }).stdout.split("\n").filter(Boolean).map(Number);
  for (const signal of ["SIGTERM", "SIGKILL"]) {
    spawnSync("/bin/sleep", ["1"]);
    for (const pid of leftovers()) {
      try {
        process.kill(pid, signal);
      } catch {}
    }
  }
  spawnSync("/bin/sleep", ["0.5"]);
  const left = leftovers();
  console.log(left.length ? `still running: ${left.join(" ")}` : "sandbox closed, nothing left running");
  rmSync(box, { recursive: true, force: true });
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    cleanUp();
    process.exit(1);
  });
}

const flag = process.argv.indexOf("--cast");
const castFile = flag > 0 ? path.resolve(process.argv[flag + 1]) : null;
const cast = { cols: COLS, rows: ROWS, output: [], events: [] };
const sound = mkdtempSync(path.join(tmpdir(), "nova-voice-"));
process.on("exit", () => rmSync(sound, { recursive: true, force: true }));
let clips;

try {
  clips = await makeClips(sound);
  const pty = setUp();
  term = pty.spawn("/bin/bash", ["--noprofile", "--rcfile", rc, "-i"], { name: "xterm-256color", cols: COLS, rows: ROWS, cwd: project, env });
  await story(term, cast, clips);
} finally {
  cleanUp();
}
if (castFile) writeFileSync(castFile, JSON.stringify(cast));
console.log(`recorded ${cast.length.toFixed(1)} s${castFile ? ` to ${castFile}` : ""}`);
await render(cast, path.join(REPO, "docs"), clips);
