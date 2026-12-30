// The window: the welcome screen or one open project, and the question before quitting.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BoardState, Bridge, OpenProject, QuitChoice, Snapshot } from "../shared/types.ts";
import { focusKey, focusLost, focusSoon, keyOfActive } from "./components/focus.ts";
import { errorText, useArchitect, useBoard, useLastLines, useTeam, useTheme } from "./components/hooks.ts";
import type { Theme } from "./components/hooks.ts";
import { Who } from "./components/icons.tsx";
import { OverlayProvider, useOverlays } from "./components/overlays.tsx";
import { Banner, Rail } from "./components/rail.tsx";
import { Shortcuts } from "./components/shortcuts.tsx";
import { createTaskLock, TaskLockContext } from "./components/task-lock.ts";
import { ShellContext } from "./context.ts";
import type { OpenTask, Screen, Shell, Tab } from "./context.ts";
import { isClaudeWorker } from "./lib/agents.ts";
import { plural } from "./lib/format.ts";
import { byQueueOrder } from "./lib/queue.ts";
import { runState } from "./lib/team.ts";
import { AgentsScreen } from "./screens/agents.tsx";
import { BoardScreen, focusColumn } from "./screens/board.tsx";
import type { BoardView } from "./screens/board.tsx";
import { HistoryScreen } from "./screens/history.tsx";
import type { HistoryView } from "./screens/history.tsx";
import { InsightsScreen } from "./screens/insights.tsx";
import type { InsightsView } from "./screens/insights.tsx";
import { NewTaskSheet } from "./screens/new-task.tsx";
import { TeamScreen } from "./screens/team.tsx";
import { Welcome } from "./screens/welcome.tsx";
import { defaultTab, Drawer } from "./task/drawer.tsx";

/** Where the window starts. Only the preview page uses it. */
export interface Start {
  screen?: Screen;
  task?: string;
  tab?: Tab;
  newTask?: boolean;
  show?: HistoryView["show"];
  theme?: Theme;
}

export function App({ bridge, start = {} }: { bridge: Bridge; start?: Start }) {
  const [theme, setTheme] = useTheme(start.theme);
  const [project, setProject] = useState<OpenProject | null | undefined>(undefined);
  const [projectError, setProjectError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);

  const readProject = useCallback(() => {
    setRetrying(true);
    setProjectError(null);
    return bridge.projects.current().then(
      (next) => {
        setProjectError(null);
        setProject(next);
      },
      (error: unknown) => setProjectError(errorText(error)),
    ).finally(() => setRetrying(false));
  }, [bridge]);

  useEffect(() => {
    let heard = false;
    let gone = false;
    const off = bridge.projects.onOpen((next) => {
      heard = true;
      setProjectError(null);
      setProject(next);
    });
    void bridge.projects.current().then(
      (first) => { if (!heard && !gone) setProject(first); },
      (error: unknown) => { if (!heard && !gone) setProjectError(errorText(error)); },
    );
    return () => {
      gone = true;
      off();
    };
  }, [bridge]);

  return (
    <OverlayProvider resetKey={project?.path ?? null}>
      {project === undefined && (
        projectError ? (
          <div className="loading drag" role="alert">
            <div className="error-screen">
              <h1>Could not load the project</h1>
              <p className="wrap">{projectError}</p>
              <div className="row">
                <button type="button" className="btn primary" data-key="retry" disabled={retrying} onClick={() => void readProject()}>
                  {retrying ? "Trying..." : "Try again"}
                </button>
                <button type="button" className="btn" data-key="reload" onClick={() => location.reload()}>
                  Load again
                </button>
              </div>
            </div>
          </div>
        ) : <div className="loading drag" />
      )}
      {project === null && <Welcome bridge={bridge} onOpened={() => void readProject()} />}
      {project && (
        <ProjectWindow key={project.path} bridge={bridge} start={start} theme={theme} setTheme={setTheme} onClosed={() => void readProject()} />
      )}
      <Shortcuts />
      <QuitQuestion bridge={bridge} />
    </OverlayProvider>
  );
}

function QuitQuestion({ bridge }: { bridge: Bridge }) {
  const { confirm } = useOverlays();
  const asking = useRef(false);
  useEffect(() => bridge.app.onQuitRequest(() => {
    if (asking.current) return;
    asking.current = true;
    const ask = (board: BoardState | null) => {
      const snapshot = board?.snapshot;
      const running = snapshot?.tasks.filter((t) => t.status === "running").sort(byQueueOrder) ?? [];
      const answer = (choice: QuitChoice) => () => {
        asking.current = false;
        bridge.app.answerQuit(choice);
      };
      confirm({
        locked: true,
        title: running.length ? `${plural(running.length, "task is", "tasks are")} still running` : "Agents are still working",
        text: bridge.platform === "darwin"
          ? "Keep running: the window closes and the team works on, from the menu bar. Stop and requeue: the agents stop now and these tasks wait in the queue."
          : "Keep running: the window minimizes and the team works on. Stop and requeue: the agents stop now and these tasks wait in the queue.",
        list: running.length > 0 && (
          <ul className="alert-list">
            {running.map((t) => (
              <li className="row" key={t.id}><Who id={t.to} agents={snapshot!.agents} /><span className="clip grow">{t.title}</span></li>
            ))}
          </ul>
        ),
        actions: [
          { label: "Cancel", run: answer("cancel") },
          { label: "Stop and requeue", run: answer("stop") },
          { label: "Keep running", cls: "primary", focus: true, run: answer("keep") },
        ],
        onCancel: answer("cancel"),
      });
    };
    void bridge.board.current().then(ask, () => ask(null));
  }), []);
  return null;
}

interface ProjectProps {
  bridge: Bridge;
  start: Start;
  theme: Theme;
  setTheme: (theme: Theme) => void;
  onClosed: () => void;
}

function ProjectWindow(props: ProjectProps) {
  const [board, setBoard] = useBoard(props.bridge);
  const [busy, setBusy] = useState(false);
  const [closeError, setCloseError] = useState("");
  const snapshot = board?.snapshot;
  if (!snapshot) {
    if (board && (board.error || board.stale)) {
      const retry = () => {
        if (busy) return;
        setBusy(true);
        setCloseError("");
        void props.bridge.board.current().then(
          (next) => setBoard(next),
          (error: unknown) => setBoard({ snapshot: null, stale: true, error: errorText(error) }),
        ).finally(() => setBusy(false));
      };
      const changeProject = () => {
        if (busy) return;
        setBusy(true);
        setCloseError("");
        void props.bridge.projects.close().then(
          (result) => {
            if (result.ok) props.onClosed();
            else setCloseError(result.message);
          },
          (error: unknown) => setCloseError(errorText(error)),
        ).finally(() => setBusy(false));
      };
      return (
        <div className="loading drag" role="alert">
          <div className="error-screen">
            <h1>The board could not be read</h1>
            <p className="wrap">{board.error || "The engine did not answer."}</p>
            {closeError && <p className="error wrap">{closeError}</p>}
            <div className="row">
              <button type="button" className="btn primary" data-key="retry" disabled={busy} onClick={retry}>
                {busy ? "Trying..." : "Try again"}
              </button>
              <button type="button" className="btn" data-key="change-project" disabled={busy} onClick={changeProject}>
                Change project
              </button>
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className="loading drag" role="status">
        <p className="wrap">Reading the board...</p>
      </div>
    );
  }
  return <Project {...props} snapshot={snapshot} stale={board.stale} />;
}

function Project({ bridge, start, theme, setTheme, onClosed, snapshot, stale }:
  ProjectProps & { snapshot: Snapshot; stale: boolean }) {
  const [teamState] = useTeam(bridge);
  const [architect] = useArchitect(bridge);
  const lines = useLastLines(bridge, snapshot.agents);
  const { toast } = useOverlays();
  const [screen, setScreen] = useState<Screen>(start.screen ?? "team");
  const [open, setOpen] = useState<OpenTask | null>(null);
  const [adding, setAdding] = useState(false);
  const [view, setView] = useState<BoardView>({ search: "", filter: "all", cancelled: false });
  const [historyView, setHistoryView] = useState<HistoryView>(
    { show: start.show ?? "tasks", search: "", agent: "all", outcome: "all" });
  const [insightsView, setInsightsView] = useState<InsightsView>({ range: "7d", agent: "all" });
  /** A saved chat the Team screen still has to open. */
  const [chatRequest, setChatRequest] = useState<string | null>(null);
  const drafts = useMemo(() => new Map<string, unknown>(), []);
  const taskLock = useMemo(() => createTaskLock(), []);
  const prevSnapshot = useRef(snapshot);
  const opener = useRef<string | null>(null);
  const tasks = useRef(snapshot.tasks);
  tasks.current = snapshot.tasks;
  const screenRef = useRef(screen);
  screenRef.current = screen;

  useEffect(() => () => taskLock.clear(), [taskLock]);
  useEffect(() => {
    if (prevSnapshot.current === snapshot) return;
    prevSnapshot.current = snapshot;
    taskLock.onSnapshot();
  }, [snapshot, taskLock]);

  const team = runState(teamState ?? { status: "off" }, snapshot.team);
  const openTask = open && snapshot.tasks.find((t) => t.id === open.id);

  const go = (next: Screen) => {
    setScreen(next);
    if (focusLost()) focusSoon(`nav-${next}`);
  };

  const closeTask = () => {
    const from = opener.current;
    const id = open?.id;
    setOpen(null);
    setTimeout(() => {
      if (!focusKey(from) && !focusKey(`card-${id}`) && focusLost()) document.getElementById("main")?.focus();
    });
  };

  const shell: Shell = {
    bridge,
    snapshot,
    stale,
    canWrite: !stale,
    team,
    architect,
    lines,
    theme,
    setTheme,
    screen,
    go,
    open,
    openTask(id, options) {
      const task = tasks.current.find((t) => t.id === id);
      if (!task) return;
      if (!open) opener.current = keyOfActive();
      setOpen({ id, tab: options?.tab ?? defaultTab(task), mode: options?.mode ?? "view", focus: options?.focus });
      if (open) setTimeout(() => document.querySelector<HTMLElement>(options?.focus ?? "#drawer-title")?.focus());
    },
    setOpen,
    closeTask,
    newTask: () => setAdding(true),
    continueChat(id) {
      setChatRequest(id);
      go("team");
    },
    switchProject() {
      void bridge.projects.close().then((result) => {
        if (result.ok) onClosed();
        else toast(result.message, { bad: true });
      }, (error: Error) => toast(error.message, { bad: true }));
    },
    offInApp: (agent) => agent !== undefined && team.status !== "busy" && isClaudeWorker(agent),
    drafts,
  };

  // A task that was removed takes its panel with it.
  useEffect(() => {
    if (open && !openTask) closeTask();
  }, [open, openTask]);

  useEffect(() => {
    if (start.newTask) setAdding(true);
    if (start.task) shell.openTask(start.task, { tab: start.tab });
  }, []);

  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      if (document.querySelector("dialog[open], [role=menu]")) return;
      if ((event.target as Element).matches("input, textarea, select")) return;
      const next = ({ "1": "team", "2": "board", "3": "history", "4": "agents", "5": "insights" } as Record<string, Screen>)[event.key];
      if (next) {
        setScreen(next);
        focusSoon(`nav-${next}`);
      } else if (event.key === "n" || event.key === "N") {
        event.preventDefault();
        setAdding(true);
      } else if (event.key === "/") {
        event.preventDefault();
        if (screenRef.current !== "history") setScreen("board");
        focusSoon("search");
      }
    };
    document.addEventListener("keydown", keys);
    return () => document.removeEventListener("keydown", keys);
  }, []);

  return (
    <TaskLockContext.Provider value={taskLock}>
      <ShellContext.Provider value={shell}>
        <Window
          screen={screen}
          view={view}
          setView={setView}
          historyView={historyView}
          setHistoryView={setHistoryView}
          insightsView={insightsView}
          setInsightsView={setInsightsView}
          go={go}
          chatRequest={chatRequest}
          onChatRequest={() => setChatRequest(null)}
        />
        {openTask && open && <Drawer key={open.id} task={openTask} open={open} />}
        {adding && <NewTaskSheet onClose={() => setAdding(false)} />}
      </ShellContext.Provider>
    </TaskLockContext.Provider>
  );
}

function Window({ screen, view, setView, historyView, setHistoryView, insightsView, setInsightsView, go, chatRequest, onChatRequest }: {
  screen: Screen;
  view: BoardView;
  setView: (view: BoardView) => void;
  historyView: HistoryView;
  setHistoryView: (view: HistoryView) => void;
  insightsView: InsightsView;
  setInsightsView: (view: InsightsView) => void;
  go: (screen: Screen) => void;
  chatRequest: string | null;
  onChatRequest: () => void;
}) {
  return (
    <div className="shell">
      <a className="skip" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById("main")?.focus(); }}>
        Skip to content
      </a>
      <Rail />
      <main id="main" className={`main screen-${screen}`} tabIndex={-1}>
        <Banner />
        {/* Always there, so that the terminal stays alive on other screens. */}
        <TeamScreen hidden={screen !== "team"} chatRequest={chatRequest} onChatRequest={onChatRequest}
          openColumn={(stage) => {
            go("board");
            setTimeout(() => focusColumn(stage));
          }} />
        {screen === "board" && (
          <BoardScreen view={view} setView={setView} onGiveGoal={() => {
            go("team");
            setTimeout(() => document.getElementById("goal")?.focus());
          }} />
        )}
        {screen === "history" && <HistoryScreen view={historyView} setView={setHistoryView} />}
        {screen === "agents" && <AgentsScreen />}
        {screen === "insights" && <InsightsScreen view={insightsView} setView={setInsightsView} />}
      </main>
    </div>
  );
}
