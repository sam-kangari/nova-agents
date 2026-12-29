// The captions and spoken lines, and the clips made from them with Kokoro on this machine.
import path from "node:path";
import { KokoroTTS } from "kokoro-js";

// kokoro's phonemizer adds handlers that bury every later error under a megabyte of its own source
for (const event of ["uncaughtException", "unhandledRejection"]) process.removeAllListeners(event);

// The one caption table: each key is a caption in terminal.mjs or app.mjs, or a card.
// "orc" is spelled that way so the voice says "orch" as in "orchestrator".
// A key named "A" goes at the end of its phrase, or it is read as the word "a".
export const LINES = {
  title: "Nova Agents is a team of coding agents. Now in your terminal, and as an app.",

  // terminal
  "One command starts the team, with your goal.": "One command starts the whole team. Just tell it your goal.",
  "Left: the architect. It plans your goal and checks the work.": "On the left is the architect. It plans, and checks the work.",
  "Top right: the dashboard. Every task and agent, live.": "Top right, a live dashboard of every task and agent.",
  "Three workers. Each takes its tasks from the board.": "These three workers pick up tasks from a shared board.",
  "Bottom: your own shell, for tests and orch commands.": "Down here is your own shell, where you can run tests, and orc commands.",
  "The architect splits the goal into tasks.": "First, the architect breaks your goal into tasks.",
  "Workers run at the same time. One task waits for another.": "The workers run side by side. One task has to wait its turn.",
  "A task is ready for review. Go to the dashboard and zoom it.": "Something's ready to review. Go to the dashboard, then press Control B, then Z, to zoom in.",
  "Press Enter to read what the worker did.": "Press Enter to see what the worker did.",
  'Press "a" to approve it.': "Happy with it? To approve, press A.",
  "Approved. The task that was waiting starts by itself.": "Approved. The waiting task now starts on its own.",
  "Press s for time spent. Agents working side by side add up.": "Press S for time spent. It counts every agent, even side by side.",
  '"orch reset --yes" starts again from zero.': "To start over, type orc reset, dash dash yes, in your shell.",
  "Nothing is deleted. The old board is kept in an archive.": "Nothing is deleted. The old board goes into an archive.",

  divider: "And here is the same team, as a desktop app.",

  // app
  "Open your project folder.": "Start by opening your project.",
  "Start the team with one click.": "One click starts the team.",
  "Claude is your architect. Give it a goal.": "Claude is your architect. Give it a goal.",
  "It splits the goal into tasks for Codex and Gemini.": "It splits the goal into tasks for Codex and Gemini.",
  "The board. If you know a Kanban board, it will feel familiar.": "This is the board. If you know a Kanban board, it will feel familiar.",
  "Cards move by themselves as the agents work.": "The cards move by themselves, as the agents work.",
  "New task: give it a title, and say what to do.": "To add your own task, give it a title, and say what to do.",
  "Pick the agent and the effort, then add it.": "Pick the agent, and how much effort, then add it.",
  "Add one more.": "Add one more.",
  "Drag a queued card up to have it done first.": "Drag a queued card up, to have it done first.",
  "Or drop it on an agent to hand it over.": "Or drop it on an agent, to hand it over.",
  "Right-click a card to change it, such as its effort.": "Right click any card to change it. Here, more effort.",
  "A card in Review waits for you. Open it and read the result.": "A card in Review is waiting for you. Open it, and read the result.",
  "Check the changed files, then approve.": "Check the changed files, and if you're happy, approve.",
  "The approved card moves to Done.": "It moves to Done.",
  "Not quite right? Send it back with a note.": "Not quite right? Send it back, with a note.",
  "It goes back to the agent, with your note.": "It goes back, with your note.",
  "The Agents screen sets the model for each effort level.": "On the Agents screen, you choose the model for each level of effort.",

  end: "Run the three commands on screen, or get the app for Mac, and for Windows with W S L two, in beta.",

  // the video that shows only the app
  appTitle: "This is Nova Agents, a team of coding agents in one app. You give the goal, they do the work, and you approve it.",
  appEnd: "Get the app for Mac, Linux, or Windows with W S L two, in beta. It's free and open source. The link is on screen.",
};

export const LEAD = 0.1; // a line starts this long after its caption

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
