import { beforeEach, describe, expect, it } from "vitest";
import { FRONTDOOR_IDLE_MS, frontdoorLastActivity, isFrontdoorIdle, markFrontdoorActivity } from "./frontdoorSession";

describe("frontdoor idle session", () => {
  beforeEach(() => localStorage.clear());

  it("stores the last activity time", () => {
    expect(frontdoorLastActivity()).toBeNull();
    markFrontdoorActivity(1_000);
    expect(frontdoorLastActivity()).toBe(1_000);
  });

  it("is idle only after 15 minutes, never without a recorded activity", () => {
    expect(isFrontdoorIdle(0 + 1, 1 + FRONTDOOR_IDLE_MS - 1)).toBe(false);
    expect(isFrontdoorIdle(1, 1 + FRONTDOOR_IDLE_MS)).toBe(true);
    expect(isFrontdoorIdle(null, Date.now())).toBe(false);
  });
});
