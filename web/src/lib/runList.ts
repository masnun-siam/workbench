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
