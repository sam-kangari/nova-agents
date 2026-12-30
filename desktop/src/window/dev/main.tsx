// The preview page: the same window with a made-up board.
//   ?screen=team|board|history|agents|insights|task|new|welcome|icons
//   &state=normal|empty|lost|busy|quit|welcome
//   &theme=light|dark
// Also &task=T-0012&tab=changes and &arch=off|running|ended|failed.
// Saved chats: ?screen=history&show=chats opens the list, ?arch=off shows the
// architect off with past chats, &chats=none empties the list and &chats=old
// plays an engine that saves none.
import type { Start } from "../app.tsx";
import type { Tab } from "../context.ts";
import { render } from "../render.tsx";
import { createFake } from "./fake.ts";
import { renderIcons } from "./icons.tsx";
import type { FakeState } from "./fake.ts";

const query = new URLSearchParams(location.search);
const pick = <T extends string>(name: string, allowed: readonly T[]): T | undefined =>
  allowed.find((value) => value === query.get(name));

const screen = pick("screen", ["team", "board", "history", "agents", "insights", "task", "new", "welcome"]);
const state: FakeState = pick("state", ["normal", "empty", "lost", "busy", "quit", "welcome"]) ?? "normal";
const start: Start = {
  screen: screen === "board" || screen === "history" || screen === "agents" || screen === "insights" ? screen : "team",
  theme: pick("theme", ["light", "dark"]),
  newTask: screen === "new",
  task: screen === "task" ? query.get("task") ?? "T-0011" : undefined,
  tab: pick<Tab>("tab", ["brief", "log", "changes", "result", "history"]),
  show: pick("show", ["chats"]),
};

const fake = createFake(screen === "welcome" ? "welcome" : state,
  pick("arch", ["off", "running", "ended", "failed"]), pick("chats", ["none", "old"]));
if (query.has("nudges")) {
  fake.nudge("codex", "T-0011 is ready for review. All 48 tests pass and the diff is small.");
  fake.nudge("gemini", "Should the checkout error message also mention expired cards?");
  fake.nudge("sonnet", "I updated the accessibility labels on the payment fields.");
}
// For trying things from the console and for automated checks.
Object.assign(window, { nova: fake.bridge, fake });
if (query.get("screen") === "icons") renderIcons();
else render(fake.bridge, start);
