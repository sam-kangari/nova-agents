// The window: the welcome screen or one open project, and the question before quitting.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ArchitectState, BoardState, Bridge, OpenProject, QuitChoice, Snapshot } from "../shared/types.ts";
import { focusKey, focusLost, focusSoon, keyOfActive } from "./components/focus.ts";
import { useArchitect, useBoard, useLastLines, useTeam, useTheme } from "./components/hooks.ts";
import type { Theme } from "./components/hooks.ts";
import { Who } from "./components/icons.tsx";
import { OverlayProvider, useOverlays } from "./components/overlays.tsx";
import { Banner, Rail } from "./components/rail.tsx";
import { ShellContext } from "./context.ts";
import type { OpenTask, Screen, Shell, Tab } from "./context.ts";
import { isClaudeWorker } from "./lib/agents.ts";
import { plural } from "./lib/format.ts";
import { byQueueOrder } from "./lib/queue.ts";
import { runState } from "./lib/team.ts";
import { AgentsScreen } from "./screens/agents.tsx";
import { BoardScreen, focusColumn } from "./screens/board.tsx";
import type { BoardView } from "./screens/board.tsx";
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
  theme?: Theme;
}

export function App({ bridge, start = {} }: { bridge: Bridge; start?: Start }) {
  const [theme, setTheme] = useTheme(start.theme);
  const [project, setProject] = useState<OpenProject | null | undefined>(undefined);
  const refresh = useCallback(() => void bridge.projects.current().then(setProject), []);

  useEffect(() => {
    let heard = false;
    const off = bridge.projects.onOpen((next) => {
      heard = true;
      setProject(next);
    });
    void bridge.projects.current().then((first) => { if (!heard) setProject(first); });
    return off;
  }, []);

  return (
    <OverlayProvider>
      {project === undefined && <div className="loading drag" />}
      {project === null && <Welcome bridge={bridge} onOpened={refresh} />}
      {project && (
        <ProjectWindow key={project.path} bridge={bridge} start={start} theme={theme} setTheme={setTheme} onClosed={refresh} />
      )}
      <QuitQuestion bridge={bridge} />
    </OverlayProvider>
  );
}

function QuitQuestion({ bridge }: { bridge: Bridge }) {
  const { confirm } = useOverlays();
  useEffect(() => bridge.app.onQuitRequest(() => {
    const ask = (board: BoardState | null) => {
      const snapshot = board?.snapshot;
      const running = snapshot?.tasks.filter((t) => t.status === "running").sort(byQueueOrder) ?? [];
      const answer = (choice: QuitChoice) => () => bridge.app.answerQuit(choice);
      confirm({
        title: running.length ? `${plural(running.length, "task is", "tasks are")} still running` : "Agents are still working",
        text: "Keep running: the window closes and the team works on, from the menu bar. Stop and requeue: the agents stop now and these tasks wait in the queue.",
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
  const [board] = useBoard(props.bridge);
  const snapshot = board?.snapshot;
  if (!snapshot) {
    return (
      <div className="loading drag" role="status">
        <p className="wrap">{board?.error ? `The board could not be read: ${board.error}` : "Reading the board..."}</p>
      </div>
    );
  }
  return <Project {...props} snapshot={snapshot} stale={board.stale} />;
}

function Project({ bridge, start, theme, setTheme, onClosed, snapshot, stale }:
  ProjectProps & { snapshot: Snapshot; stale: boolean }) {
  const [teamState] = useTeam(bridge);
  const [architect, setArchitect] = useArchitect(bridge);
  const lines = useLastLines(bridge, snapshot.agents);
  const { toast } = useOverlays();
  const [screen, setScreen] = useState<Screen>(start.screen ?? "team");
  const [open, setOpen] = useState<OpenTask | null>(null);
  const [adding, setAdding] = useState(false);
  const [view, setView] = useState<BoardView>({ search: "", filter: "all", cancelled: false });
  const drafts = useMemo(() => new Map<string, unknown>(), []);
  const opener = useRef<string | null>(null);
  const tasks = useRef(snapshot.tasks);
  tasks.current = snapshot.tasks;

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
    applyArchitect: setArchitect,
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
      setOpen({ id, tab: options?.tab ?? defaultTab(task), mode: options?.mode ?? "view" });
      if (open) setTimeout(() => document.getElementById("drawer-title")?.focus());
    },
    setOpen,
    closeTask,
    newTask: () => setAdding(true),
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
      const next = ({ "1": "team", "2": "board", "3": "agents" } as Record<string, Screen>)[event.key];
      if (next) {
        setScreen(next);
        focusSoon(`nav-${next}`);
      } else if (event.key === "n" || event.key === "N") {
        event.preventDefault();
        setAdding(true);
      } else if (event.key === "/") {
        event.preventDefault();
        setScreen("board");
        focusSoon("search");
      }
    };
    document.addEventListener("keydown", keys);
    return () => document.removeEventListener("keydown", keys);
  }, []);

  return (
    <ShellContext.Provider value={shell}>
      <Window screen={screen} view={view} setView={setView} go={go} />
      {openTask && open && <Drawer key={open.id} task={openTask} open={open} />}
      {adding && <NewTaskSheet onClose={() => setAdding(false)} />}
    </ShellContext.Provider>
  );
}

function Window({ screen, view, setView, go }: {
  screen: Screen; view: BoardView; setView: (view: BoardView) => void; go: (screen: Screen) => void;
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
        <TeamScreen hidden={screen !== "team"} openColumn={(stage) => {
          go("board");
          setTimeout(() => focusColumn(stage));
        }} />
        {screen === "board" && (
          <BoardScreen view={view} setView={setView} onGiveGoal={() => {
            go("team");
            setTimeout(() => document.getElementById("goal")?.focus());
          }} />
        )}
        {screen === "agents" && <AgentsScreen />}
      </main>
    </div>
  );
}
