import { describe, expect, it } from "vitest";
import { previewText } from "./vibexpPreview";

describe("previewText", () => {
  it("strips markdown marks, links and code ticks", () => {
    expect(previewText("Use **bold**, _italic_ and `code` with [a link](https://x.io).")).toBe(
      "Use bold, italic and code with a link.",
    );
  });

  it("drops heading hashes, bullets and block quotes", () => {
    expect(previewText("## Rules\n- one\n* two\n1. three\n> quoted")).toBe("Rules one two three quoted");
  });

  it("drops a first line that repeats the title, in any markdown form", () => {
    expect(previewText("# Deploy runbook\n\nRun make deploy.", "Deploy runbook")).toBe("Run make deploy.");
    expect(previewText("**deploy runbook**\nSteps follow.", "Deploy Runbook")).toBe("Steps follow.");
  });

  it("keeps a first line that only starts like the title", () => {
    expect(previewText("Deploy runbook for staging", "Deploy runbook")).toBe("Deploy runbook for staging");
  });

  it("skips fence markers and rules and collapses whitespace", () => {
    expect(previewText("Intro\n\n```sh\nmake test\n```\n---\n\n  done   now ")).toBe("Intro make test done now");
  });

  it("returns an empty string for an empty body", () => {
    expect(previewText("")).toBe("");
  });
});
