import { describe, expect, it } from "vitest";
import { humanizeToolName } from "../lib/humanizeToolName";
import { parseWorkbenchActions } from "./FrontdoorChat";

describe("humanizeToolName", () => {
  it("drops the mcp prefix and spells the name out", () => {
    expect(humanizeToolName("mcp__workbench__prs_list")).toBe("Prs list");
    expect(humanizeToolName("mcp__github__get-issue")).toBe("Get issue");
    expect(humanizeToolName("Bash")).toBe("Bash");
    expect(humanizeToolName("mcp__x")).toBe("X");
  });
});

describe("parseWorkbenchActions", () => {
  it("extracts valid workbench-actions blocks and strips the raw fence", () => {
    const md = [
      "Alice is waiting on PR #42.",
      "",
      "```workbench-actions",
      JSON.stringify([
        { label: "Open PR #42", kind: "navigate", href: "/?tab=pr-review&project=p1&pr=42" },
        { label: "Send reply", kind: "prompt", prompt: "Send reply to D1" },
        { label: "Edit reply", kind: "prefill", prompt: "Send reply to D1: thanks!" },
        { label: "Broken", kind: "navigate" },
      ]),
      "```",
    ].join("\n");
    const { cleanText, actions } = parseWorkbenchActions(md);
    expect(cleanText).toBe("Alice is waiting on PR #42.");
    expect(actions).toHaveLength(3);
    expect(actions[0]).toEqual({
      label: "Open PR #42",
      kind: "navigate",
      href: "/?tab=pr-review&project=p1&pr=42",
      prompt: undefined,
    });
    expect(actions[2].kind).toBe("prefill");
  });

  it("extracts valid workbench actions emitted inside a plain ```json fence", () => {
    const md = [
      "Slack catch-up — one person is waiting on you.",
      "",
      "```json",
      JSON.stringify([
        { label: "Open Slack", kind: "navigate", href: "/?tab=slack" },
        { label: "Send reply", kind: "prompt", prompt: "Send this Slack reply to D093NEMNNLB: Hi" },
        { label: "Edit reply", kind: "prefill", prompt: "Send this Slack reply to D093NEMNNLB: " },
      ]),
      "```",
    ].join("\n");
    const { cleanText, actions } = parseWorkbenchActions(md);
    expect(cleanText).toBe("Slack catch-up — one person is waiting on you.");
    expect(actions).toHaveLength(3);
    expect(actions[0]).toEqual({ label: "Open Slack", kind: "navigate", href: "/?tab=slack", prompt: undefined });
    expect(actions[1].kind).toBe("prompt");
    expect(actions[2].kind).toBe("prefill");
  });

  it("leaves unrelated ```json blocks untouched", () => {
    const md = [
      "Here is the payload:",
      "",
      "```json",
      JSON.stringify([
        { label: "Open Slack", kind: "navigate", href: "/?tab=slack", extra: 123 },
      ]),
      "```",
    ].join("\n");
    const { cleanText, actions } = parseWorkbenchActions(md);
    expect(actions).toHaveLength(0);
    expect(cleanText).toBe(md);
  });

  it("supports bare fences, CRLF, and wrapped { actions } in workbench-actions", () => {
    const md = [
      "Done.",
      "",
      "```workbench-actions\r",
      JSON.stringify({
        actions: [{ label: "Open PR", kind: "navigate", href: "/?tab=pr-review" }],
      }) + "\r",
      "```",
    ].join("\n");
    const { cleanText, actions } = parseWorkbenchActions(md);
    expect(cleanText).toBe("Done.");
    expect(actions).toEqual([{ label: "Open PR", kind: "navigate", href: "/?tab=pr-review", prompt: undefined }]);
  });
});
