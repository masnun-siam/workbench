import { describe, expect, it } from "vitest";
import type { GitHubPr, PrCheck } from "../../types";
import {
  filterFromParam,
  filterToParam,
  mergeButtonTone,
  mergeTickLabel,
  prAwaitingReview,
  prCiFailing,
  prReadyToMerge,
  timeAgo,
} from "./prUtils";

const pr = (over: Partial<GitHubPr> = {}): GitHubPr =>
  ({ number: 1, title: "t", state: "OPEN", isDraft: false, reviewDecision: null, statusCheckRollup: [], github_repo: "o/r", ...over }) as GitHubPr;
const check = (c: Partial<PrCheck>): PrCheck => c as PrCheck;

describe("mergeButtonTone", () => {
  it("is danger for failing or pending checks and accent otherwise", () => {
    expect(mergeButtonTone({ statusCheckRollup: [check({ status: "COMPLETED", conclusion: "FAILURE" })] })).toBe("danger");
    expect(mergeButtonTone({ statusCheckRollup: [check({ status: "IN_PROGRESS" })] })).toBe("danger");
    expect(mergeButtonTone({ statusCheckRollup: [check({ status: "COMPLETED", conclusion: "SUCCESS" })] })).toBe("accent");
    expect(mergeButtonTone({ statusCheckRollup: [] })).toBe("accent");
    expect(mergeButtonTone({})).toBe("accent");
  });
});

describe("mergeTickLabel", () => {
  it("counts failing and pending checks", () => {
    const f = check({ status: "COMPLETED", conclusion: "FAILURE" });
    const p = check({ status: "IN_PROGRESS" });
    expect(mergeTickLabel({ statusCheckRollup: [f] })).toBe("Merge with 1 failing check");
    expect(mergeTickLabel({ statusCheckRollup: [f, f] })).toBe("Merge with 2 failing checks");
    expect(mergeTickLabel({ statusCheckRollup: [p, p] })).toBe("Merge with 2 pending checks");
    expect(mergeTickLabel({ statusCheckRollup: [f, p] })).toBe("Merge with 1 failing and 1 pending checks");
    expect(mergeTickLabel({ statusCheckRollup: [] })).toBeNull();
  });
});

describe("timeAgo", () => {
  it("wraps formatTime", () => {
    expect(timeAgo(new Date(Date.now() - 5 * 60_000).toISOString())).toBe("5m ago");
    expect(timeAgo(null)).toBe("—");
  });
});

describe("filter <-> URL", () => {
  it("round-trips known values in a fixed order and ignores unknown ones", () => {
    const flags = filterFromParam("hide-drafts,mine,bogus");
    expect(flags).toMatchObject({ mine: true, hideDrafts: true, reviewRequested: false, awaitingReview: false });
    expect(filterToParam(flags)).toBe("mine,hide-drafts");
  });

  it("maps the tile values and removes the key when nothing is on", () => {
    const f = filterFromParam("awaiting-review,ci-failing,ready-to-merge,review-requested");
    expect(f.awaitingReview && f.ciFailing && f.readyToMerge && f.reviewRequested).toBe(true);
    expect(filterToParam(filterFromParam(""))).toBeNull();
    expect(filterToParam(filterFromParam(null))).toBeNull();
  });
});

describe("tile predicates", () => {
  const failing = [check({ conclusion: "FAILURE" })];
  it("ci-failing", () => {
    expect(prCiFailing(pr({ statusCheckRollup: failing }))).toBe(true);
    expect(prCiFailing(pr())).toBe(false);
  });
  it("ready-to-merge: open, not draft, approved, no failure, no conflict", () => {
    expect(prReadyToMerge(pr({ reviewDecision: "APPROVED" }))).toBe(true);
    expect(prReadyToMerge(pr({ reviewDecision: "APPROVED", mergeable: "CONFLICTING" }))).toBe(false);
    expect(prReadyToMerge(pr({ reviewDecision: "APPROVED", statusCheckRollup: failing }))).toBe(false);
    expect(prReadyToMerge(pr({ reviewDecision: "APPROVED", isDraft: true }))).toBe(false);
  });
  it("awaiting-review: open, not draft, not approved, not ready", () => {
    expect(prAwaitingReview(pr())).toBe(true);
    expect(prAwaitingReview(pr({ reviewDecision: "APPROVED" }))).toBe(false);
    expect(prAwaitingReview(pr({ isDraft: true }))).toBe(false);
    expect(prAwaitingReview(pr({ state: "MERGED" }))).toBe(false);
  });
});
