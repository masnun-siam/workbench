import { describe, expect, it } from "vitest";
import { filterIssues, formatIssueParam, parseIssueParam } from "./issueFlow";

const issues = [
  { number: 6676, title: "Fix login redirect", github_repo: "acme/web" },
  { number: 12, title: "Add billing export", github_repo: "acme/api" },
  { number: 345, title: "Docs typo", github_repo: "acme/web" },
];

describe("filterIssues", () => {
  it("returns everything for an empty query", () => {
    expect(filterIssues(issues, "  ")).toHaveLength(3);
  });
  it("matches by number, with or without #", () => {
    expect(filterIssues(issues, "6676").map((i) => i.number)).toEqual([6676]);
    expect(filterIssues(issues, "#6676").map((i) => i.number)).toEqual([6676]);
  });
  it("matches a title fragment case-insensitively", () => {
    expect(filterIssues(issues, "BILLING").map((i) => i.number)).toEqual([12]);
  });
  it("matches a repo fragment", () => {
    expect(filterIssues(issues, "acme/api").map((i) => i.number)).toEqual([12]);
  });
  it("returns nothing for a nonsense query (regression: the repo branch was always truthy)", () => {
    expect(filterIssues(issues, "zzzzqq")).toEqual([]);
  });
  it("applies the epic filter before the query", () => {
    const epic = { child_numbers: [345, 12], github_repo: "acme/web" };
    expect(filterIssues(issues, "", epic).map((i) => i.number)).toEqual([345]);
    expect(filterIssues(issues, "login", epic)).toEqual([]);
  });
});

describe("issue URL param", () => {
  it("round-trips owner/repo#n", () => {
    expect(parseIssueParam(formatIssueParam("acme/web", 6676), null)).toEqual({ repo: "acme/web", number: 6676 });
  });
  it("resolves a bare number against the default repo", () => {
    expect(parseIssueParam("42", "acme/api")).toEqual({ repo: "acme/api", number: 42 });
    expect(parseIssueParam("42", null)).toBeNull();
  });
  it("rejects malformed values", () => {
    for (const v of ["", "abc", "acme#1", "acme/web#", "acme/web#x", "#12", "0"]) {
      expect(parseIssueParam(v, "acme/web")).toBeNull();
    }
  });
});
