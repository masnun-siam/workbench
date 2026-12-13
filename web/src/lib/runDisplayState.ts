/**
 * The one rule for a run's state (FR-10, epic #1 D22). The badge, the Runs filter
 * chips and every counter use it, so they never disagree.
 *
 * Live: queued, running, or in a terminal (interactive / handed off) and working.
 * Needs you: waiting for input, or in a terminal with a pending question or blocked.
 * Done: completed, or in a terminal and idle or done. Failed / Cancelled: as named.
 * Make jobs share the badge: succeeded is Done, lost is Failed, running is Live.
 */
export type RunDisplayState = "live" | "needs_you" | "done" | "failed" | "cancelled";

export interface RunStateInput {
  status: string;
  activity?: string | null;
  /** The run record's raw field; any non-empty string is a pending question. */
  pending_question_json?: string | null;
  /** The badge's prop, for callers that already know. */
  hasPendingQuestion?: boolean;
}

export function runDisplayState(run: RunStateInput): RunDisplayState {
  switch (run.status) {
    case "queued":
    case "running":
      return "live";
    case "waiting_for_input":
      return "needs_you";
    case "completed":
    case "succeeded":
      return "done";
    case "failed":
    case "lost":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "interactive":
    case "handed_off": {
      const pending = run.hasPendingQuestion || Boolean(run.pending_question_json);
      if (pending || run.activity === "blocked") return "needs_you";
      if (run.activity === "idle" || run.activity === "done") return "done";
      return "live";
    }
    default:
      // A status this build does not know yet: show it as finished rather than live.
      return "done";
  }
}

export const RUN_STATE_LABELS: Record<RunDisplayState, string> = {
  live: "Live",
  needs_you: "Needs you",
  done: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
};

export type RunFilterId = RunDisplayState | "all";

export interface RunFilter {
  id: RunFilterId;
  label: string;
  matches: (run: RunStateInput) => boolean;
}

/** The Runs filter chips, in order (FR-10). */
export const RUN_FILTERS: readonly RunFilter[] = [
  ...(["live", "needs_you", "done", "failed", "cancelled"] as const).map((id) => ({
    id,
    label: RUN_STATE_LABELS[id],
    matches: (run: RunStateInput) => runDisplayState(run) === id,
  })),
  { id: "all", label: "All", matches: () => true },
];
