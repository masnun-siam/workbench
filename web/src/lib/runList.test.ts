import { describe, expect, it } from "vitest";
import { filterRuns, filterRunsByView, isActiveRun, runFilterCounts, runViewCounts, sortRuns } from "./runList";

const runs = [
  { id: "a", status: "completed", created_at: "2026-12-01" },
  { id: "b", status: "cancelled", created_at: "2026-12-02" },
  { id: "c", status: "running", created_at: "2026-12-03" },
  { id: "d", status: "waiting_for_input", created_at: "2026-12-04" },
  { id: "e", status: "failed", created_at: "2026-12-05" },
  { id: "f", status: "interactive", activity: "idle", created_at: "2026-12-06" },
];

describe("runFilterCounts", () => {
  it("All equals the number of runs, finished ones included", () => {
    expect(runFilterCounts(runs).all).toBe(6);
  });
  it("puts a cancelled run under Cancelled, not Done", () => {
    const c = runFilterCounts(runs);
    expect(c.cancelled).toBe(1);
    expect(c.done).toBe(2);
    expect(c.live).toBe(1);
    expect(c.needs_you).toBe(1);
    expect(c.failed).toBe(1);
  });
});

describe("filterRuns", () => {
  it("filters by chip", () => {
    expect(filterRuns(runs, "cancelled").map((r) => r.id)).toEqual(["b"]);
    expect(filterRuns(runs, "all")).toHaveLength(6);
  });
});

describe("sortRuns", () => {
  it("puts Needs you first, then Live", () => {
    const ids = sortRuns(runs).map((r) => r.id);
    expect(ids.slice(0, 2)).toEqual(["d", "c"]);
    expect(ids.at(-1)).toBe("b");
  });
});

describe("run views", () => {
  it("Active keeps running, needs-you and idle terminals; Finished the rest", () => {
    expect(filterRunsByView(runs, "active").map((r) => r.id).sort()).toEqual(["c", "d", "f"]);
    expect(filterRunsByView(runs, "finished").map((r) => r.id).sort()).toEqual(["a", "b", "e"]);
    expect(runViewCounts(runs)).toEqual({ active: 3, finished: 3, all: 6 });
  });
  it("an open terminal is active even when idle after its turn", () => {
    expect(isActiveRun({ status: "interactive", activity: "done" })).toBe(true);
    expect(isActiveRun({ status: "handed_off", activity: "idle" })).toBe(true);
    expect(isActiveRun({ status: "interactive", activity: "blocked" })).toBe(true);
  });
});
