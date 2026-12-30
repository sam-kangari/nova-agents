// The Insights screen: board throughput, agent time, outcomes and model runs.
import { useMemo } from "react";
import type { Agent } from "../../shared/types.ts";
import { Icon, Mark, Who } from "../components/icons.tsx";
import { useShell } from "../context.ts";
import { lookOf } from "../lib/agents.ts";
import { plural } from "../lib/format.ts";
import { computeInsights, insightsAgents } from "../lib/insights.ts";
import type {
  AgentOutcomeRow, AgentTimeRow, InsightsRange, InsightsSummary, ModelRunRow, TimeBucket,
} from "../lib/insights.ts";
import { duration } from "../lib/time.ts";

export interface InsightsView {
  range: InsightsRange;
  agent: string;
}

interface Props {
  view: InsightsView;
  setView: (view: InsightsView) => void;
}

const RANGES: readonly [InsightsRange, string][] = [
  ["today", "Today"],
  ["7d", "7 days"],
  ["30d", "30 days"],
  ["all", "All"],
];

function agentToneVar(id: string, agents: readonly Agent[]): string {
  return `var(--agent-${lookOf(id, agents).tone})`;
}

export function InsightsScreen({ view, setView }: Props) {
  const shell = useShell();
  const { snapshot } = shell;
  const timeZone = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, []);
  const agentIds = useMemo(() => insightsAgents(snapshot.agents, snapshot.tasks), [snapshot.agents, snapshot.tasks]);

  const activeAgent = view.agent === "all" || agentIds.includes(view.agent) ? view.agent : "all";

  const summary: InsightsSummary = useMemo(
    () => computeInsights(snapshot.tasks, snapshot.agents, { range: view.range, agent: activeAgent }, snapshot.now, timeZone),
    [snapshot.tasks, snapshot.agents, view.range, activeAgent, snapshot.now, timeZone],
  );

  const subtitle = summary.boardTasks === 0
    ? "No tasks on the board yet."
    : `${plural(summary.doneCount, "task")} done, ${duration(summary.totalAgentSeconds)} agent time in ${snapshot.project.name}`;

  return (
    <div className="screen">
      <div className="toolbar drag insights-toolbar">
        <div>
          <h1>Insights</h1>
          <p className="muted">{subtitle}</p>
        </div>
        <div className="insights-filters">
          <div className="seg" role="group" aria-label="Time range">
            {RANGES.map(([id, label]) => (
              <button
                type="button"
                key={id}
                data-key={`insights-range-${id}`}
                aria-pressed={view.range === id}
                onClick={() => setView({ ...view, range: id })}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="chips" role="group" aria-label="Show one agent">
            {["all", ...agentIds].map((id) => {
              const pressed = activeAgent === id;
              return (
                <button
                  type="button"
                  key={id}
                  className="chip"
                  data-key={`insights-agent-${id}`}
                  aria-pressed={pressed}
                  onClick={() => setView({ ...view, agent: pressed || id === "all" ? "all" : id })}
                >
                  {id !== "all" ? <Mark id={id} agents={snapshot.agents} size={16} /> : <Icon name="filter" size={13} />}
                  {id === "all" ? "All" : id}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="insights-page">
        <p className="hint with-icon insights-note">
          <Icon name="info" size={13} />
          <span>Numbers cover the current board. They start again after <code className="mono">orch reset</code>, which archives it.</span>
        </p>

        <section className="insights-kpis" aria-label="Summary numbers">
          <KpiCard
            label="Tasks done"
            value={String(summary.doneCount)}
            detail={summary.doneCount > 0 ? "Approved in this range" : "None in this range"}
          />
          <KpiCard
            label="First-time approval"
            value={summary.firstTimeRate === null ? "-" : `${summary.firstTimeRate}%`}
            detail={summary.doneCount === 0
              ? "No done tasks"
              : `${summary.firstTimeCount} of ${summary.doneCount} done on the first run`}
          />
          <KpiCard
            label="Avg. time per finished task"
            value={summary.avgTaskSeconds === null ? "-" : duration(summary.avgTaskSeconds)}
            detail={summary.doneCount === 0 ? "No done tasks" : "Agent work across all runs"}
          />
          <KpiCard
            label="Total agent time"
            value={duration(summary.totalAgentSeconds)}
            detail={summary.totalRuns === 0 ? "No runs in range" : `Across ${plural(summary.totalRuns, "run")}`}
          />
        </section>

        {summary.boardTasks === 0 ? (
          <div className="blank insights-empty">
            <span className="empty-emblem"><Icon name="insights" size={26} /></span>
            <h2>No task history yet</h2>
            <p className="muted">
              Once agents run and finish tasks, charts for throughput, agent time, outcomes and models appear here.
            </p>
            <button type="button" className="btn primary" data-key="insights-go-board" onClick={() => shell.go("board")}>
              <Icon name="board" size={14} />Open Board
            </button>
          </div>
        ) : (
          <div className="insights-grid">
            <DoneOverTimeCard
              hourly={summary.hourly}
              buckets={summary.buckets}
              bucketAgents={summary.bucketAgents}
              agents={snapshot.agents}
            />
            <AgentTimeCard rows={summary.timeByAgent} agents={snapshot.agents} />
            <OutcomeCard rows={summary.outcomesByAgent} agents={snapshot.agents} />
            <RunsByModelCard rows={summary.runsByModel} agents={snapshot.agents} />
          </div>
        )}
      </div>
    </div>
  );
}

function KpiCard({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <article className="kpi-card">
      <p className="kpi-label">{label}</p>
      <p className="kpi-value">{value}</p>
      <p className="hint kpi-detail">{detail}</p>
    </article>
  );
}

function DoneOverTimeCard({
  hourly,
  buckets,
  bucketAgents,
  agents,
}: {
  hourly: boolean;
  buckets: readonly TimeBucket[];
  bucketAgents: readonly string[];
  agents: readonly Agent[];
}) {
  const hasDone = buckets.some((b) => b.total > 0);
  const maxTotal = Math.max(1, ...buckets.map((b) => b.total));
  const yMax = maxTotal <= 4 ? maxTotal : Math.ceil(maxTotal / 2) * 2;
  const tickCount = yMax <= 4 ? yMax : 4;
  const yTicks = Array.from({ length: tickCount + 1 }, (_, i) => Math.round((yMax / tickCount) * i));

  const padLeft = 28;
  const padRight = 10;
  const padTop = 20;
  const padBottom = 24;
  const plotH = 144;
  const slotW = buckets.length > 24 ? 18 : buckets.length > 10 ? 22 : 52;
  const width = Math.max(480, padLeft + padRight + buckets.length * slotW);
  const plotW = width - padLeft - padRight;
  const step = plotW / Math.max(1, buckets.length);
  const barW = Math.min(28, Math.max(8, step - 6));
  const height = padTop + plotH + padBottom;

  const labelEvery = hourly
    ? 3
    : buckets.length <= 10
      ? 1
      : buckets.length <= 20
        ? 3
        : Math.ceil(buckets.length / 6);

  const agentTotals = useMemo(() => {
    const totals = new Map<string, number>();
    for (const id of bucketAgents) totals.set(id, 0);
    for (const bucket of buckets) {
      for (const id of bucketAgents) {
        totals.set(id, (totals.get(id) ?? 0) + (bucket.byAgent[id] ?? 0));
      }
    }
    return totals;
  }, [buckets, bucketAgents]);

  return (
    <section className="chart-card" aria-labelledby="chart-done-title">
      <div className="chart-head">
        <div>
          <h2 id="chart-done-title">Tasks done over time</h2>
          <p className="hint">{hourly ? "By local hour today, stacked by agent" : "By local calendar day, stacked by agent"}</p>
        </div>
        {hasDone && (
          <ul className="chart-legend" aria-label="Agents in chart">
            {bucketAgents.map((id) => (
              <li key={id} className="legend-item">
                <span className="legend-dot" style={{ background: agentToneVar(id, agents) }} aria-hidden="true" />
                <span>{id}</span>
                <span className="muted legend-count">{agentTotals.get(id) ?? 0}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {!hasDone ? (
        <p className="chart-empty muted">No tasks done in this range.</p>
      ) : (
        <>
          <div className="insights-svg-wrap">
            <svg
              className="insights-svg"
              viewBox={`0 0 ${width} ${height}`}
              role="img"
              aria-label={`Tasks done over time across ${buckets.length} ${hourly ? "hours" : "days"}`}
            >
              {yTicks.map((tick) => {
                const y = padTop + plotH - (tick / yMax) * plotH;
                return (
                  <g key={tick}>
                    <line className="chart-grid" x1={padLeft} x2={width - padRight} y1={y} y2={y} />
                    <text className="chart-axis-text" x={padLeft - 6} y={y + 3} textAnchor="end">{tick}</text>
                  </g>
                );
              })}

              {buckets.map((bucket, index) => {
                const cx = padLeft + index * step + step / 2;
                const x = cx - barW / 2;
                let yCursor = padTop + plotH;
                const showLabel = index % labelEvery === 0 || index === buckets.length - 1;
                return (
                  <g key={bucket.key}>
                    {bucketAgents.map((id) => {
                      const count = bucket.byAgent[id] ?? 0;
                      if (count <= 0) return null;
                      const segH = (count / yMax) * plotH;
                      yCursor -= segH;
                      return (
                        <rect
                          key={id}
                          className="chart-bar-seg"
                          x={x}
                          y={yCursor}
                          width={barW}
                          height={Math.max(2, segH)}
                          rx={2}
                          fill={agentToneVar(id, agents)}
                        />
                      );
                    })}
                    {bucket.total > 0 && (
                      <text className="chart-bar-val" x={cx} y={Math.max(12, yCursor - 4)} textAnchor="middle">
                        {bucket.total}
                      </text>
                    )}
                    {showLabel && (
                      <text className="chart-axis-text" x={cx} y={padTop + plotH + 16} textAnchor="middle">
                        {bucket.shortLabel}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          </div>

          <table className="sr">
            <caption>Tasks done over time</caption>
            <thead>
              <tr>
                <th scope="col">{hourly ? "Hour" : "Day"}</th>
                {bucketAgents.map((id) => <th scope="col" key={id}>{id}</th>)}
                <th scope="col">Total</th>
              </tr>
            </thead>
            <tbody>
              {buckets.map((bucket) => (
                <tr key={bucket.key}>
                  <th scope="row">{bucket.label}</th>
                  {bucketAgents.map((id) => <td key={id}>{bucket.byAgent[id] ?? 0}</td>)}
                  <td>{bucket.total}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

function AgentTimeCard({ rows, agents }: { rows: readonly AgentTimeRow[]; agents: readonly Agent[] }) {
  const maxSeconds = Math.max(1, ...rows.map((r) => r.seconds));
  return (
    <section className="chart-card" aria-labelledby="chart-time-title">
      <div className="chart-head">
        <div>
          <h2 id="chart-time-title">Agent time per agent</h2>
          <p className="hint">Work across runs overlapping this range</p>
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="chart-empty muted">No agent runs in this range.</p>
      ) : (
        <>
          <ul className="hbar-list">
            {rows.map((row) => {
              const pct = row.seconds > 0 ? Math.max(2, (row.seconds / maxSeconds) * 100) : 0;
              return (
                <li key={row.agent} className="hbar-row">
                  <div className="hbar-top">
                    <Who id={row.agent} agents={agents} size={16} />
                    <span className="hbar-val">
                      <strong>{duration(row.seconds)}</strong>
                      <span className="muted"> ({plural(row.runs, "run")})</span>
                    </span>
                  </div>
                  <div className="hbar-track" aria-hidden="true">
                    <span className="hbar-fill" style={{ width: `${pct}%`, background: agentToneVar(row.agent, agents) }} />
                  </div>
                </li>
              );
            })}
          </ul>

          <table className="sr">
            <caption>Agent time per agent</caption>
            <thead>
              <tr>
                <th scope="col">Agent</th>
                <th scope="col">Agent time</th>
                <th scope="col">Runs</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.agent}>
                  <th scope="row">{row.agent}</th>
                  <td>{duration(row.seconds)}</td>
                  <td>{row.runs}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

function OutcomeCard({ rows, agents }: { rows: readonly AgentOutcomeRow[]; agents: readonly Agent[] }) {
  const maxTotal = Math.max(1, ...rows.map((r) => r.total));
  return (
    <section className="chart-card" aria-labelledby="chart-outcome-title">
      <div className="chart-head">
        <div>
          <h2 id="chart-outcome-title">Outcome per agent</h2>
          <p className="hint">Tasks finished, failed or cancelled</p>
        </div>
        {rows.length > 0 && (
          <ul className="chart-legend" aria-label="Outcome colours">
            <li className="legend-item outcome-done"><Icon name="done" size={12} /><span>Done</span></li>
            <li className="legend-item outcome-failed"><Icon name="failed" size={12} /><span>Failed</span></li>
            <li className="legend-item outcome-cancelled"><Icon name="cancelled" size={12} /><span>Cancelled</span></li>
          </ul>
        )}
      </div>

      {rows.length === 0 ? (
        <p className="chart-empty muted">No finished, failed or cancelled tasks in this range.</p>
      ) : (
        <>
          <ul className="hbar-list">
            {rows.map((row) => {
              const scale = (count: number) => (count > 0 ? `${(count / maxTotal) * 100}%` : "0%");
              return (
                <li key={row.agent} className="hbar-row">
                  <div className="hbar-top">
                    <Who id={row.agent} agents={agents} size={16} />
                    <span className="outcome-counts">
                      <span className="outcome-done">{row.done} done</span>
                      <span className="outcome-failed">{row.failed} failed</span>
                      <span className="outcome-cancelled">{row.cancelled} cancelled</span>
                    </span>
                  </div>
                  <div className="hbar-track stacked" aria-hidden="true">
                    {row.done > 0 && <span className="hbar-seg seg-done" style={{ width: scale(row.done) }} />}
                    {row.failed > 0 && <span className="hbar-seg seg-failed" style={{ width: scale(row.failed) }} />}
                    {row.cancelled > 0 && <span className="hbar-seg seg-cancelled" style={{ width: scale(row.cancelled) }} />}
                  </div>
                </li>
              );
            })}
          </ul>

          <table className="sr">
            <caption>Outcome per agent</caption>
            <thead>
              <tr>
                <th scope="col">Agent</th>
                <th scope="col">Done</th>
                <th scope="col">Failed</th>
                <th scope="col">Cancelled</th>
                <th scope="col">Total</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.agent}>
                  <th scope="row">{row.agent}</th>
                  <td>{row.done}</td>
                  <td>{row.failed}</td>
                  <td>{row.cancelled}</td>
                  <td>{row.total}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

function RunsByModelCard({ rows, agents }: { rows: readonly ModelRunRow[]; agents: readonly Agent[] }) {
  const maxRuns = Math.max(1, ...rows.map((r) => r.runs));
  return (
    <section className="chart-card" aria-labelledby="chart-model-title">
      <div className="chart-head">
        <div>
          <h2 id="chart-model-title">Runs per model</h2>
          <p className="hint">Runs overlapping this range</p>
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="chart-empty muted">No runs in this range.</p>
      ) : (
        <>
          <ul className="hbar-list">
            {rows.map((row) => {
              const pct = Math.max(2, (row.runs / maxRuns) * 100);
              return (
                <li key={`${row.recorded ? "m" : "u"}-${row.model}`} className="hbar-row">
                  <div className="hbar-top">
                    <span className={row.recorded ? "mono clip" : "muted clip"}>{row.model}</span>
                    <span className="hbar-val">
                      <strong>{plural(row.runs, "run")}</strong>
                      <span className="muted"> ({duration(row.seconds)})</span>
                    </span>
                  </div>
                  <div className="hbar-track" aria-hidden="true">
                    <span className="hbar-fill" style={{ width: `${pct}%`, background: agentToneVar(row.agent, agents) }} />
                  </div>
                </li>
              );
            })}
          </ul>

          <table className="sr">
            <caption>Runs per model</caption>
            <thead>
              <tr>
                <th scope="col">Model</th>
                <th scope="col">Runs</th>
                <th scope="col">Agent time</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={`${row.recorded ? "m" : "u"}-${row.model}`}>
                  <th scope="row">{row.model}</th>
                  <td>{row.runs}</td>
                  <td>{duration(row.seconds)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
