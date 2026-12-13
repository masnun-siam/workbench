import { describe, expect, it } from "vitest";
import { coordinatorDisplayStatus } from "./coordinatorStatus";

const session = (alive: boolean) => ({ run_id: "r", pty_id: "p", alive });

describe("coordinatorDisplayStatus", () => {
  it.each([
    [true, "running", null, "Live", "live"],
    [true, "running", session(true), "Live", "live"],
    [false, "paused", session(true), "Paused · session attached", "paused"],
    [false, "paused", session(false), "Paused", "paused"],
    [false, "paused", null, "Paused", "paused"],
    [false, "running", null, "Paused", "paused"],
    [false, "drained", null, "Drained", "done"],
    [false, "drained", session(true), "Drained · session attached", "done"],
  ] as const)("is_live=%s loop=%s session=%o → %s", (is_live, loop_state, coordinator_session, label, tone) => {
    expect(coordinatorDisplayStatus({ is_live, loop_state, coordinator_session })).toEqual({ label, tone });
  });
});
