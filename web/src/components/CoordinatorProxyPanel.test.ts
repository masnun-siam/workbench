import { describe, expect, it } from "vitest";
import type { CoordinatorProxyView } from "../types";
import { heldIssues } from "./CoordinatorProxyPanel";

const view = (...d: [string, string][]) =>
  ({ decisions: d.map(([issue, decision]) => ({ issue, decision })) }) as unknown as CoordinatorProxyView;
const issues = [
  { tag: "backend", repo: "o/bop-bd", number: "7" },
  { tag: "wiki", repo: "o/wiki", number: "7" },
];

describe("heldIssues", () => {
  it("tells repos with the same issue number apart", () => {
    expect([...heldIssues(view(["backend#7", "hold"]), issues)]).toEqual(["backend#7"]);
    expect([...heldIssues(view(["o/bop-bd#7", "hold"]), issues)]).toEqual(["backend#7"]);
    expect([...heldIssues(view(["7", "hold"]), issues)]).toEqual(["backend#7", "wiki#7"]);
  });
  it("uses the newest decision, and any repo prefix on a single-repo run", () => {
    expect(heldIssues(view(["backend#7", "yes"], ["backend#7", "hold"]), issues).size).toBe(0);
    expect([...heldIssues(view(["repo#7", "hold"]), [{ tag: "", number: "7" }])]).toEqual(["#7"]);
  });
});
