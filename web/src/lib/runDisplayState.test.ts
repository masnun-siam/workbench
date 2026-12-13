import { describe, expect, it } from "vitest";
import { RUN_FILTERS, runDisplayState, type RunDisplayState } from "./runDisplayState";

const STATUSES = ["queued", "running", "waiting_for_input", "completed", "failed", "cancelled", "interactive", "handed_off"];
const ACTIVITIES = ["working", "blocked", "done", "idle", null, undefined, "something-new"] as const;
const PENDING = [
  ["present", '{"question":"Which branch?"}'],
  ["absent", null],
  ["empty string", ""],
] as const;

function expected(status: string, activity: string | null | undefined, pending: boolean): RunDisplayState {
  if (status === "queued" || status === "running") return "live";
  if (status === "waiting_for_input") return "needs_you";
  if (status === "completed") return "done";
  if (status === "failed") return "failed";
  if (status === "cancelled") return "cancelled";
  // interactive / handed_off (D22)
  if (pending || activity === "blocked") return "needs_you";
  if (activity === "idle" || activity === "done") return "done";
  return "live";
}

describe("runDisplayState", () => {
  const cases = STATUSES.flatMap((status) =>
    ACTIVITIES.flatMap((activity) => PENDING.map(([name, json]) => [status, activity, name, json] as const)),
  );

  it.each(cases)("%s with activity %s and pending question %s", (status, activity, _name, json) => {
    const want = expected(status, activity, Boolean(json));
    expect(runDisplayState({ status, activity, pending_question_json: json })).toBe(want);
    // The badge's prop shape gives the same answer.
    expect(runDisplayState({ status, activity, hasPendingQuestion: Boolean(json) })).toBe(want);
  });

  it("maps Make job statuses", () => {
    expect(runDisplayState({ status: "succeeded" })).toBe("done");
    expect(runDisplayState({ status: "lost" })).toBe("failed");
    expect(runDisplayState({ status: "running" })).toBe("live");
    expect(runDisplayState({ status: "failed" })).toBe("failed");
    expect(runDisplayState({ status: "cancelled" })).toBe("cancelled");
  });

  it("treats an unknown status as finished, without throwing", () => {
    expect(runDisplayState({ status: "archived" })).toBe("done");
  });
});

describe("RUN_FILTERS", () => {
  it("lists Live, Needs you, Done, Failed, Cancelled, All in that order", () => {
    expect(RUN_FILTERS.map((f) => f.label)).toEqual(["Live", "Needs you", "Done", "Failed", "Cancelled", "All"]);
  });

  it("each state filter matches exactly the runs in that state, and All matches every run", () => {
    const runs = STATUSES.flatMap((status) => ACTIVITIES.map((activity) => ({ status, activity })));
    for (const f of RUN_FILTERS) {
      for (const r of runs) {
        expect(f.matches(r)).toBe(f.id === "all" || runDisplayState(r) === f.id);
      }
    }
  });
});
