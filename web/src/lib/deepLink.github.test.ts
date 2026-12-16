import { describe, expect, it } from "vitest";
import { parseDeepLink } from "./deepLink";

describe("parseDeepLink: GitHub PR and issue URLs open in-app", () => {
  it("a PR URL opens PR review", () => {
    expect(parseDeepLink("https://github.com/acme/web/pull/42")).toMatchObject({
      tab: "pr-review",
      params: { pr: "42", repo: "acme/web" },
      githubRepo: "acme/web",
    });
  });
  it("a PR sub-page URL opens PR review", () => {
    expect(parseDeepLink("https://github.com/acme/web/pull/42/files#diff-abc")).toMatchObject({
      tab: "pr-review",
      params: { pr: "42", repo: "acme/web" },
    });
  });
  it("an issue URL opens the issue drawer", () => {
    expect(parseDeepLink("https://github.com/acme/web/issues/7#issuecomment-1")).toMatchObject({
      tab: "projects",
      params: { view: "issues", issue: "acme/web#7" },
      githubRepo: "acme/web",
    });
  });
  it("other GitHub URLs stay external", () => {
    for (const u of [
      "https://github.com/acme/web",
      "https://github.com/acme/web/issues",
      "https://github.com/acme/web/pull/42/commits/abc",
      "https://github.com/acme/web/issues/7/files",
      "https://github.com/acme/web/blob/main/a.ts",
      "https://gist.github.com/acme/web/pull/1",
    ]) expect(parseDeepLink(u), u).toBeNull();
  });
});
