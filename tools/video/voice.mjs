// The spoken lines, and the clips made from them with Kokoro on this machine.
import path from "node:path";
import { KokoroTTS } from "kokoro-js";

// kokoro's phonemizer adds handlers that bury every later error under a megabyte of its own source
for (const event of ["uncaughtException", "unhandledRejection"]) process.removeAllListeners(event);

// Keys are the captions in record.mjs, plus the title and end cards.
// "orc" is spelled that way so the voice says "orch" as in "orchestrator".
// A key named "A" goes at the end of its phrase, or it is read as the word "a".
export const LINES = {
  title: "Nova Agents is a team of coding agents in your terminal. This is the real app, recorded with stand-in agents.",
  "One command starts the team, with your goal.": "One command starts the whole team. Just tell it your goal.",
  "Left: the architect. It plans your goal and checks the work.": "On the left is the architect. It plans, and checks the work.",
  "Top right: the dashboard. Every task and agent, live.": "Top right, a live dashboard of every task and agent.",
  "Three workers. Each takes its tasks from the board.": "These three workers pick up tasks from a shared board.",
  "Bottom: your own shell, for git, tests and orch commands.": "Down here is your own shell, for git, tests, and orc commands.",
  "The architect splits the goal into tasks.": "First, the architect breaks your goal into tasks.",
  "Workers run at the same time. One task waits for another.": "The workers run side by side. One task has to wait its turn.",
  "A task is ready for review. Go to the dashboard and zoom it.": "Something's ready to review. Go to the dashboard, then press Control B, then Z, to zoom in.",
  "Press Enter to read what the worker did.": "Press Enter to see what the worker did.",
  'Press "a" to approve it.': "Happy with it? To approve, press A.",
  "Approved. The task that was waiting starts by itself.": "Approved. The waiting task now starts on its own.",
  'Not right yet? Press "r" and say what to change.': "Not quite right? Press R, and say what to change.",
  "It goes back to the worker, with your note.": "It goes back to the worker, with your note.",
  "Press M to change which model an agent uses.": "Press capital M to choose each agent's model.",
  "Pick a cell, type the model, save with Ctrl-S.": "Pick a cell, type a model name, and save with Control S.",
  "Press s for time spent. Agents working side by side add up.": "Press S for time spent. It counts every agent, even side by side.",
  '"orch reset --yes" starts again from zero.': "To start over, type orc reset, dash dash yes, in your shell.",
  "Nothing is deleted. The old board is kept in an archive.": "Nothing is deleted. The old board goes into an archive.",
  end: "To start your own team, run the three commands on screen.",
};

// Kokoro pads each clip with silence, which would make the voice lag the captions.
function trim(samples, rate) {
  const loud = (sample) => Math.abs(sample) > 0.005;
  const pad = Math.round(rate * 0.05);
  return samples.slice(Math.max(0, samples.findIndex(loud) - pad), samples.findLastIndex(loud) + 1 + pad);
}

// Returns { key: { path, seconds } } for every line.
export async function makeClips(dir, voice = process.env.VOICE || "af_heart") {
  const tts = await KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", { dtype: "fp32", device: "cpu" });
  const clips = {};
  for (const [i, [key, text]] of Object.entries(LINES).entries()) {
    const clip = await tts.generate(text, { voice });
    const rate = clip.sampling_rate;
    clip.audio = trim(clip.audio, rate);
    const file = path.join(dir, `line-${i}.wav`);
    await clip.save(file);
    clips[key] = { path: file, seconds: clip.audio.length / rate };
  }
  await tts.model.dispose();
  return clips;
}
