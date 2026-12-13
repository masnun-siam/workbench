import { describe, expect, it } from "vitest";
import { cleanSkillDoc } from "./skillDoc";

describe("cleanSkillDoc", () => {
  it("replaces $ARGUMENTS with a marker", () => {
    expect(cleanSkillDoc("Scope requested by the user: $ARGUMENTS")).toBe("Scope requested by the user: ‹arguments›");
  });
  it("replaces positional arguments", () => {
    expect(cleanSkillDoc("Issue $1 in $2")).toBe("Issue ‹arguments› in ‹arguments›");
  });
  it("turns pre-run commands into a readable note", () => {
    expect(cleanSkillDoc("Git remote for project detection: ! `git remote get-url origin 2>/dev/null || echo none`")).toBe(
      "Git remote for project detection: (runs: `git remote get-url origin 2>/dev/null || echo none`)"
    );
  });
  it("leaves ordinary markdown and prices alone", () => {
    expect(cleanSkillDoc("Costs $ 5 and `code` stays")).toBe("Costs $ 5 and `code` stays");
  });
});
