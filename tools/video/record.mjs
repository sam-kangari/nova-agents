// Records the terminal version and the desktop app in throwaway projects, then draws the video.
// Run: node tools/video/record.mjs [terminal] [app]   (both when none is named)
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { recordApp } from "./app.mjs";
import { CASTS, render } from "./render.mjs";
import { recordTerminal } from "./terminal.mjs";
import { makeClips } from "./voice.mjs";

const named = process.argv.slice(2);
if (named.some((part) => part !== "terminal" && part !== "app")) throw new Error("name terminal, app or neither");
const parts = named.length ? named : ["terminal", "app"];

const sound = mkdtempSync(path.join(tmpdir(), "nova-voice-"));
process.on("exit", () => rmSync(sound, { recursive: true, force: true }));
const clips = await makeClips(sound);
mkdirSync(CASTS, { recursive: true });
if (parts.includes("terminal")) {
  const cast = await recordTerminal(clips);
  writeFileSync(path.join(CASTS, "terminal.json"), JSON.stringify(cast));
  console.log(`recorded the terminal part: ${cast.length.toFixed(1)} s`);
}
if (parts.includes("app")) {
  const cast = await recordApp(clips, CASTS);
  console.log(`recorded the app part: ${cast.length.toFixed(1)} s, ${cast.frames.length} frames`);
}
await render(path.resolve(import.meta.dirname, "../../docs"), clips);
