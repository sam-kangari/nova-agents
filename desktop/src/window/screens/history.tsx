// The History screen: finished, failed and cancelled tasks, newest first, grouped by
// day, and the saved chats with the architect.
import { memo, useMemo } from "react";
import type { Agent } from "../../shared/types.ts";
import { focusKey } from "../components/focus.ts";
import { Icon, Mark, Pill, Who } from "../components/icons.tsx";
import type { IconName } from "../components/icons.tsx";
import { useMotion } from "../components/motion.ts";
import { useShell } from "../context.ts";
import { chatList } from "../lib/chats.ts";
import { plural } from "../lib/format.ts";
import { isPast, localDayKey, pastGroups } from "../lib/past.ts";
import type { OutcomeFilter, PastItem } from "../lib/past.ts";
import { duration } from "../lib/time.ts";
import { NEXT_NOTE } from "../task/conversation.tsx";
import { ChatList } from "./chats.tsx";

export interface HistoryView {
  show: "tasks" | "chats";
  search: string;
  agent: string;
  outcome: OutcomeFilter;
}

interface Props {
  view: HistoryView;
  setView: (view: HistoryView) => void;
}

const SHOWS: readonly [HistoryView["show"], string, IconName][] = [
  ["tasks", "Tasks", "tasks"],
  ["chats", "Architect chats", "chat"],
];

const OUTCOMES: readonly [OutcomeFilter, string, IconName][] = [
  ["all", "All", "filter"],
  ["done", "Done", "done"],
  ["failed", "Failed", "failed"],
  ["cancelled", "Cancelled", "cancelled"],
];

export function HistoryScreen({ view, setView }: Props) {
  const shell = useShell();
  const { snapshot } = shell;
  const motion = useMotion();
  const todayKey = localDayKey(snapshot.now);
  const chats = useMemo(() => chatList(snapshot.architect), [snapshot.architect]);
  const showChats = chats !== null && view.show === "chats";

  const totalPast = useMemo(
    () => snapshot.tasks.reduce((count, task) => count + (isPast(task) ? 1 : 0), 0),
    [snapshot.tasks],
  );

  const agentIds = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    const pastAgents = new Set(snapshot.tasks.filter(isPast).map((task) => task.to));
    for (const agent of snapshot.agents) {
      if (agent.enabled || pastAgents.has(agent.id)) {
        seen.add(agent.id);
        list.push(agent.id);
      }
    }
    for (const id of pastAgents) {
      if (!seen.has(id)) {
        seen.add(id);
        list.push(id);
      }
    }
    return list;
  }, [snapshot.agents, snapshot.tasks]);

  // Recalculates when tasks, filters, or the calendar day change.
  const groups = useMemo(
    () => pastGroups(snapshot.tasks, view, snapshot.now),
    [snapshot.tasks, view.search, view.agent, view.outcome, todayKey],
  );

  const shownCount = useMemo(
    () => groups.reduce((count, group) => count + group.items.length, 0),
    [groups],
  );

  const subtitle = showChats
    ? chats.length ? `${plural(chats.length, "saved chat")} in ${snapshot.project.name}` : "No saved chats yet."
    : totalPast === 0
    ? "No past tasks yet."
    : shownCount === totalPast
      ? `${plural(totalPast, "past task")} in ${snapshot.project.name}`
      : `Showing ${shownCount} of ${plural(totalPast, "past task")}`;

  return (
    <div className="screen">
      <div className="toolbar drag history-toolbar">
        <div>
          <h1>History</h1>
          <p className="muted">{subtitle}</p>
        </div>
        {chats && (
          <div className="seg history-show" role="group" aria-label="What to show">
            {SHOWS.map(([id, label, icon]) => (
              <button
                type="button"
                key={id}
                data-key={`history-show-${id}`}
                aria-pressed={view.show === id}
                onClick={() => setView({ ...view, show: id })}
              >
                <Icon name={icon} size={13} />{label}
              </button>
            ))}
          </div>
        )}
        {!showChats && (
          <div className="history-filters">
            <div className="search">
              <Icon name="search" size={15} />
              <input
                type="search"
                data-key="search"
                aria-label="Search past tasks"
                placeholder="Search history  /"
                value={view.search}
                onChange={(e) => setView({ ...view, search: e.target.value })}
              />
            </div>
            <div className="chips" role="group" aria-label="Show one agent">
              {["all", ...agentIds].map((id) => {
                const pressed = view.agent === id;
                return (
                  <button
                    type="button"
                    key={id}
                    className="chip"
                    data-key={`history-agent-${id}`}
                    aria-pressed={pressed}
                    onClick={() => setView({ ...view, agent: pressed || id === "all" ? "all" : id })}
                  >
                    {id !== "all" && <Mark id={id} agents={snapshot.agents} size={16} />}
                    {id === "all" && <Icon name="filter" size={13} />}
                    {id === "all" ? "All" : id}
                  </button>
                );
              })}
            </div>
            <span className="grow" />
            <div className="seg history-outcomes" role="group" aria-label="Filter by outcome">
              {OUTCOMES.map(([id, label, icon]) => (
                <button
                  type="button"
                  key={id}
                  data-key={`history-outcome-${id}`}
                  aria-pressed={view.outcome === id}
                  onClick={() => setView({ ...view, outcome: id })}
                >
                  <Icon name={icon} size={13} />{label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {showChats ? (
        <ChatList chats={chats} />
      ) : totalPast === 0 ? (
        <div className="blank">
          <span className="empty-emblem"><Icon name="history" size={26} /></span>
          <h2>No past tasks yet</h2>
          <p className="muted">Finished, failed and cancelled tasks appear here, newest first.</p>
          <button type="button" className="btn primary" data-key="history-go-board" onClick={() => shell.go("board")}>
            <Icon name="board" size={14} />Open Board
          </button>
        </div>
      ) : groups.length === 0 ? (
        <div className="blank">
          <span className="empty-emblem"><Icon name="search" size={26} /></span>
          <h2>No matching tasks</h2>
          <p className="muted">Nothing in your history matches the current search or filters.</p>
          <button
            type="button"
            className="btn"
            data-key="history-clear"
            onClick={() => {
              setView({ ...view, search: "", agent: "all", outcome: "all" });
              setTimeout(() => focusKey("search"));
            }}
          >
            <Icon name="filter" size={14} />Clear filters
          </button>
        </div>
      ) : (
        <div className="history-page">
          {groups.map((group) => (
            <section key={group.key} className="history-day" aria-labelledby={`day-${group.key}`}>
              <h2 id={`day-${group.key}`} className="history-day-head">
                <span>{group.label}</span>
                <span className="count">{group.items.length}</span>
              </h2>
              <ul className="history-list">
                {group.items.map((item) => (
                  <HistoryRow
                    key={item.task.id}
                    item={item}
                    agents={snapshot.agents}
                    onOpen={shell.openTask}
                    fresh={motion.arrived(item.task.id) === "done"}
                  />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

const HistoryRow = memo(function HistoryRow({
  item,
  agents,
  onOpen,
  fresh,
}: {
  item: PastItem;
  agents: readonly Agent[];
  onOpen: (id: string, options?: { tab?: "history"; focus?: string }) => void;
  /** It was finished just now. */
  fresh: boolean;
}) {
  const { task } = item;
  return (
    <li className={`history-row ${task.status}`}>
      <button
        type="button"
        className="history-open"
        data-key={`history-${task.id}`}
        onClick={() => onOpen(task.id, { tab: "history" })}
      >
        <span className="history-top">
          <span className="history-id mono">{task.id}</span>
          <span className="history-title clip">{task.title}</span>
          <Pill status={task.status} motion={fresh ? "once" : undefined} />
        </span>
        <span className="history-bottom">
          <Who id={task.to} agents={agents} size={15} />
          {item.summary && <span className="history-summary clip">{item.summary}</span>}
          <span className="history-stats">
            {item.runs > 0 && <span className="time">{duration(item.seconds)}</span>}
            <span>{plural(item.runs, "run")}</span>
          </span>
        </span>
      </button>
      <button
        type="button"
        className="btn small history-continue"
        data-key={`history-continue-${task.id}`}
        aria-label={`Continue ${task.id} ${task.title}`}
        onClick={() => onOpen(task.id, { tab: "history", focus: `#${NEXT_NOTE}` })}
      >
        <Icon name="continue" size={13} />Continue
      </button>
    </li>
  );
});
