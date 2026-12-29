// Records the real desktop app in a throwaway project: real mouse and key events over the debugging port.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { clock, ease, file, isPrivate, REPO, sandbox, sleep } from "./sandbox.mjs";
import { LEAD } from "./voice.mjs";

const APP = process.env.NOVA_APP || path.join(REPO, `desktop/out/test/Nova Agents-darwin-${process.arch}/Nova Agents.app`);
// drawn at 1.5x in the video, so the small text stays readable
export const WIDTH = 1280;
export const HEIGHT = 645;
const FRAME = 0.05;

// every piece of text the window shows or holds
const SCREEN_TEXT = `window.nova.architect.history().then((terminal) => [
  terminal,
  document.body.innerText,
  ...[...document.querySelectorAll("input, textarea, select")].map((e) => e.value),
  ...[...document.querySelectorAll("[title], [aria-label], [placeholder]")].map((e) =>
    [e.title, e.getAttribute("aria-label"), e.placeholder].join(" ")),
].join("\\n"))`;

async function until(what, test, seconds = 30) {
  let problem = "";
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(0.05)) {
    try {
      const value = await test();
      if (value) return value;
    } catch (error) {
      problem = `: ${error.message}`;
    }
  }
  throw new Error(`timed out waiting for ${what}${problem}`);
}

async function launch(box) {
  const binary = path.join(APP, "Contents/MacOS/Nova Agents");
  if (!existsSync(binary)) throw new Error(`no test build of the app at ${APP} (set NOVA_APP)`);
  const data = path.join(box.box, "userdata");
  file(path.join(data, "projects.json"), JSON.stringify({ projects: [{ path: box.project, opened: Date.now() }] }));
  let errors = "";
  const child = spawn(binary, [
    "--remote-debugging-port=0", `--user-data-dir=${data}`, "--use-mock-keychain",
    // keep drawing when another window is in front
    "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling",
  ], { env: box.env, stdio: ["ignore", "ignore", "pipe"] });
  child.stderr.on("data", (chunk) => (errors = (errors + chunk).slice(-4000)));
  const exited = new Promise((done) => child.once("exit", done));
  box.beforeClose(() => child.kill("SIGTERM"));
  const quit = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await Promise.race([exited, sleep(20)]);
  };
  try {
    const portFile = path.join(data, "DevToolsActivePort");
    const port = await until("the debugging port (is this the test build?)", () => {
      if (child.exitCode !== null) throw new Error(errors);
      return existsSync(portFile) && Number(readFileSync(portFile, "utf8").split("\n")[0]);
    });
    const page = await until("the window", async () =>
      (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.url === "app://nova/index.html"));
    const socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((done, failed) => {
      socket.onopen = done;
      socket.onerror = failed;
    });
    const waiting = new Map();
    const listeners = new Map();
    let id = 0;
    socket.onmessage = ({ data }) => {
      const reply = JSON.parse(data);
      if (reply.method) return listeners.get(reply.method)?.(reply.params);
      const slot = waiting.get(reply.id);
      if (!slot) return;
      waiting.delete(reply.id);
      reply.error ? slot.failed(new Error(reply.error.message)) : slot.done(reply.result);
    };
    const send = (method, params = {}) => new Promise((done, failed) => {
      const timer = setTimeout(() => failed(new Error(`no answer to ${method}`)), 15000);
      waiting.set(++id, {
        done: (value) => (clearTimeout(timer), done(value)),
        failed: (error) => (clearTimeout(timer), failed(error)),
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
    const js = async (expression) => {
      const out = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description ?? out.exceptionDetails.text);
      return out.result.value;
    };
    await until("the page to load", () => js(`document.readyState === "complete" && !!window.nova`));
    return { send, js, on: (method, listener) => listeners.set(method, listener), quit };
  } catch (error) {
    await quit();
    throw error;
  }
}

// What a person does with the app: look, point, click, type and drag.
function person({ send, js, on }, time, cast) {
  const mark = (event) => cast.events.push({ t: time.now(), ...event });
  const q = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
  let pointer = { x: 760, y: 560 };

  const rect = (element) => js(`(() => {
    const r = ${element}?.getBoundingClientRect();
    return r && r.width ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
  })()`);
  // where it is once it has stopped sliding in
  const settled = async (element) => {
    let last = "";
    return until(element, async () => {
      const now = await rect(element);
      const same = now && JSON.stringify(now) === last;
      last = JSON.stringify(now);
      if (!same) await sleep(0.1);
      return same && now;
    });
  };

  const mouse = (type, x, y, more = {}) => send("Input.dispatchMouseEvent", { type, x, y, button: "none", buttons: 0, ...more });

  async function move(to, { seconds, send: step } = {}) {
    const from = pointer;
    const dur = seconds ?? Math.min(0.7, 0.25 + Math.hypot(to.x - from.x, to.y - from.y) / 1900);
    const start = time.now();
    mark({ move: { from, to, dur } });
    const at = (k) => ({ x: from.x + (to.x - from.x) * ease(k), y: from.y + (to.y - from.y) * ease(k) });
    const dispatch = step ?? ((p) => mouse("mouseMoved", p.x, p.y));
    for (let k = 0; k < 1; k = (time.now() - start) / dur) {
      await dispatch(at(k));
      await sleep(0.016);
    }
    await dispatch(to);
    pointer = to;
  }

  async function pointAt(element, [fx, fy] = [0.5, 0.5]) {
    const r = await settled(element);
    const to = { x: r.x + r.w * fx, y: r.y + r.h * fy };
    await move(to);
    const hit = await js(`(() => {
      const want = ${element}, got = document.elementFromPoint(${to.x}, ${to.y});
      return !!got && want.contains(got);
    })()`);
    if (!hit) throw new Error(`something covers ${element}`);
    return r;
  }

  async function click(element, { at, right = false, after = 0.25 } = {}) {
    await pointAt(element, at);
    await sleep(0.12);
    const button = right ? "right" : "left";
    mark({ click: { ...pointer }, ...(right && { keys: ["Right-click"] }) });
    await mouse("mousePressed", pointer.x, pointer.y, { button, buttons: right ? 2 : 1, clickCount: 1 });
    await sleep(0.09);
    await mouse("mouseReleased", pointer.x, pointer.y, { button, clickCount: 1 });
    await sleep(after);
  }

  async function type(text, gap = 0.04) {
    for (const char of text) {
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: char, text: char });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: char });
      await sleep(gap);
    }
    await sleep(0.1);
  }

  async function fill(selector, text, gap) {
    await click(q(selector), { at: [0.2, 0.5], after: 0.15 });
    await type(text, gap);
    const value = await js(`${q(selector)}.value`);
    if (value !== text) throw new Error(`${selector} holds "${value}"`);
  }

  async function drag(card, target, at = [0.5, 0.5]) {
    const from = await pointAt(card, [0.45, 0.3]);
    await sleep(0.25);
    const ghost = { rect: from, dx: pointer.x - from.x, dy: pointer.y - from.y, frame: cast.frames.at(-1)[1] };
    let data = null;
    on("Input.dragIntercepted", (params) => (data = params.data));
    await send("Input.setInterceptDrags", { enabled: true });
    const held = { button: "left", buttons: 1, clickCount: 1 };
    mark({ click: { ...pointer }, keys: ["Drag"] });
    await mouse("mousePressed", pointer.x, pointer.y, held);
    await move({ x: pointer.x + 8, y: pointer.y - 8 }, { seconds: 0.2, send: (p) => mouse("mouseMoved", p.x, p.y, held) });
    await until("the drag to start", () => data);
    mark({ drag: ghost, keys: ["Drag"] });
    const over = (type, p) => send("Input.dispatchDragEvent", { type, x: p.x, y: p.y, data });
    await over("dragEnter", pointer);
    const r = await settled(target);
    await move({ x: r.x + r.w * at[0], y: r.y + r.h * at[1] }, { seconds: 0.95, send: (p) => over("dragOver", p) });
    await sleep(0.55);
    mark({ drop: true });
    await over("drop", pointer);
    await mouse("mouseReleased", pointer.x, pointer.y, held);
    await send("Input.setInterceptDrags", { enabled: false });
  }

  return { mark, q, move, pointAt, click, type, fill, drag, settled, start: () => mark({ move: { from: pointer, to: pointer, dur: 0.01 } }) };
}

async function story(app, box, cast, clips, time) {
  const { js } = app;
  const you = person(app, time, cast);
  const { q, mark } = you;
  const key = (name) => q(`[data-key="${name}"]`);
  const card = (id) => q(`.card[data-id="${id}"] .card-open`);
  const choice = (name) => `${key(name)}.closest("label")`;
  const menuItem = (label) => `[...document.querySelectorAll(".menu button")].find((b) => b.textContent.trim() === "${label}")`;
  const zoom = (x, y, s) => mark({ zoom: { x, y, s } });

  const tasks = async () => (await js("window.nova.board.current()"))?.snapshot?.tasks ?? [];
  const task = (id, test, what) => until(`${id} ${what}`, async () => {
    const found = (await tasks()).find((t) => t.id === id);
    return found && test(found);
  });
  const is = (id, status) => task(id, (t) => t.status === status, status);

  let quietAt = 0;
  const heard = () => sleep(Math.max(0, quietAt - time.now()));
  async function say(caption) {
    await heard();
    if (!clips[caption]) throw new Error(`no spoken line for: ${caption}`);
    mark({ caption });
    quietAt = time.now() + LEAD + clips[caption].seconds + 0.35;
  }

  you.start();
  await say("Open your project folder.");
  await sleep(0.4);
  await you.click(key(`recent-${box.project}`), { at: [0.3, 0.5] });
  await until("the Team screen", () => js(`!!${q("#goal")}`));

  await say("Start the team with one click.");
  await you.click(key("team-power"));
  await until("the team", async () => (await js("window.nova.team.state()")).status === "running");
  await sleep(0.8);

  await say("Claude is your architect. Give it a goal.");
  await you.fill("#goal", "Add gift cards to the shop");
  await you.click(key("goal-send"));
  await until("the architect", async () => (await js("window.nova.architect.history()")).includes("Waiting to plan"));
  await say("It splits the goal into tasks for Codex and Gemini.");
  box.openGate("plan");
  await is("T-0005", "queued");
  await is("T-0001", "running");
  await is("T-0002", "running");
  await sleep(0.5);
  await heard();

  await you.click(key("nav-board"));
  await say("The board. If you know a Kanban board, it will feel familiar.");
  await sleep(0.6);
  await say("Cards move by themselves as the agents work.");
  box.openGate("T-0001");
  await is("T-0001", "review");
  await is("T-0003", "running");
  await sleep(0.7);
  box.openGate("T-0002");
  await is("T-0002", "review");
  await is("T-0004", "running");
  await sleep(1.0);

  await say("New task: give it a title, and say what to do.");
  await you.click(key("new"));
  await you.fill("#new-title", "Email the gift card to the buyer", 0.035);
  await you.fill("#new-body", "Send the code by email after checkout.", 0.03);
  await say("Pick the agent and the effort, then add it.");
  await you.click(choice("to-gemini"));
  await you.click(choice("effort-new-high"), { after: 0.6 });
  await you.click(key("new-add"));
  await is("T-0006", "queued");
  await sleep(0.6);

  await say("Add one more.");
  await you.click(key("new"));
  await you.fill("#new-title", "Gift cards on the account page", 0.012);
  await you.fill("#new-body", "List each card and its balance.", 0.01);
  await you.click(choice("to-codex"));
  await you.click(key("new-add"));
  await is("T-0007", "queued");
  await sleep(0.2);

  await say("Drag a queued card up to have it done first.");
  await you.drag(card("T-0007"), card("T-0005"), [0.45, 0.2]);
  await until("T-0007 at the top", async () =>
    (await js(`document.querySelector('[data-col="queued"] .card')?.dataset.id`)) === "T-0007");
  await sleep(0.5);

  await say("Or drop it on an agent to hand it over.");
  await you.drag(card("T-0006"), key("chip-codex"));
  await task("T-0006", (t) => t.to === "codex", "to codex");
  await sleep(0.4);

  await say("Right-click a card to change it, such as its effort.");
  await you.click(card("T-0007"), { at: [0.55, 0.45], right: true });
  await until("the menu", () => js(`!!${menuItem("High")}`));
  await sleep(0.9);
  await you.click(menuItem("High"));
  await task("T-0007", (t) => t.effort === "high", "high effort");
  await sleep(0.6);

  await say("A card in Review waits for you. Open it and read the result.");
  await you.click(card("T-0001"));
  await until("the panel", () => js(`!!${key("act-approve")}`));
  await sleep(0.7);
  await say("Check the changed files, then approve.");
  await you.click(key("tab-changes"));
  await until("the changes", () => js(`!!document.querySelector(".diff")`));
  zoom(WIDTH, 260, 1.22);
  await sleep(1.3);
  zoom(WIDTH / 2, HEIGHT / 2, 1);
  await sleep(0.7);
  await you.click(key("act-approve"));
  await is("T-0001", "done");
  await sleep(0.5);
  await you.click(key("close"));
  await say("The approved card moves to Done.");
  await sleep(0.7);
  mark({ poster: true });
  await sleep(0.2);

  await say("Not quite right? Send it back with a note.");
  await you.click(card("T-0002"));
  await until("the panel", () => js(`!!${key("act-back")}`));
  await sleep(0.3);
  await you.click(key("act-back"));
  await you.fill("#note", "Show the balance on the page too", 0.022);
  await sleep(0.2);
  await you.click(key("note-send"));
  await is("T-0002", "queued");
  await sleep(0.3);
  await you.click(key("close"));
  await say("It goes back to the agent, with your note.");
  box.openGate("T-0004");
  await is("T-0004", "review");
  await is("T-0002", "running");
  await sleep(0.6);

  await heard();
  await you.click(key("nav-agents"), { after: 0.2 });
  await say("The Agents screen sets the model for each effort level.");
  await you.pointAt(q("#model-codex-high"), [0.6, 0.6]);
  await heard();
  await sleep(0.4);
}

export async function recordApp(clips, out) {
  const frames = path.join(out, "app", "frames");
  rmSync(path.join(out, "app"), { recursive: true, force: true });
  mkdirSync(frames, { recursive: true });
  const box = sandbox({ SHELL: "/bin/zsh", DEMO_STORY: "app" });
  const cast = { width: WIDTH, height: HEIGHT, frames: [], events: [] };
  let app, filming, recording = false;
  try {
    file(path.join(box.install, "settings.json"), '{"worker": {"poll": 1}}\n');
    app = await launch(box);
    const { send, js } = app;

    // the app must find the stand-ins and nothing else
    const { clis } = await js("window.nova.tools.discover()");
    for (const name of ["claude", "codex", "agy", "ollama", "python3"]) {
      if (clis[name] !== path.join(box.stubs, name)) throw new Error(`the app would run ${clis[name]} as ${name}`);
    }
    await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 2, mobile: false });
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    await send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await until("the welcome screen", () => js(`document.body.innerText.includes("Recent") && !document.body.innerText.includes("Checking")`));
    await sleep(1);

    const time = clock();
    let problem = null, last = "";
    const film = async () => {
      const start = time.now();
      const { data } = await send("Page.captureScreenshot", { format: "jpeg", quality: 90 });
      const end = time.now();
      if (isPrivate(await js(SCREEN_TEXT))) throw new Error(`private data in the window at ${end.toFixed(1)} s`);
      if (data !== last) {
        const name = cast.frames.length;
        writeFileSync(path.join(frames, `${name}.jpg`), Buffer.from(data, "base64"));
        cast.frames.push([(start + end) / 2, name]);
        last = data;
      }
      await sleep(Math.max(0, FRAME - (time.now() - start)));
    };
    recording = true;
    await film();
    filming = (async () => {
      while (recording) await film();
    })().catch((error) => (problem = error));
    await story(app, box, cast, clips, time);
    cast.length = time.now();
    recording = false;
    await filming;
    if (problem) throw problem;
  } catch (error) {
    if (app) {
      const shot = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 80 }).catch(() => null);
      if (shot) writeFileSync(path.join(out, "app", "failed.jpg"), Buffer.from(shot.data, "base64"));
    }
    throw error;
  } finally {
    recording = false;
    await filming;
    await app?.quit();
    box.close();
  }
  writeFileSync(path.join(out, "app", "app.json"), JSON.stringify(cast));
  return cast;
}
