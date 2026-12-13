import type { CoordinatorRunSummary } from "../types";

export type CoordinatorTone = "live" | "paused" | "done";

/** The one status a coordinator run shows (FR-10): the loop state, plus whether its session is attached. */
export function coordinatorDisplayStatus(
  coord: Pick<CoordinatorRunSummary, "is_live" | "loop_state" | "coordinator_session">
): { label: string; tone: CoordinatorTone } {
  if (coord.is_live) return { label: "Live", tone: "live" };
  const attached = Boolean(coord.coordinator_session?.alive);
  if (coord.loop_state === "drained") {
    return { label: attached ? "Drained · session attached" : "Drained", tone: "done" };
  }
  return { label: attached ? "Paused · session attached" : "Paused", tone: "paused" };
}
