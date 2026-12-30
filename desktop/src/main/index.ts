// Electron main process: app://nova/ protocol, sandboxed window, strict IPC,
// tray keep-running mode, and clean shutdown.
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  net,
  protocol,
  session as electronSession,
} from "electron";
import type { IpcMainEvent, IpcMainInvokeEvent } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { CODE_BAD_INPUT } from "../shared/types.ts";
import type { QuitChoice } from "../shared/types.ts";
import { CH } from "./channels.ts";
import { AppTray, installAppMenu } from "./menu.ts";
import { QuitPrompt } from "./quit.ts";
import { Session } from "./session.ts";
import {
  expectAgentId,
  expectArchitectChoice,
  expectChatId,
  expectConfigPair,
  expectEffort,
  expectGoal,
  expectModelChange,
  expectMovePlace,
  expectNewAgent,
  expectNewTask,
  expectOptionalString,
  expectPositiveInt,
  expectQuitChoice,
  expectRemoveOptions,
  expectRetry,
  expectStatus,
  expectString,
  expectTaskChanges,
  expectTaskId,
  expectTermDim,
  expectTermSize,
  safeMessage,
  stripStack,
  ValidationError,
} from "./validate.ts";

declare const __NOVA_TEST_BUILD__: boolean | undefined;

const IS_TEST_BUILD = typeof __NOVA_TEST_BUILD__ !== "undefined" && __NOVA_TEST_BUILD__ === true;

// Release builds refuse to start with a remote debugging port or pipe.
if (!IS_TEST_BUILD) {
  const hasDebugArg = process.argv.some((arg) => /^--remote-debugging-(port|pipe)(=|$)/.test(arg));
  if (
    hasDebugArg ||
    app.commandLine.hasSwitch("remote-debugging-port") ||
    app.commandLine.hasSwitch("remote-debugging-pipe")
  ) {
    process.stderr.write("Nova Agents release builds do not allow remote debugging flags.\n");
    app.exit(1);
    process.exit(1);
  }
}

/** A page that crashes again this soon is not started again. */
const CRASH_LOOP_MS = 10_000;
const PAGE = "app://nova/index.html";
const ALLOWED_FILES = new Set(["index.html", "window.js", "window.css"]);
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const QUIT_SHOWN_TIMEOUT_MS = 3000;

protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true } },
]);

const singleLock = app.requestSingleInstanceLock();
if (!singleLock) {
  app.exit(0);
  process.exit(0);
}

let mainWindow: BrowserWindow | null = null;
let coreSession: Session | null = null;
let appTray: AppTray | null = null;
let forceClosing = false;
let shuttingDown = false;
let readyToQuit = false;
let lastCrash = 0;

function isWindowLive(): boolean {
  return mainWindow !== null && !mainWindow.isDestroyed() && !mainWindow.webContents.isCrashed();
}

function sendToWindow(channel: string, value?: unknown): void {
  if (!isWindowLive()) return;
  if (value === undefined) mainWindow!.webContents.send(channel);
  else mainWindow!.webContents.send(channel, value);
}

function trusted(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  if (!isWindowLive()) return false;
  if (event.sender !== mainWindow!.webContents) return false;
  if (event.senderFrame !== mainWindow!.webContents.mainFrame) return false;
  return event.senderFrame?.url === PAGE;
}

function handle<T>(
  channel: string,
  fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<T> | T,
): void {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!trusted(event)) throw stripStack("Rejected untrusted sender.");
    try {
      return await fn(event, ...args);
    } catch (error) {
      throw stripStack(error);
    }
  });
}

function handleAction(
  channel: string,
  fn: (...args: unknown[]) => Promise<{ ok: true; stdout: string } | { ok: false; code: number; message: string }>,
): void {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!trusted(event)) throw stripStack("Rejected untrusted sender.");
    try {
      return await fn(...args);
    } catch (error) {
      if (error instanceof ValidationError) {
        return { ok: false, code: CODE_BAD_INPUT, message: error.message };
      }
      return { ok: false, code: -1, message: safeMessage(error, "Action failed.") };
    }
  });
}

function revealWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function showOrCreateWindow(): void {
  // A window opened now would be taken away under the user's hands.
  if (shuttingDown) return;
  appTray?.hide();
  if (mainWindow && !mainWindow.isDestroyed()) {
    revealWindow();
    return;
  }
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 700,
    title: "Nova Agents",
    ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset" as const } : {
      icon: join(import.meta.dirname, "icon.png"),
    }),
    backgroundColor: "#141413",
    webPreferences: {
      preload: join(import.meta.dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  });
  mainWindow = win;

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  win.webContents.on("will-attach-webview", (event) => event.preventDefault());
  // A page that starts again reads the terminal from its history. Only a
  // navigation that happened counts: a refused one leaves the page listening.
  win.webContents.on("did-navigate", () => coreSession?.onPageGone());
  win.webContents.on("render-process-gone", () => {
    coreSession?.onPageGone();
    quitPrompt.answer(null);
    const now = Date.now();
    if (shuttingDown || now - lastCrash < CRASH_LOOP_MS) return;
    lastCrash = now;
    setImmediate(() => {
      if (!win.isDestroyed()) win.webContents.reload();
    });
  });

  win.on("close", (event) => {
    if (forceClosing || shuttingDown) return;
    event.preventDefault();
    void handleCloseOrQuit();
  });

  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
    coreSession?.onPageGone();
  });

  void win.loadURL(PAGE);
}

async function askNativeQuitDialog(): Promise<QuitChoice> {
  const count = coreSession?.runningTaskCount() ?? 0;
  const message =
    count === 1 ? "1 task is still running" : count > 1 ? `${count} tasks are still running` : "Agents are still working";
  // From the menu bar the app is not in front.
  app.focus({ steal: true });
  const opts = {
    type: "warning" as const,
    message,
    detail:
      process.platform === "darwin"
        ? "Keep running closes the window and keeps the team working from the menu bar. Stop and requeue stops the agents now."
        : "Keep running minimizes the window and keeps the team working. Stop and requeue stops the agents now.",
    buttons: ["Keep running", "Stop and requeue", "Cancel"],
    defaultId: 0,
    cancelId: 2,
  };
  const result = isWindowLive() ? await dialog.showMessageBox(mainWindow!, opts) : await dialog.showMessageBox(opts);
  if (result.response === 0) return "keep";
  if (result.response === 1) return "stop";
  return "cancel";
}

const quitPrompt = new QuitPrompt({
  isWindowLive,
  reveal: revealWindow,
  sendQuestion: () => sendToWindow(CH.appQuitRequest),
  askSystem: askNativeQuitDialog,
  shownTimeoutMs: QUIT_SHOWN_TIMEOUT_MS,
});

async function handleCloseOrQuit(): Promise<void> {
  if (shuttingDown) return;
  if (coreSession?.hasRunningTasks()) {
    const choice = await quitPrompt.ask();
    if (choice === null || choice === "cancel") return;
    if (choice === "keep") {
      if (process.platform !== "darwin") {
        showOrCreateWindow();
        mainWindow?.minimize();
        return;
      }
      appTray?.show();
      if (mainWindow && !mainWindow.isDestroyed()) {
        forceClosing = true;
        mainWindow.destroy();
        forceClosing = false;
        mainWindow = null;
      }
      return;
    }
  }
  await shutdownAndQuit();
}

async function shutdownAndQuit(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  quitPrompt.answer("stop");
  appTray?.hide();
  if (mainWindow && !mainWindow.isDestroyed()) {
    forceClosing = true;
    mainWindow.destroy();
    forceClosing = false;
    mainWindow = null;
  }
  try {
    await coreSession?.stopAll();
  } catch (error) {
    console.error(error);
  }
  readyToQuit = true;
  app.quit();
}

function registerIpc(session: Session): void {
  // Actions
  handleAction(CH.actionAdd, (task) => session.runAction((e) => e.add(expectNewTask(task))));
  handleAction(CH.actionEdit, (id, changes) =>
    session.runAction((e) => e.edit(expectTaskId(id), expectTaskChanges(changes))),
  );
  handleAction(CH.actionApprove, (id, expected, note) =>
    session.runAction((e) =>
      e.approve(expectTaskId(id), expectStatus(expected), expectOptionalString(note, "note", 4096)),
    ),
  );
  handleAction(CH.actionSendBack, (id, expected, note, retry) =>
    session.runAction((e) =>
      e.sendBack(expectTaskId(id), expectStatus(expected), expectString(note, "note", 65536), expectRetry(retry)),
    ),
  );
  handleAction(CH.actionRequeue, (id, expected, retry) =>
    session.runAction((e) => e.requeue(expectTaskId(id), expectStatus(expected), expectRetry(retry))),
  );
  handleAction(CH.actionContinue, (id, expected, note, retry) =>
    session.runAction((e) =>
      e.continueTask(expectTaskId(id), expectStatus(expected), expectString(note, "note", 65536), expectRetry(retry)),
    ),
  );
  handleAction(CH.actionCancel, (id, expected, reason) =>
    session.runAction((e) =>
      e.cancel(expectTaskId(id), expectStatus(expected), expectOptionalString(reason, "reason", 4096)),
    ),
  );
  handleAction(CH.actionRemove, (id, options) =>
    session.runAction((e) => e.remove(expectTaskId(id), expectRemoveOptions(options))),
  );
  handleAction(CH.actionRestore, (id) => session.runAction((e) => e.restore(expectTaskId(id))));
  handleAction(CH.actionSetModel, (agent, effort, change) =>
    session.runAction((e) => e.setModel(expectAgentId(agent), expectEffort(effort), expectModelChange(change))),
  );
  handleAction(CH.actionSetAgentEnabled, (agent, enabled) => {
    if (typeof enabled !== "boolean") throw new ValidationError("enabled must be a boolean");
    return session.runAction((e) => e.setAgentEnabled(expectAgentId(agent), enabled));
  });
  handleAction(CH.actionSetConfig, (key, value) => {
    const pair = expectConfigPair(key, value);
    return session.runAction((e) => {
      switch (pair.key) {
        case "dashboard.motion":
          return e.setConfig(pair.key, pair.value);
        case "dashboard.agents":
          return e.setConfig(pair.key, pair.value);
        case "worker.poll":
          return e.setConfig(pair.key, pair.value);
        case "worker.timeout_min":
          return e.setConfig(pair.key, pair.value);
      }
    });
  });
  handleAction(CH.actionSetArchitect, (choice) =>
    session.runAction((e) => e.setArchitect(expectArchitectChoice(choice))),
  );
  handleAction(CH.actionMove, (id, place) =>
    session.runAction((e) => e.move(expectTaskId(id), expectMovePlace(place))),
  );
  handleAction(CH.actionAddAgent, (agent) => session.runAction((e) => e.addAgent(expectNewAgent(agent))));
  handleAction(CH.actionRemoveAgent, (agent) => session.runAction((e) => e.removeAgent(expectAgentId(agent))));

  // Board
  handle(CH.boardCurrent, () => session.boardCurrent());

  // Team
  handle(CH.teamStart, () => session.teamStart());
  handle(CH.teamStop, () => session.teamStop());
  handle(CH.teamState, () => session.teamState());
  handle(CH.teamOutput, (_event, agent) => session.teamOutput(expectAgentId(agent)));

  // Architect
  handle(CH.architectState, () => session.architectState());
  handle(CH.architectStart, (_event, size, goal, chat) =>
    session.architectStart(
      expectTermSize(size),
      goal === undefined ? undefined : expectGoal(goal),
      chat === undefined ? undefined : expectChatId(chat),
    ),
  );
  handle(CH.architectStop, () => session.architectStop());
  handleAction(CH.architectForgetChat, (id) => session.runAction((e) => e.forgetChat(expectChatId(id))));
  handleAction(CH.architectSendGoal, (text) => session.architectSendGoal(expectGoal(text)));
  handleAction(CH.architectOpenPhone, () => session.architectOpenPhone());
  handle(CH.architectHistory, () => session.architectHistory());
  handle(CH.architectNudges, () => session.nudges());
  handleAction(CH.architectAnswerNudge, (id, send) => {
    if (typeof send !== "boolean") throw new ValidationError("send must be a boolean");
    return session.answerNudge(expectPositiveInt(id, "message id", Number.MAX_SAFE_INTEGER), send);
  });

  ipcMain.on(CH.architectWrite, (event, data: unknown) => {
    if (!trusted(event)) return;
    if (typeof data !== "string" || data.length > 1 << 20) return;
    session.architectWrite(data);
  });

  ipcMain.on(CH.architectResize, (event, cols: unknown, rows: unknown) => {
    if (!trusted(event)) return;
    try {
      session.architectResize(expectTermDim(cols), expectTermDim(rows));
    } catch {
      // Ignore invalid resize values.
    }
  });

  ipcMain.on(CH.architectDrawn, (event, characters: unknown) => {
    if (!trusted(event)) return;
    try {
      session.architectDrawn(expectPositiveInt(characters, "characters"));
    } catch {
      // Ignore invalid counts.
    }
  });

  // Task inspection
  handle(CH.taskLog, (_event, id) => session.taskLog(expectTaskId(id)));
  handle(CH.taskChanges, (_event, id) => session.taskChanges(expectTaskId(id)));

  // Projects
  handle(CH.projectsList, () => session.listProjects());
  handle(CH.projectsCurrent, () => session.currentProject());
  handle(CH.projectsChoose, async () => {
    const opts = { properties: ["openDirectory" as const] };
    const chosen = isWindowLive()
      ? await dialog.showOpenDialog(mainWindow!, opts)
      : await dialog.showOpenDialog(opts);
    if (chosen.canceled || chosen.filePaths.length === 0) return null;
    const folder = session.allowFolder(chosen.filePaths[0]!);
    return { path: folder, status: session.inspectProject(folder) };
  });
  handle(CH.projectsInspect, (_event, folder) => session.inspectProject(expectString(folder, "folder", 4096)));
  handle(CH.projectsOpen, (_event, folder) => session.openProject(expectString(folder, "folder", 4096)));
  handle(CH.projectsClose, () => session.closeProject());
  handle(CH.projectsRemove, (_event, folder) => {
    session.removeProject(expectString(folder, "folder", 4096));
  });

  // Tools
  handle(CH.toolsDiscover, () => session.discoverTools(true));
  handle(CH.toolsLocalModels, () => session.localModels());
  handle(CH.toolsMatchLocal, () => session.matchLocal());

  // App
  handle(CH.appCopy, (_event, text) => {
    clipboard.writeText(expectString(text, "text", 1 << 20));
  });

  ipcMain.on(CH.appQuitShown, (event) => {
    if (trusted(event)) quitPrompt.shown();
  });

  ipcMain.on(CH.appAnswerQuit, (event, choice: unknown) => {
    if (!trusted(event)) return;
    try {
      quitPrompt.answer(expectQuitChoice(choice));
    } catch {
      // Ignore invalid choice.
    }
  });
}

app.on("second-instance", () => {
  showOrCreateWindow();
});

app.on("activate", () => {
  showOrCreateWindow();
});

app.on("before-quit", (event) => {
  if (readyToQuit) return;
  event.preventDefault();
  void handleCloseOrQuit();
});

app.on("window-all-closed", () => {
  if (appTray?.visible) return;
  if (!shuttingDown && !readyToQuit) {
    void shutdownAndQuit();
  }
});

app.on("will-quit", () => {
  coreSession?.disposeSync();
});

app.whenReady().then(() => {
  // A signal stops everything with no question. Electron puts its own handlers in
  // place while it starts, so these have to come later.
  for (const name of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(name, () => void shutdownAndQuit());
  }

  protocol.handle("app", async (request) => {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return new Response(null, { status: 400 });
    }
    if (url.protocol !== "app:" || url.host !== "nova") {
      return new Response(null, { status: 404 });
    }
    const file = url.pathname.slice(1);
    if (!ALLOWED_FILES.has(file)) {
      return new Response(null, { status: 404 });
    }
    const response = await net.fetch(pathToFileURL(join(import.meta.dirname, file)).toString());
    const headers = new Headers(response.headers);
    headers.set("Content-Security-Policy", CSP);
    return new Response(response.body, { headers });
  });

  electronSession.defaultSession.setPermissionRequestHandler((_wc, _permission, done) => done(false));
  electronSession.defaultSession.setPermissionCheckHandler(() => false);

  installAppMenu(() => {
    void handleCloseOrQuit();
  });

  appTray = new AppTray(
    () => showOrCreateWindow(),
    () => {
      void handleCloseOrQuit();
    },
  );

  coreSession = new Session(app.getPath("userData"), {
    isWindowLive,
    onBoardChange: (state) => sendToWindow(CH.boardChange, state),
    onTeamState: (state) => sendToWindow(CH.teamOnState, state),
    onTeamEvent: (event) => sendToWindow(CH.teamOnEvent, event),
    onArchitectData: (chunk) => sendToWindow(CH.architectOnData, chunk),
    onArchitectState: (state) => sendToWindow(CH.architectOnState, state),
    onNudges: (nudges) => sendToWindow(CH.architectOnNudges, nudges),
    onProjectOpen: (project) => sendToWindow(CH.projectsOnOpen, project),
  });

  registerIpc(coreSession);
  showOrCreateWindow();
});
