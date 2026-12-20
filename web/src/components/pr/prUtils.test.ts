import { describe, expect, it } from "vitest";
import type { GitHubPr, PrCheck } from "../../types";
import {
  canonicalPrKey,
  dedupePrs,
  filterFromParam,
  filterToParam,
  mergeButtonTone,
  mergeTickLabel,
  prAwaitingReview,
  prCiFailing,
  prReadyToMerge,
  summarizeChecks,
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

describe("summarizeChecks", () => {
  // Real pattern from wasensi PR #1374: a re-run supersedes a cancelled run of the same check.
  // GitHub shows the latest run per check name (green); the panel must not count the stale one.
  const superseded = [
    check({ name: "PR body - Issue reference", status: "COMPLETED", conclusion: "CANCELLED", startedAt: "2026-12-18T09:24:03Z", completedAt: "2026-12-18T09:24:15Z" }),
    check({ name: "PR body - Issue reference", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-12-18T09:24:21Z", completedAt: "2026-12-18T09:24:33Z" }),
    check({ name: "Gate 1 - Fast Guards", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-12-18T09:24:16Z", completedAt: "2026-12-18T09:25:02Z" }),
  ];
  it("ignores a cancelled check superseded by a newer run of the same name", () => {
    const s = summarizeChecks(superseded);
    expect(s.fail).toBe(0);
    expect(s.overall).toBe("pass");
  });

  it("still fails when the latest run of a check failed", () => {
    const latestFailed = [
      check({ name: "CI", status: "COMPLETED", conclusion: "SUCCESS", startedAt: "2026-12-18T09:00:00Z", completedAt: "2026-12-18T09:01:00Z" }),
      check({ name: "CI", status: "COMPLETED", conclusion: "FAILURE", startedAt: "2026-12-18T09:10:00Z", completedAt: "2026-12-18T09:11:00Z" }),
    ];
    const s = summarizeChecks(latestFailed);
    expect(s.fail).toBe(1);
    expect(s.overall).toBe("fail");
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

describe("dedupePrs", () => {
  it("deduplicates PRs from repo aliases/redirects by canonical URL, preserving first occurrence", () => {
    const a = pr({ number: 12, github_repo: "TradeCompanyCRM/trade-crm", url: "https://github.com/TradeCompanyCRM/trade-crm/pull/12" });
    const aDup = pr({ number: 12, github_repo: "blubird-interactiveltd/trade-crm", url: "https://github.com/tradecompanycrm/trade-crm/pull/12/" });
    const b = pr({ number: 13, github_repo: "TradeCompanyCRM/trade-crm", url: "https://github.com/TradeCompanyCRM/trade-crm/pull/13" });
    const out = dedupePrs([a, aDup, b]);
    expect(out).toHaveLength(2);
    expect(out[0]).toBe(a);
    expect(out[1]).toBe(b);
  });

  it("falls back to normalized repo#number when url is absent", () => {
    const a = pr({ number: 5, github_repo: "Org/Repo", url: "" });
    const aDup = pr({ number: 5, github_repo: "org/repo.git", url: "" });
    const b = pr({ number: 5, github_repo: "org/other", url: "" });
    expect(canonicalPrKey(a)).toBe("org/repo#5");
    expect(canonicalPrKey(aDup)).toBe("org/repo#5");
    expect(dedupePrs([a, aDup, b])).toEqual([a, b]);
  });
});
