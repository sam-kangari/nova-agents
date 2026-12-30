// Owns the active project (Engine, Board, Team, ArchitectSession, Nudges), recent projects,
// allowed folders, CLI discovery, and task log/diff reads.
import { basename, resolve } from "node:path";
import { Board } from "../core/board.ts";
import { discover } from "../core/clis.ts";
import { Engine } from "../core/engine.ts";
import { rankLocal } from "../core/local-match.ts";
import { readMachine } from "../core/machine.ts";
import type { runProcess } from "../core/process.ts";
import { engineHome, Projects } from "../core/projects.ts";
import { readTaskChanges, readTaskLog } from "../core/tasks.ts";
import { Team } from "../core/team.ts";
import { CODE_NOT_RUN } from "../shared/types.ts";
import type {
  ArchitectNudge,
  ArchitectState,
  BoardState,
  Discovery,
  LocalMatch,
  OpenProject,
  ProjectStatus,
  RecentProject,
  Result,
  Task,
  TaskChangesView,
  TeamEvent,
  TeamState,
} from "../shared/types.ts";
import { ArchitectSession } from "./architect.ts";
import type { ArchitectSessionOptions } from "./architect.ts";
import { ChatTitle } from "./chat-title.ts";
import { Nudges } from "./nudges.ts";
import { listLocalModels, probeOllama } from "./ollama.ts";
import { safeMessage } from "./validate.ts";

interface ActiveProject {
  info: OpenProject;
  engineHome: string;
  engine: Engine;
  board: Board;
  team: Team;
  architect: ArchitectSession;
  nudges: Nudges;
  chatTitle: ChatTitle;
  discovery: Discovery;
  unsubs: Array<() => void>;
}

export interface SessionEvents {
  isWindowLive: () => boolean;
  onBoardChange: (state: BoardState) => void;
  onTeamState: (state: TeamState) => void;
  onTeamEvent: (event: TeamEvent) => void;
  onArchitectData: (chunk: string) => void;
  onArchitectState: (state: ArchitectState) => void;
  onNudges: (nudges: ArchitectNudge[]) => void;
  onProjectOpen: (project: OpenProject | null) => void;
}

/** Tests pass their own. */
export interface SessionTools {
  discover?: () => Promise<Discovery>;
  readMachine?: typeof readMachine;
  run?: typeof runProcess;
  spawnPty?: ArchitectSessionOptions["spawnPty"];
}

const SWITCHING = { ok: false, message: "Another project is still opening or closing." } as const;

export class Session {
  private readonly projects: Projects;
  private readonly events: SessionEvents;
  private readonly allowedFolders = new Set<string>();
  private discoveryCache: Promise<Discovery> | null = null;
  private active: ActiveProject | null = null;
  /** True while a project is being opened or closed: one at a time. */
  private switching = false;
  private stopped = false;
  private readonly tools: SessionTools;

  constructor(userDataDir: string, events: SessionEvents, tools: SessionTools = {}) {
    this.projects = new Projects(userDataDir);
    this.events = events;
    this.tools = tools;
  }

  /** Marks a folder selected via the native folder dialog as allowed to open/inspect. */
  allowFolder(folder: string): string {
    const resolved = resolve(folder);
    this.allowedFolders.add(resolved);
    return resolved;
  }

  isFolderAllowed(folder: string): boolean {
    const resolved = resolve(folder);
    if (this.allowedFolders.has(resolved)) return true;
    return this.projects.list().some((entry) => resolve(entry.path) === resolved);
  }

  listProjects(): RecentProject[] {
    return this.projects.list();
  }

  currentProject(): OpenProject | null {
    return this.active?.info ?? null;
  }

  inspectProject(folder: string): ProjectStatus {
    const resolved = resolve(folder);
    if (!this.isFolderAllowed(resolved)) {
      throw new Error("Folder was not chosen from the dialog or recent list.");
    }
    return this.projects.inspect(resolved);
  }

  removeProject(folder: string): void {
    this.projects.remove(folder);
  }

  async discoverTools(fresh = false): Promise<Discovery> {
    if (fresh || !this.discoveryCache) {
      this.discoveryCache = (this.tools.discover ?? discover)();
    }
    return this.discoveryCache;
  }

  async localModels(): Promise<string[]> {
    const disc = await this.discoverTools(false);
    return listLocalModels(disc, this.tools.run);
  }

  async matchLocal(): Promise<LocalMatch> {
    const discovery = await this.discoverTools(true);
    const [machine, ollama] = await Promise.all([
      (this.tools.readMachine ?? readMachine)({ path: discovery.path, run: this.tools.run }),
      probeOllama(discovery, this.tools.run),
    ]);
    return rankLocal(machine, ollama.models, ollama.state);
  }

  async openProject(folder: string): Promise<{ ok: true } | { ok: false; message: string }> {
    if (this.switching) return SWITCHING;
    this.switching = true;
    try {
      return await this.open(folder);
    } finally {
      this.switching = false;
    }
  }

  private async open(folder: string): Promise<{ ok: true } | { ok: false; message: string }> {
    const resolved = resolve(folder);
    if (!this.isFolderAllowed(resolved)) {
      return { ok: false, message: "Only folders from the picker or recent list can be opened." };
    }
    if (this.active && this.isTeamActive()) {
      return { ok: false, message: "Stop the team before opening another project." };
    }
    const status = this.projects.inspect(resolved);
    if (status !== "ready") {
      return {
        ok: false,
        message:
          status === "notInstalled"
            ? "Nova Agents is not installed in this folder."
            : "Nova Agents in this folder is too old for the app.",
      };
    }

    await this.teardownActive();

    const discovery = await this.discoverTools(false);
    if (this.stopped) return { ok: false, message: "Nova Agents is quitting." };
    const home = engineHome(resolved);
    const engine = new Engine({ home, path: discovery.path });
    const board = new Board(engine);
    const team = new Team(engine);
    const info: OpenProject = { path: resolved, name: basename(resolved) || resolved };
    // A title that cannot be saved is no reason to bother anyone.
    const chatTitle = new ChatTitle((provider, id, title) => void engine.titleChat(provider, id, title).catch(() => {}));

    const architect = new ArchitectSession({
      engineHome: home,
      projectRoot: resolved,
      path: discovery.path,
      getProvider: () => board.current.snapshot?.architect.provider ?? "claude",
      isWindowLive: this.events.isWindowLive,
      spawnPty: this.tools.spawnPty,
      onData: (chunk) => this.events.onArchitectData(chunk),
      onState: (state) => {
        if (state.status === "off" || state.status === "ended") chatTitle.end(Date.now() / 1000);
        this.events.onArchitectState(state);
      },
    });

    const nudges = new Nudges(
      (text) => architect.sendGoal(text),
      (list) => this.events.onNudges(list),
    );

    const unsubs: Array<() => void> = [
      board.onChange((state) => {
        chatTitle.check(state.snapshot?.architect.chats ?? []);
        this.events.onBoardChange(state);
      }),
      board.onNudge((event) => {
        if (team.state.status === "running") nudges.add(event);
      }),
      team.onState((state) => this.events.onTeamState(state)),
      team.onEvent((event) => this.events.onTeamEvent(event)),
    ];

    const project = { info, engineHome: home, engine, board, team, architect, nudges, chatTitle, discovery, unsubs };
    this.active = project;
    this.projects.add(resolved);
    await board.start();
    if (this.active !== project) return { ok: false, message: "Nova Agents is quitting." };
    this.events.onProjectOpen(info);
    return { ok: true };
  }

  async closeProject(): Promise<{ ok: true } | { ok: false; message: string }> {
    if (this.switching) return SWITCHING;
    if (!this.active) return { ok: true };
    if (this.isTeamActive()) {
      return { ok: false, message: "Stop the team before switching projects." };
    }
    this.switching = true;
    try {
      await this.teardownActive();
      this.events.onProjectOpen(null);
    } finally {
      this.switching = false;
    }
    return { ok: true };
  }

  getEngine(): Engine {
    if (!this.active) throw new Error("No project is open.");
    return this.active.engine;
  }

  async runAction(call: (engine: Engine) => Promise<Result>): Promise<Result> {
    if (!this.active) {
      return { ok: false, code: CODE_NOT_RUN, message: "No project is open." };
    }
    try {
      return await call(this.active.engine);
    } catch (error) {
      return { ok: false, code: CODE_NOT_RUN, message: safeMessage(error, "Action failed.") };
    }
  }

  boardCurrent(): BoardState {
    return this.active?.board.current ?? { snapshot: null, stale: false, error: null };
  }

  async teamStart(): Promise<TeamState> {
    if (!this.active) return { status: "failed", message: "No project is open." };
    return this.active.team.start();
  }

  async teamStop(): Promise<TeamState> {
    if (!this.active) return { status: "off" };
    return this.active.team.stop();
  }

  teamState(): TeamState {
    return this.active?.team.state ?? { status: "off" };
  }

  teamOutput(agent: string): string[] {
    return this.active?.team.output(agent) ?? [];
  }

  architectState(): ArchitectState {
    return this.active?.architect.state ?? { status: "off" };
  }

  /** `chatId` reopens a saved chat. Only one from the current list is accepted. */
  architectStart(size: { cols: number; rows: number }, goal?: string, chatId?: string): ArchitectState {
    if (!this.active) return { status: "failed", message: "No project is open." };
    const { architect, board, chatTitle } = this.active;
    const chats = board.current.snapshot?.architect.chats;
    let chat;
    if (chatId !== undefined) {
      chat = chats?.find((c) => c.id === chatId);
      if (!chat) return architect.refuseChat("That chat is no longer in the list.");
    }
    chatTitle.drop();
    const since = Date.now() / 1000;
    const state = architect.start(size, goal, chat);
    // With a goal the engine titles the chat itself.
    if (state.status === "running" && !chat && !goal?.trim() && chats) chatTitle.begin(state.provider, since, chats);
    return state;
  }

  architectStop(): ArchitectState {
    if (!this.active) return { status: "off" };
    return this.active.architect.stop();
  }

  async architectSendGoal(text: string): Promise<Result> {
    const active = this.active;
    if (!active) return { ok: false, code: CODE_NOT_RUN, message: "No project is open." };
    const result = await active.architect.sendGoal(text);
    if (result.ok) active.chatTitle.goal(text, active.board.current.snapshot?.architect.chats ?? []);
    return result;
  }

  /** Not a goal, so the chat is not titled from it. */
  async architectOpenPhone(): Promise<Result> {
    if (!this.active) return { ok: false, code: CODE_NOT_RUN, message: "No project is open." };
    return this.active.architect.openPhone();
  }

  architectHistory(): string {
    return this.active?.architect.history() ?? "";
  }

  architectWrite(data: string): void {
    this.active?.architect.write(data);
  }

  architectResize(cols: number, rows: number): void {
    this.active?.architect.resize(cols, rows);
  }

  architectDrawn(characters: number): void {
    this.active?.architect.drawn(characters);
  }

  nudges(): ArchitectNudge[] {
    return this.active?.nudges.list() ?? [];
  }

  async answerNudge(id: number, send: boolean): Promise<Result> {
    if (!this.active) return { ok: false, code: CODE_NOT_RUN, message: "No project is open." };
    return this.active.nudges.answer(id, send);
  }

  /** The page was closed, crashed or starts again. The architect keeps running. */
  onPageGone(): void {
    this.active?.architect.onPageGone();
  }

  async taskLog(id: string): Promise<{ text: string; truncated: boolean }> {
    if (!this.active) return { text: "", truncated: false };
    return readTaskLog(this.active.engineHome, id);
  }

  async taskChanges(id: string): Promise<TaskChangesView> {
    if (!this.active) {
      return { diff: "", truncated: false, problem: "No project is open." };
    }
    const task = await this.findTask(this.active, id);
    if (!task) {
      return { diff: "", truncated: false, problem: "Task not found." };
    }
    return readTaskChanges({
      projectRoot: this.active.info.path,
      cwd: task.cwd,
      files: task.files,
      path: this.active.discovery.path,
    });
  }

  isTeamActive(): boolean {
    const status = this.active?.team.state.status;
    return status === "running" || status === "starting" || status === "stopping";
  }

  /** True when this app owns the team and at least one task is currently running. */
  hasRunningTasks(): boolean {
    if (!this.active) return false;
    const status = this.active.team.state.status;
    if (status !== "running" && status !== "starting") return false;
    return Boolean(this.active.board.current.snapshot?.tasks.some((task) => task.status === "running"));
  }

  runningTaskCount(): number {
    if (!this.active) return 0;
    return this.active.board.current.snapshot?.tasks.filter((task) => task.status === "running").length ?? 0;
  }

  /** Stops team, disposes architect synchronously, and stops board polling. */
  async stopAll(): Promise<void> {
    this.stopped = true;
    const current = this.active;
    if (!current) return;
    this.active = null;
    for (const unsub of current.unsubs) unsub();
    current.nudges.close();
    current.architect.dispose();
    await current.team.stop();
    await current.board.stop();
  }

  /** Synchronous last-resort cleanup for will-quit. */
  disposeSync(): void {
    this.active?.architect.dispose();
  }

  private async teardownActive(): Promise<void> {
    const current = this.active;
    if (!current) return;
    this.active = null;
    for (const unsub of current.unsubs) unsub();
    current.nudges.close();
    current.architect.dispose();
    await current.board.stop();
  }

  private async findTask(active: ActiveProject, id: string): Promise<Task | null> {
    const cached = active.board.current.snapshot?.tasks.find((t) => t.id === id);
    if (cached) return cached;
    const res = await active.engine.run(["show", id, "--json"]);
    if (!res.ok) return null;
    try {
      return JSON.parse(res.stdout) as Task;
    } catch {
      return null;
    }
  }
}
