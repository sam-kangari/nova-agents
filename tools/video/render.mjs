// Plays a recording into xterm in headless Chrome and encodes the frames with ffmpeg.
// Run alone to draw a saved recording again: node tools/video/render.mjs cast.json
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname, tmpdir, userInfo } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const HERE = import.meta.dirname;
const MODULES = path.resolve(HERE, "../../desktop/node_modules/@xterm");
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const FPS = 12;
const TITLE_SECONDS = 4;
const END_SECONDS = 6;
const KEY_SECONDS = 1.6;

const TITLE = `<h1><b>◆</b> Nova Agents</h1><h2>A team of coding agents in your terminal</h2>
<small>Real app, recorded with stand-in agents.</small>`;
const END = `<h2>Start your own team</h2><ol>
<li>git clone https://github.com/sam-kangari/nova-agents.git .orchestra</li>
<li>bash .orchestra/install.sh</li>
<li>nova-agents "your goal"</li></ol><p>github.com/sam-kangari/nova-agents</p>`;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const gitSetting = (key) => spawnSync("git", ["config", key], { cwd: HERE, encoding: "utf8" }).stdout.trim();
// none of these may be readable in any frame
const PRIVATE = [userInfo().username, userInfo().homedir, hostname().split(".")[0], gitSetting("user.name"), gitSetting("user.email")]
  .filter((s) => s.length > 2)
  .map((s) => s.toLowerCase());

async function browser(work) {
  const profile = path.join(work, "chrome");
  const child = spawn(CHROME, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--window-size=1920,1080",
    "--hide-scrollbars", "--no-first-run", "--disable-background-networking", "--disable-component-update",
    "--use-mock-keychain", "--password-store=basic", "about:blank",
  ], { stdio: "ignore" });
  const exited = new Promise((done) => child.once("exit", done));
  process.once("exit", () => child.kill());
  const portFile = path.join(profile, "DevToolsActivePort");
  for (let i = 0; i < 200 && !existsSync(portFile); i++) await sleep(100);
  await sleep(200);
  const port = readFileSync(portFile, "utf8").split("\n")[0];
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const socket = new WebSocket(pages.find((p) => p.type === "page").webSocketDebuggerUrl);
  await new Promise((done, failed) => {
    socket.onopen = done;
    socket.onerror = failed;
  });
  const waiting = new Map();
  let id = 0;
  socket.onmessage = ({ data }) => {
    const reply = JSON.parse(data);
    const slot = waiting.get(reply.id);
    if (!slot) return;
    waiting.delete(reply.id);
    reply.error ? slot.failed(new Error(reply.error.message)) : slot.done(reply.result);
  };
  const send = (method, params = {}) => new Promise((done, failed) => {
    waiting.set(++id, { done, failed });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const run = async (expression) => {
    const out = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description ?? out.exceptionDetails.text);
    return out.result.value;
  };
  const close = async () => {
    socket.close();
    child.kill();
    await exited;
  };
  return { send, run, close };
}

export async function render(cast, docs) {
  const work = mkdtempSync(path.join(tmpdir(), "nova-video-"));
  for (const source of ["xterm/lib/xterm.js", "xterm/css/xterm.css", "addon-unicode11/lib/addon-unicode11.js"]) {
    copyFileSync(path.join(MODULES, source), path.join(work, path.basename(source)));
  }
  copyFileSync(path.join(HERE, "stage.html"), path.join(work, "stage.html"));
  mkdirSync(docs, { recursive: true });
  const video = path.join(docs, "nova-agents-tmux.mp4");
  const poster = path.join(docs, "nova-agents-tmux.png");

  const chrome = await browser(work);
  let ffmpeg;
  try {
    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
    await chrome.send("Page.enable");
    await chrome.send("Page.navigate", { url: pathToFileURL(path.join(work, "stage.html")).href });
    for (let i = 0; i < 100 && (await chrome.run("typeof setUp")) !== "function"; i++) await sleep(100);
    await chrome.run(`setUp(${cast.cols}, ${cast.rows})`);
    const size = await chrome.run("JSON.stringify(document.querySelector('.xterm-screen').getBoundingClientRect())");
    const { width, height } = JSON.parse(size);
    if (width > 1920 || height > 968) throw new Error(`terminal does not fit: ${width}x${height}`);

    ffmpeg = spawn("ffmpeg", [
      "-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", String(FPS), "-i", "-",
      "-an", "-c:v", "libx264", "-preset", "slow", "-crf", "23", "-pix_fmt", "yuv420p", "-movflags", "+faststart", video,
    ], { stdio: ["pipe", "inherit", "inherit"] });
    const encoded = new Promise((done, failed) => ffmpeg.once("exit", (code) => (code === 0 ? done() : failed(new Error(`ffmpeg exit ${code}`)))));

    const shot = async () => Buffer.from((await chrome.send("Page.captureScreenshot", { format: "png" })).data, "base64");
    const put = async (png) => {
      if (!ffmpeg.stdin.write(png)) await new Promise((done) => ffmpeg.stdin.once("drain", done));
    };
    const hold = async (state, seconds) => {
      await chrome.run(`show(${JSON.stringify(state)})`);
      const png = await shot();
      for (let i = 0; i < Math.round(seconds * FPS); i++) await put(png);
    };

    await hold({ card: TITLE }, TITLE_SECONDS);

    const state = { caption: "", box: null, keys: [] };
    let out = 0, at = 0, keysUntil = 0, png = null, drawn = "", posterDue = false;
    for (let frame = 0; frame < cast.length * FPS; frame++) {
      const now = frame / FPS;
      let data = "";
      while (out < cast.output.length && cast.output[out][0] <= now) data += cast.output[out++][1];
      while (at < cast.events.length && cast.events[at].t <= now) {
        const event = cast.events[at++];
        if ("caption" in event) Object.assign(state, { caption: event.caption, keys: [] });
        if ("box" in event) state.box = event.box;
        if (event.keys) {
          state.keys = event.keys;
          keysUntil = now + KEY_SECONDS;
        }
        if (event.poster) posterDue = true;
      }
      if (now > keysUntil) state.keys = [];
      const next = JSON.stringify(state);
      if (data) await chrome.run(`write(${JSON.stringify(data)})`);
      if (data || next !== drawn) {
        await chrome.run(`show(${next})`);
        drawn = next;
        const text = await chrome.run("text()");
        if (PRIVATE.some((s) => text.toLowerCase().includes(s))) throw new Error(`private data on screen at ${now.toFixed(1)} s`);
        png = await shot();
      }
      await put(png);
      if (posterDue) {
        await chrome.run(`show(${JSON.stringify({ ...state, caption: "Watch Nova Agents at work in a terminal", keys: [], play: true })})`);
        writeFileSync(poster, await shot());
        posterDue = false;
        drawn = "";
      }
    }
    await hold({ card: END }, END_SECONDS);
    ffmpeg.stdin.end();
    await encoded;
  } finally {
    if (ffmpeg && ffmpeg.exitCode === null) ffmpeg.stdin.end();
    await chrome.close();
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  const seconds = TITLE_SECONDS + cast.length + END_SECONDS;
  console.log(`${video}: ${seconds.toFixed(1)} s, ${(statSync(video).size / 1e6).toFixed(2)} MB`);
}

if (process.argv[1] === import.meta.filename) {
  await render(JSON.parse(readFileSync(process.argv[2], "utf8")), path.resolve(HERE, "../../docs"));
}
