// Shared progress bar for the board batch and for each running task.
import type { Task } from "../../shared/types.ts";
import { useShell } from "../context.ts";
import { since } from "../lib/format.ts";
import { boardProgress, taskProgress } from "../lib/progress.ts";
import type { TaskProgressState } from "../lib/progress.ts";
import { useNow } from "./hooks.ts";
import { Bars } from "./icons.tsx";

export interface ProgressSegment {
  tone: "done" | "review" | "running";
  value: number;
}

export interface ProgressBarProps {
  /** Accessible name of the bar. */
  label: string;
  /** Plain text value for `aria-valuetext`. */
  valueText: string;
  /** Present for determinate progress; omitted when indeterminate. */
  value?: number;
  max?: number;
  /** Multi-part bar segments; the remaining track shows the rest. */
  segments?: readonly ProgressSegment[];
  size?: "sm" | "md";
  /** Freezes an indeterminate bar when the board is stale. */
  paused?: boolean;
  className?: string;
}

/**
 * One shared progress bar. Uses `span` elements so it is valid inside both
 * buttons (cards) and regions (headers, status box).
 */
export function ProgressBar({
  label,
  valueText,
  value,
  max,
  segments,
  size = "md",
  paused = false,
  className,
}: ProgressBarProps) {
  const determinate = value !== undefined && max !== undefined && max > 0;
  const clamped = determinate ? Math.max(0, Math.min(value, max)) : undefined;
  const parts: readonly ProgressSegment[] = segments
    ?? (determinate ? [{ tone: "running", value: clamped! }] : []);

  return (
    <span
      className={`progress-track ${size}${determinate ? "" : " indeterminate"}${paused ? " paused" : ""}${className ? ` ${className}` : ""}`}
      role="progressbar"
      aria-label={label}
      aria-valuetext={valueText}
      aria-valuemin={determinate ? 0 : undefined}
      aria-valuemax={determinate ? max : undefined}
      aria-valuenow={determinate ? clamped : undefined}
    >
      {determinate ? (
        parts.map((part) => {
          const pct = Math.max(0, Math.min(100, (part.value / max!) * 100));
          return pct > 0
            ? <span key={part.tone} className={`progress-fill ${part.tone}`} style={{ width: `${pct}%` }} />
            : null;
        })
      ) : (
        <span className="progress-fill running" />
      )}
    </span>
  );
}

/** Calm progress strip for the current batch, shown at the top of Board and Team. */
export function BoardProgressBar({ tasks }: { tasks: readonly Task[] }) {
  const state = boardProgress(tasks);
  if (!state) return null;
  return (
    <div className="board-progress" data-key="board-progress">
      <ProgressBar
        label="Board progress"
        valueText={state.label}
        value={state.done}
        max={state.total}
        segments={[
          { tone: "done", value: state.done },
          { tone: "review", value: state.review },
          { tone: "running", value: state.running },
        ]}
      />
      <span className="board-progress-label">{state.label}</span>
    </div>
  );
}

interface TaskProgressProps {
  task: Task;
  /** Compact height and spacing for cards. */
  compact?: boolean;
  /** Shows the live elapsed time next to the bar. */
  showTime?: boolean;
  /** Shows the three moving bars before "Running". */
  showBars?: boolean;
}

/** Progress of one running task: reported steps, or an indeterminate bar and time spent. */
export function TaskProgressBar({ task, compact = false, showTime = true, showBars = false }: TaskProgressProps) {
  const { stale, snapshot } = useShell();
  const state = taskProgress(task);
  if (!state) return null;
  if (stale) {
    return (
      <TaskProgressView
        task={task}
        state={state}
        now={snapshot.now}
        stale
        compact={compact}
        showTime={showTime}
        showBars={showBars}
      />
    );
  }
  return (
    <TickingTaskProgress
      task={task}
      state={state}
      compact={compact}
      showTime={showTime}
      showBars={showBars}
    />
  );
}

function TickingTaskProgress(props: {
  task: Task;
  state: TaskProgressState;
  compact: boolean;
  showTime: boolean;
  showBars: boolean;
}) {
  const now = useNow();
  return <TaskProgressView {...props} now={now} stale={false} />;
}

function TaskProgressView({
  task,
  state,
  now,
  stale,
  compact,
  showTime,
  showBars,
}: {
  task: Task;
  state: TaskProgressState;
  now: number;
  stale: boolean;
  compact: boolean;
  showTime: boolean;
  showBars: boolean;
}) {
  const elapsed = task.started != null ? since(task.started, now) : "";
  if (state.determinate) {
    return (
      <span className={`task-progress${compact ? " compact" : ""}`}>
        {showTime && (
          <span className="task-progress-head">
            <span className="task-progress-run">
              {showBars && !stale && <Bars />}
              {showBars ? "Running" : state.label}
            </span>
            {elapsed && <span className="time">{elapsed}</span>}
          </span>
        )}
        <ProgressBar
          label={`Progress for ${task.id}`}
          valueText={state.label}
          value={state.done}
          max={state.total}
          size={compact ? "sm" : "md"}
        />
        {(showBars || !showTime) && (
          <span className={`task-progress-text${compact ? " clamp2" : ""}`} title={state.label}>
            {state.label}
          </span>
        )}
      </span>
    );
  }

  const valueText = elapsed ? `Running, ${elapsed} spent` : "Running";
  const line = showBars
    ? (elapsed ? `Running ${elapsed}` : "Running")
    : (elapsed ? `Time spent ${elapsed}` : "Running");

  return (
    <span className={`task-progress${compact ? " compact" : ""}`}>
      {showTime && (
        <span className="task-progress-head">
          <span className="task-progress-run">
            {showBars && !stale && <Bars />}
            {line}
          </span>
        </span>
      )}
      <ProgressBar
        label={`Progress for ${task.id}`}
        valueText={valueText}
        size={compact ? "sm" : "md"}
        paused={stale}
      />
    </span>
  );
}
