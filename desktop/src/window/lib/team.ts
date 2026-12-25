// What the window shows about who runs the team.
import type { Owner, TeamRecord, TeamState } from "../../shared/types.ts";

export type RunState =
  | { status: "off" | "starting" | "running" | "stopping" }
  | { status: "busy"; owner: Owner | null }
  | { status: "failed"; message: string };

/**
 * The app's own team state, corrected by the board's record for a team run from
 * a terminal: such a team shows as busy before Start is pressed, and stops
 * showing as busy once it ends.
 */
export function runState(state: TeamState, record: TeamRecord | null): RunState {
  if (state.status === "starting" || state.status === "running" || state.status === "stopping") return state;
  if (record?.live && (record.owner === "tmux" || record.owner === "headless")) {
    return { status: "busy", owner: record.owner };
  }
  if (state.status === "busyElsewhere") {
    return record && !record.live ? { status: "off" } : { status: "busy", owner: state.owner };
  }
  return state;
}
