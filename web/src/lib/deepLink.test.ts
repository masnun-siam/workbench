import { describe, expect, it } from "vitest";
import { parseDeepLink } from "./deepLink";

/** Every link shape generated today (issue #6 "Every link shape" table). */
const CASES: [string, { tab: string; params?: Record<string, string>; project?: string; path?: string; task?: string }][] = [
  ["/?tab=runs&run=r1", { tab: "runs", params: { run: "r1" } }],
  ["/?tab=pr-review&project=p1&pr=7", { tab: "pr-review", params: { pr: "7" }, project: "p1" }],
  ["/?tab=projects&project=p1", { tab: "projects", params: {}, project: "p1" }],
  ["/?tab=notes&path=%2Fvault%2Fa.md", { tab: "notes", params: { path: "/vault/a.md" }, path: "/vault/a.md" }],
  ["/?tab=tasks&task=12", { tab: "tasks", params: { task: "12" }, task: "12" }],
  ["/?tab=quick-notes&note=n1", { tab: "quick-notes", params: { note: "n1" } }],
  ["/?tab=prs&project=p1&pr=3", { tab: "pr-review", params: { pr: "3" }, project: "p1" }],
  ["/?tab=meetings", { tab: "notes", params: {} }],
  ["/?tab=scratchpad", { tab: "quick-notes", params: {} }],
  ["/?tab=quick-notes&capture=1", { tab: "quick-notes", params: {} }],
  ["/?tab=make", { tab: "make", params: {} }],
  ["/?tab=git&project=p1", { tab: "projects", params: { view: "git" }, project: "p1" }],
  ["/?tab=git&view=stashes&repo=%2Fr", { tab: "projects", params: { view: "git", gitview: "stashes", repo: "/r" } }],
  ["/branches", { tab: "projects", params: { view: "git", gitview: "branches" } }],
  ["/runs/r2", { tab: "runs", params: { run: "r2" } }],
  ["/pr-review/7", { tab: "pr-review", params: { pr: "7" } }],
  ["/projects/p3", { tab: "projects", params: {}, project: "p3" }],
  ["/quick-notes/n2", { tab: "quick-notes", params: { note: "n2" } }],
  ["#/runs/r3", { tab: "runs", params: { run: "r3" } }],
  [`${window.location.origin}/?tab=runs&run=r4`, { tab: "runs", params: { run: "r4" } }],
];

describe("parseDeepLink", () => {
  it.each(CASES)("%s", (href, want) => {
    const dl = parseDeepLink(href);
    expect(dl).not.toBeNull();
    expect(dl!.tab).toBe(want.tab);
    expect(dl!.params).toEqual(want.params ?? {});
    expect(dl!.project).toBe(want.project);
    if (want.path) expect(dl!.path).toBe(want.path);
    if (want.task) expect(dl!.task).toBe(want.task);
  });

  it("an unknown tab lands on Home", () => {
    expect(parseDeepLink("/?tab=zzz")).toMatchObject({ tab: "home", params: {} });
  });

  it("keeps only the target tab's keys", () => {
    expect(parseDeepLink("/?tab=runs&run=r1&note=n1&pr=2")!.params).toEqual({ run: "r1" });
  });

  it("returns null for a foreign origin, a non-app path or nothing", () => {
    expect(parseDeepLink("https://example.com/?tab=runs&run=r1")).toBeNull();
    expect(parseDeepLink("/api/runs")).toBeNull();
    expect(parseDeepLink("")).toBeNull();
    expect(parseDeepLink(undefined)).toBeNull();
  });

  it("returns null for a malformed URL and survives a bad escape", () => {
    expect(parseDeepLink("http://[::1")).toBeNull();
    expect(parseDeepLink("/runs/%E0%A4%A")).toMatchObject({ tab: "runs", params: {} });
  });
});
