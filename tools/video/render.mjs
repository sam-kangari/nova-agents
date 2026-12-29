// Draws the saved recordings in headless Chrome and encodes the frames and the voice with ffmpeg.
// Run alone to draw them again: node tools/video/render.mjs
// Add "app" to draw the video that shows only the app.
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ease, isPrivate } from "./sandbox.mjs";
import { LEAD, LINES, makeClips } from "./voice.mjs";

const HERE = import.meta.dirname;
const MODULES = path.resolve(HERE, "../../desktop/node_modules/@xterm");
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export const CASTS = path.resolve(process.env.NOVA_CASTS || "/tmp/nova-video-review");
const FPS = 24;
const KEY_SECONDS = 1.6;
const CLICK_SECONDS = 0.45;
const ZOOM_SECONDS = 0.7;

const SMALL = "<small>Real app, recorded with stand-in agents.</small>";
const TITLE = `<h1><b>◆</b> Nova Agents</h1><h2>Now in the terminal and as an app</h2>
${SMALL}`;
const DIVIDER = `<h3>The same team, now as an app</h3><h2>Manage the tasks on a board</h2>`;
const END = `<h2>Start your own team</h2><ol>
<li>git clone https://github.com/sam-kangari/nova-agents.git .orchestra</li>
<li>bash .orchestra/install.sh</li>
<li>nova-agents "your goal"</li></ol><p class="apps">App for Mac, and Windows with WSL2 (beta)</p>
<p>github.com/sam-kangari/nova-agents/releases</p>`;
const APP_TITLE = `<h1><b>◆</b> Nova Agents</h1><h2>A team of coding agents, in one app</h2>
${SMALL}`;
const APP_END = `<h3>Get the app</h3><ul><li>Mac</li><li>Windows with WSL2 (beta)</li><li>Linux</li></ul>
<p>github.com/sam-kangari/nova-agents</p><small>Free and open source</small>`;

// A card stays for at least `least` seconds, and for `after` seconds past its spoken line.
const VIDEOS = {
  full: {
    name: "nova-agents", table: "table.txt", poster: "Watch Nova Agents in the terminal and as an app",
    parts: [
      { part: "title", card: TITLE, line: "title", least: 4, after: 0.4 },
      { part: "terminal" },
      { part: "divider", card: DIVIDER, line: "divider", least: 3.2, after: 0.5 },
      { part: "app" },
      { part: "end", card: END, line: "end", least: 8, after: 1.2 },
    ],
  },
  app: {
    name: "nova-agents-app", table: "table-app.txt", poster: "Watch the Nova Agents app",
    parts: [
      { part: "title", card: APP_TITLE, line: "appTitle", least: 4, after: 0.4 },
      { part: "app" },
      { part: "end", card: APP_END, line: "appEnd", least: 8, after: 1.2 },
    ],
  },
};

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// Where each line falls on the video's clock, counted in frames so it matches the picture.
function timeline(parts, casts, clips) {
  const frames = (seconds) => Math.ceil(seconds * FPS);
  const length = {}, from = {}, cues = [];
  let total = 0;
  for (const { part, line, least, after } of parts) {
    const cast = casts[part];
    length[part] = frames(cast ? cast.length : Math.max(least, LEAD + clips[line].seconds + after));
    from[part] = total;
    if (cast) cues.push(...cast.events.filter((e) => "caption" in e).map((e) => [e.caption, total + frames(e.t)]));
    else cues.push([line, total]);
    total += length[part];
  }
  const lines = cues.map(([key, frame], i) => {
    if (!clips[key]) throw new Error(`no spoken line for: ${key}`);
    const at = frame / FPS, start = at + LEAD, stop = start + clips[key].seconds;
    const next = (cues[i + 1]?.[1] ?? total) / FPS;
    if (stop > next) throw new Error(`the line for "${key}" runs past its caption, record again`);
    return { key, path: clips[key].path, at, start, stop, next };
  });
  return { length, from, total, lines };
}

// One track with every line in its place, levelled for the web.
function soundtrack(lines, seconds, file) {
  const delayed = lines.map((line, i) => `[${i}]adelay=${Math.round(line.start * 1000)}:all=1[a${i}]`);
  const mix = `${lines.map((_, i) => `[a${i}]`).join("")}amix=inputs=${lines.length}:normalize=0,` +
    `loudnorm=I=-16:TP=-2:LRA=11,aresample=48000,apad=whole_dur=${seconds},atrim=end=${seconds}`;
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...lines.flatMap((line) => ["-i", line.path]),
    "-filter_complex", [...delayed, mix].join(";"), file]);
}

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

// The pointer, the zoom and the newest frame of the app at each moment.
function appFilm(cast) {
  const fileUrl = (name) => pathToFileURL(path.join(CASTS, "app", "frames", `${name}.jpg`)).href;
  const [width, height] = [1920, cast.height * 1.5];
  const viewFor = ({ x, y, s }) => ({
    s,
    x: Math.min(0, Math.max(width - width * s, 960 - x * 1.5 * s)),
    y: Math.min(0, Math.max(height - height * s, height / 2 - y * 1.5 * s)),
  });
  let shot = 0, at = 0, zoom = null, click = null, drag = null;
  let moving = { ...cast.events.find((e) => e.move).move, t: 0 };
  let view = { s: 1, x: 0, y: 0 };
  return (now, state) => {
    while (shot + 1 < cast.frames.length && cast.frames[shot + 1][0] <= now) shot++;
    while (at < cast.events.length && cast.events[at].t <= now) {
      const event = cast.events[at++];
      apply(state, event, now);
      if (event.move) moving = { t: event.t, ...event.move };
      if (event.zoom) zoom = { t: event.t, from: view, to: viewFor(event.zoom) };
      if (event.click) click = { t: event.t, ...event.click, right: event.keys?.[0] === "Right-click" };
      if (event.drag) drag = event.drag;
      if (event.drop) drag = null;
    }
    if (zoom) {
      const k = ease((now - zoom.t) / ZOOM_SECONDS);
      const mix = (key) => zoom.from[key] + (zoom.to[key] - zoom.from[key]) * k;
      view = { s: mix("s"), x: mix("x"), y: mix("y") };
    }
    const k = ease(Math.min(1, (now - moving.t) / moving.dur));
    const pointer = { x: moving.from.x + (moving.to.x - moving.from.x) * k, y: moving.from.y + (moving.to.y - moving.from.y) * k };
    const age = click ? (now - click.t) / CLICK_SECONDS : 1;
    return {
      frame: fileUrl(cast.frames[shot][1]),
      view,
      pointer,
      ripple: age < 1 ? { x: click.x, y: click.y, k: age, right: click.right } : null,
      ghost: drag ? { rect: drag.rect, frame: fileUrl(drag.frame), at: { x: pointer.x - drag.dx, y: pointer.y - drag.dy } } : null,
    };
  };
}

// what both recordings say about the caption bar
function apply(state, event, now) {
  if ("caption" in event) Object.assign(state, { caption: event.caption, keys: [] });
  if ("box" in event) state.box = event.box;
  if (event.keys) Object.assign(state, { keys: event.keys, keysUntil: now + KEY_SECONDS });
}

export async function render(docs, clips, which = "full") {
  const { name, table: tableName, poster: posterCaption, parts } = VIDEOS[which];
  const read = (...parts) => {
    const file = path.join(CASTS, ...parts);
    if (!existsSync(file)) throw new Error(`no recording at ${file}, run record.mjs first`);
    return JSON.parse(readFileSync(file, "utf8"));
  };
  const casts = {};
  if (parts.some((p) => p.part === "terminal")) casts.terminal = read("terminal.json");
  casts.app = read("app", "app.json");
  const { terminal, app } = casts;

  const work = mkdtempSync(path.join(tmpdir(), "nova-video-"));
  for (const source of ["xterm/lib/xterm.js", "xterm/css/xterm.css", "addon-unicode11/lib/addon-unicode11.js"]) {
    copyFileSync(path.join(MODULES, source), path.join(work, path.basename(source)));
  }
  copyFileSync(path.join(HERE, "stage.html"), path.join(work, "stage.html"));
  mkdirSync(docs, { recursive: true });
  const video = path.join(docs, `${name}.mp4`);
  const poster = path.join(docs, `${name}.png`);

  const chrome = await browser(work);
  let ffmpeg, total;
  try {
    const plan = timeline(parts, casts, clips ?? (await makeClips(work)));
    total = plan.total / FPS;
    const voice = path.join(work, "voice.wav");
    soundtrack(plan.lines, total, voice);
    const table = ["caption    clip start  clip end  next caption  line", ...plan.lines.map((line) =>
      [line.at, line.start, line.stop, line.next].map((s) => s.toFixed(2).padStart(7)).join("    ") + "  " + LINES[line.key])];
    console.log(table.join("\n"));
    mkdirSync(CASTS, { recursive: true });
    writeFileSync(path.join(CASTS, tableName), table.join("\n") + "\n");
    const seconds = Object.entries(plan.length).map(([part, count]) => `${part} ${(count / FPS).toFixed(1)}`);
    console.log(seconds.join(", "));

    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
    await chrome.send("Page.enable");
    await chrome.send("Page.navigate", { url: pathToFileURL(path.join(work, "stage.html")).href });
    for (let i = 0; i < 100 && (await chrome.run("typeof setUp")) !== "function"; i++) await sleep(100);
    if (terminal) {
      await chrome.run(`setUp(${terminal.cols}, ${terminal.rows})`);
      const size = await chrome.run("JSON.stringify(document.querySelector('.xterm-screen').getBoundingClientRect())");
      const { width, height } = JSON.parse(size);
      if (width > 1920 || height > 968) throw new Error(`terminal does not fit: ${width}x${height}`);
    }

    ffmpeg = spawn("ffmpeg", [
      "-y", "-loglevel", "error", "-f", "image2pipe", "-c:v", "mjpeg", "-framerate", String(FPS), "-i", "-", "-i", voice,
      "-c:a", "aac", "-b:a", "96k", "-c:v", "libx264", "-preset", "slow", "-crf", "23",
      // jpeg frames are full range, which some players show wrongly
      "-vf", "scale=in_range=full:out_range=limited,format=yuv420p", "-color_range", "tv", "-movflags", "+faststart", video,
    ], { stdio: ["pipe", "inherit", "inherit"] });
    const encoded = new Promise((done, failed) => ffmpeg.once("exit", (code) => (code === 0 ? done() : failed(new Error(`ffmpeg exit ${code}`)))));

    const shot = async (format = "jpeg") => Buffer.from((await chrome.send("Page.captureScreenshot",
      { format, ...(format === "jpeg" && { quality: 95 }) })).data, "base64");
    const put = async (image) => {
      if (!ffmpeg.stdin.write(image)) await new Promise((done) => ffmpeg.stdin.once("drain", done));
    };
    const show = (state) => chrome.run(`show(${JSON.stringify(state)})`);
    const hold = async (state, frames) => {
      await show(state);
      const image = await shot();
      for (let i = 0; i < frames; i++) await put(image);
    };

    const draw = {
      terminal: async () => {
        let state = { caption: "", box: null, keys: [], keysUntil: 0 };
        let out = 0, at = 0, image = null, drawn = "";
        for (let frame = 0; frame < plan.length.terminal; frame++) {
          const now = frame / FPS;
          let data = "";
          while (out < terminal.output.length && terminal.output[out][0] <= now) data += terminal.output[out++][1];
          while (at < terminal.events.length && terminal.events[at].t <= now) apply(state, terminal.events[at++], now);
          if (now > state.keysUntil) state.keys = [];
          const { keysUntil, ...seen } = state;
          const next = JSON.stringify(seen);
          if (data) await chrome.run(`write(${JSON.stringify(data)})`);
          if (data || next !== drawn) {
            await show(seen);
            drawn = next;
            if (isPrivate(await chrome.run("text()"))) throw new Error(`private data on screen at ${now.toFixed(1)} s`);
            image = await shot();
          }
          await put(image);
        }
      },
      app: async () => {
        let state = { caption: "", box: null, keys: [], keysUntil: 0 };
        let drawn = "", image = null;
        const film = appFilm(app);
        let posterDue = app.events.find((e) => e.poster)?.t;
        for (let frame = 0; frame < plan.length.app; frame++) {
          const now = frame / FPS;
          const picture = film(now, state);
          if (now > state.keysUntil) state.keys = [];
          const { keysUntil, ...seen } = { ...state, app: picture };
          const next = JSON.stringify(seen);
          if (next !== drawn) {
            await show(seen);
            drawn = next;
            image = await shot();
          }
          await put(image);
          if (posterDue !== undefined && now >= posterDue) {
            await show({ caption: posterCaption, keys: [], play: true, app: { ...picture, pointer: null, ripple: null } });
            writeFileSync(poster, await shot("png"));
            posterDue = undefined;
            drawn = "";
          }
        }
      },
    };
    for (const { part, card } of parts) {
      if (card) await hold({ card }, plan.length[part]);
      else await draw[part]();
    }
    ffmpeg.stdin.end();
    await encoded;
  } finally {
    if (ffmpeg && ffmpeg.exitCode === null) ffmpeg.stdin.end();
    await chrome.close();
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  console.log(`${video}: ${total.toFixed(1)} s, ${(statSync(video).size / 1e6).toFixed(2)} MB`);
}

if (process.argv[1] === import.meta.filename) {
  const which = process.argv[2] ?? "full";
  if (!Object.hasOwn(VIDEOS, which)) throw new Error("name app, or nothing for the full video");
  await render(path.resolve(HERE, "../../docs"), undefined, which);
}
