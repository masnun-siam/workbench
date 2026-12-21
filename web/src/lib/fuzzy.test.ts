import { describe, expect, it } from "vitest";
import { fuzzyMatch, scoreText } from "./fuzzy";

describe("fuzzyMatch", () => {
  it("ranks a prefix above a mid-word substring above a scattered match", () => {
    const prefix = fuzzyMatch("run", "Runs")!;
    const mid = fuzzyMatch("run", "Rerun failed checks")!;
    const scattered = fuzzyMatch("rfc", "Rerun failed checks")!;
    expect(prefix.score).toBeGreaterThan(mid.score);
    expect(mid.score).toBeGreaterThan(scattered.score);
  });

  it("matches word starts as a subsequence and reports the positions", () => {
    const m = fuzzyMatch("ghpr", "GitHub PRs");
    expect(m).not.toBeNull();
    expect(m!.indices.map((i) => "GitHub PRs"[i]).join("").toLowerCase()).toBe("ghpr");
  });

  it("drops a scattered match that doesn't start at a word", () => {
    expect(fuzzyMatch("term", "Default permission: Plan")).toBeNull();
    expect(fuzzyMatch("stng", "Settings")).not.toBeNull();
  });

  it("returns null when a character is missing", () => {
    expect(fuzzyMatch("xyz", "Runs")).toBeNull();
  });
});

describe("scoreText", () => {
  it("matches words across the label and the extra text", () => {
    expect(scoreText("approve 12", "Approve PR #12", "")).not.toBeNull();
    expect(scoreText("rerun ci", "Rerun failed checks", "github actions ci")).not.toBeNull();
    expect(scoreText("rerun zebra", "Rerun failed checks", "ci")).toBeNull();
  });
});
