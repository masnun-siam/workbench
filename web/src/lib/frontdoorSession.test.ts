import { describe, expect, it } from "vitest";
import type { RunEventRecord, RunRecord } from "../types";
import { FRONTDOOR_IDLE_MS, isChatStale, lastActivityMs } from "./frontdoorSession";

const run = (over: Partial<RunRecord> = {}) =>
  ({ created_at: "2026-12-14T10:00:00Z", started_at: null, finished_at: "2026-12-14T10:01:00Z", ...over }) as RunRecord;
const ev = (created_at: string) => ({ created_at }) as RunEventRecord;
const t = (iso: string) => new Date(iso).getTime();

describe("frontdoor session idle", () => {
  it("takes the newest of run and event times", () => {
    expect(lastActivityMs(run(), [ev("2026-12-14T10:05:00Z")])).toBe(t("2026-12-14T10:05:00Z"));
    expect(lastActivityMs(null, [])).toBeNull();
  });

  it("is stale only after 15 minutes of inactivity", () => {
    const last = t("2026-12-14T10:01:00Z");
    expect(isChatStale(run(), [], last + FRONTDOOR_IDLE_MS - 1)).toBe(false);
    expect(isChatStale(run(), [], last + FRONTDOOR_IDLE_MS)).toBe(true);
    expect(isChatStale(null, [], last + 10 * FRONTDOOR_IDLE_MS)).toBe(false);
  });
});
