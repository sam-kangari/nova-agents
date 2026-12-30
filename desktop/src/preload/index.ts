// Typed, sandboxed preload bridge exposed as `window.nova`.
// Never forwards raw Electron IPC event objects to the window.
import { contextBridge, ipcRenderer } from "electron";
import type { IpcRendererEvent } from "electron";
import type { Bridge } from "../shared/types.ts";
import { CH } from "../main/channels.ts";

function listen<T>(channel: string): (listener: (value: T) => void) => () => void {
  return (listener) => {
    const handler = (_event: IpcRendererEvent, value: T) => listener(value);
    ipcRenderer.on(channel, handler);
    return () => {
      ipcRenderer.removeListener(channel, handler);
    };
  };
}

function listenVoid(channel: string): (listener: (value: void) => void) => () => void {
  return (listener) => {
    const handler = () => listener(undefined);
    ipcRenderer.on(channel, handler);
    return () => {
      ipcRenderer.removeListener(channel, handler);
    };
  };
}

const bridge: Bridge = {
  platform: process.platform === "darwin" ? "darwin" : "linux",
  actions: {
    add: (task) => ipcRenderer.invoke(CH.actionAdd, task),
    edit: (id, changes) => ipcRenderer.invoke(CH.actionEdit, id, changes),
    approve: (id, expected, note) => ipcRenderer.invoke(CH.actionApprove, id, expected, note),
    sendBack: (id, expected, note, retry) => ipcRenderer.invoke(CH.actionSendBack, id, expected, note, retry),
    requeue: (id, expected, retry) => ipcRenderer.invoke(CH.actionRequeue, id, expected, retry),
    continueTask: (id, expected, note, retry) => ipcRenderer.invoke(CH.actionContinue, id, expected, note, retry),
    cancel: (id, expected, reason) => ipcRenderer.invoke(CH.actionCancel, id, expected, reason),
    remove: (id, options) => ipcRenderer.invoke(CH.actionRemove, id, options),
    restore: (id) => ipcRenderer.invoke(CH.actionRestore, id),
    setModel: (agent, effort, change) => ipcRenderer.invoke(CH.actionSetModel, agent, effort, change),
    setAgentEnabled: (agent, enabled) => ipcRenderer.invoke(CH.actionSetAgentEnabled, agent, enabled),
    setConfig: (key, value) => ipcRenderer.invoke(CH.actionSetConfig, key, value),
    setArchitect: (choice) => ipcRenderer.invoke(CH.actionSetArchitect, choice),
    move: (id, place) => ipcRenderer.invoke(CH.actionMove, id, place),
    addAgent: (agent) => ipcRenderer.invoke(CH.actionAddAgent, agent),
    removeAgent: (agent) => ipcRenderer.invoke(CH.actionRemoveAgent, agent),
  },
  board: {
    current: () => ipcRenderer.invoke(CH.boardCurrent),
    onChange: listen(CH.boardChange),
  },
  team: {
    start: () => ipcRenderer.invoke(CH.teamStart),
    stop: () => ipcRenderer.invoke(CH.teamStop),
    state: () => ipcRenderer.invoke(CH.teamState),
    output: (agent) => ipcRenderer.invoke(CH.teamOutput, agent),
    onState: listen(CH.teamOnState),
    onEvent: listen(CH.teamOnEvent),
  },
  architect: {
    state: () => ipcRenderer.invoke(CH.architectState),
    start: (size, goal, chat) =>
      ipcRenderer.invoke(CH.architectStart, size, goal, chat).catch((error: Error) => {
        // Only the reason, without what Electron puts in front of it.
        throw new Error(error.message.replace(/^Error invoking remote method '[^']*': (Error: )?/, ""));
      }),
    stop: () => ipcRenderer.invoke(CH.architectStop),
    forgetChat: (id) => ipcRenderer.invoke(CH.architectForgetChat, id),
    sendGoal: (text) => ipcRenderer.invoke(CH.architectSendGoal, text),
    openPhone: () => ipcRenderer.invoke(CH.architectOpenPhone),
    history: () => ipcRenderer.invoke(CH.architectHistory),
    write: (data) => ipcRenderer.send(CH.architectWrite, data),
    resize: (cols, rows) => ipcRenderer.send(CH.architectResize, cols, rows),
    drawn: (characters) => ipcRenderer.send(CH.architectDrawn, characters),
    onData: listen(CH.architectOnData),
    onState: listen(CH.architectOnState),
    nudges: () => ipcRenderer.invoke(CH.architectNudges),
    onNudges: listen(CH.architectOnNudges),
    answerNudge: (id, send) => ipcRenderer.invoke(CH.architectAnswerNudge, id, send),
  },
  task: {
    log: (id) => ipcRenderer.invoke(CH.taskLog, id),
    changes: (id) => ipcRenderer.invoke(CH.taskChanges, id),
  },
  projects: {
    list: () => ipcRenderer.invoke(CH.projectsList),
    current: () => ipcRenderer.invoke(CH.projectsCurrent),
    choose: () => ipcRenderer.invoke(CH.projectsChoose),
    inspect: (folder) => ipcRenderer.invoke(CH.projectsInspect, folder),
    open: (folder) => ipcRenderer.invoke(CH.projectsOpen, folder),
    close: () => ipcRenderer.invoke(CH.projectsClose),
    remove: (folder) => ipcRenderer.invoke(CH.projectsRemove, folder),
    onOpen: listen(CH.projectsOnOpen),
  },
  tools: {
    discover: () => ipcRenderer.invoke(CH.toolsDiscover),
    localModels: () => ipcRenderer.invoke(CH.toolsLocalModels),
    matchLocal: () => ipcRenderer.invoke(CH.toolsMatchLocal),
  },
  app: {
    copy: (text) => ipcRenderer.invoke(CH.appCopy, text),
    onQuitRequest: (listener) =>
      listenVoid(CH.appQuitRequest)(() => {
        listener();
        // The question is on screen. Main now waits for the user, however long it takes.
        ipcRenderer.send(CH.appQuitShown);
      }),
    answerQuit: (choice) => ipcRenderer.send(CH.appAnswerQuit, choice),
  },
};

contextBridge.exposeInMainWorld("nova", bridge);
