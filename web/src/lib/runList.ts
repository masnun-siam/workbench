import { RUN_FILTERS, runDisplayState, type RunDisplayState, type RunFilterId, type RunStateInput } from "./runDisplayState";

/** Count per Runs chip; `all` is every run, so it equals the sub-tab count (FR-10). */
export function runFilterCounts(runs: readonly RunStateInput[]): Record<RunFilterId, number> {
  const counts = Object.fromEntries(RUN_FILTERS.map((f) => [f.id, 0])) as Record<RunFilterId, number>;
  for (const run of runs) counts[runDisplayState(run)]++;
  counts.all = runs.length;
  return counts;
}

export function filterRuns<T extends RunStateInput>(runs: readonly T[], filter: RunFilterId): T[] {
  const f = RUN_FILTERS.find((x) => x.id === filter);
  return f ? runs.filter((r) => f.matches(r)) : [...runs];
}

const STATE_ORDER: Record<RunDisplayState, number> = { needs_you: 0, live: 1, failed: 2, done: 3, cancelled: 4 };

/** Needs you first, then live, then finished; newest first within a state. Stable for equal keys. */
export function sortRuns<T extends RunStateInput & { created_at: string }>(runs: readonly T[]): T[] {
  return [...runs].sort(
    (a, b) =>
      STATE_ORDER[runDisplayState(a)] - STATE_ORDER[runDisplayState(b)] || b.created_at.localeCompare(a.created_at)
  );
}

/**
 * The Runs list views. Active is what still wants attention: running, blocked or waiting
 * on you, and every open terminal session, including one idle after its turn (there may be
 * a follow-up). Finished is completed, failed and cancelled.
 */
export type RunViewId = "active" | "finished" | "all";

export function isActiveRun(run: RunStateInput): boolean {
  const state = runDisplayState(run);
  if (state === "live" || state === "needs_you") return true;
  return run.status === "interactive" || run.status === "handed_off";
}

export const RUN_VIEWS: readonly { id: RunViewId; label: string; matches: (run: RunStateInput) => boolean }[] = [
  { id: "active", label: "Active", matches: isActiveRun },
  { id: "finished", label: "Finished", matches: (r) => !isActiveRun(r) },
  { id: "all", label: "All", matches: () => true },
];

export function runViewCounts(runs: readonly RunStateInput[]): Record<RunViewId, number> {
  const active = runs.filter(isActiveRun).length;
  return { active, finished: runs.length - active, all: runs.length };
}

export function filterRunsByView<T extends RunStateInput>(runs: readonly T[], view: RunViewId): T[] {
  const v = RUN_VIEWS.find((x) => x.id === view);
  return v ? runs.filter((r) => v.matches(r)) : [...runs];
}

/** Rows `/api/runs` returns when no limit is passed (server default). */
export const RUNS_FETCH_LIMIT = 100;
