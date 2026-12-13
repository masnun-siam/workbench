import { describe, expect, it } from "vitest";
import { humanizeToolName } from "../lib/humanizeToolName";

describe("humanizeToolName", () => {
  it("drops the mcp prefix and spells the name out", () => {
    expect(humanizeToolName("mcp__workbench__prs_list")).toBe("Prs list");
    expect(humanizeToolName("mcp__github__get-issue")).toBe("Get issue");
    expect(humanizeToolName("Bash")).toBe("Bash");
    expect(humanizeToolName("mcp__x")).toBe("X");
  });
});
