import { describe, expect, it } from "vitest";
import type { RunEventRecord } from "../types";
import { buildDisplayItems, isLongPrompt, unwrapHcMessage } from "./RunTranscript";

let id = 0;
const toolUse = (seq: number, toolId: string): RunEventRecord => ({
  id: ++id,
  run_id: "r1",
  seq,
  event_type: "tool_use",
  payload_json: JSON.stringify({ tools: [{ id: toolId, name: "Read", input: { file_path: `/a/${toolId}` } }] }),
  created_at: "2026-12-13T00:00:00Z",
});
const toolResult = (seq: number, toolId: string): RunEventRecord => ({
  id: ++id,
  run_id: "r1",
  seq,
  event_type: "tool_result",
  payload_json: JSON.stringify({ results: [{ tool_use_id: toolId, content: "ok" }] }),
  created_at: "2026-12-13T00:00:00Z",
});
const assistant = (seq: number, text: string): RunEventRecord => ({
  id: ++id,
  run_id: "r1",
  seq,
  event_type: "assistant",
  payload_json: JSON.stringify({ text }),
  created_at: "2026-12-13T00:00:00Z",
});

const summary = (events: RunEventRecord[]) =>
  buildDisplayItems(events).map((i) => ({ key: i.key, tools: i.kind === "tools" ? i.tools.length : 0 }));

describe("buildDisplayItems stability (B-47)", () => {
  const ordered = [toolUse(1, "a"), toolResult(2, "a"), toolUse(3, "b"), assistant(4, "done"), toolUse(5, "c")];

  it("gives the same keys and tool counts for any arrival order", () => {
    const expected = summary(ordered);
    expect(summary([...ordered].reverse())).toEqual(expected);
    expect(summary([ordered[2], ordered[0], ordered[4], ordered[1], ordered[3]])).toEqual(expected);
  });

  it("keys a group by its first event seq", () => {
    expect(summary(ordered)[0]).toEqual({ key: "tools1", tools: 2 });
  });

  it("keeps an already rendered group's key and count when late events arrive", () => {
    let seen = [toolUse(1, "a"), toolUse(3, "b")];
    const before = summary(seen)[0];
    expect(before).toEqual({ key: "tools1", tools: 2 });
    // a late tool_result, then a late tool_use that belongs between the two
    seen = [...seen, toolResult(4, "a"), toolUse(2, "x")];
    const after = summary(seen)[0];
    expect(after.key).toBe(before.key);
    expect(after.tools).toBeGreaterThanOrEqual(before.tools);
  });

  it("only ever grows the step count as events are appended", () => {
    const stream = [toolUse(1, "a"), toolUse(2, "b"), toolResult(3, "a"), toolUse(4, "c"), toolUse(6, "d"), toolUse(5, "e")];
    let last = 0;
    for (let n = 1; n <= stream.length; n++) {
      const g = summary(stream.slice(0, n))[0];
      expect(g.key).toBe("tools1");
      expect(g.tools).toBeGreaterThanOrEqual(last);
      last = g.tools;
    }
  });
});

describe("isLongPrompt", () => {
  it("keeps short prompts expanded and collapses multi-line or long handoff prompts", () => {
    expect(isLongPrompt("Fix the login bug")).toBe(false);
    expect(isLongPrompt(Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n"))).toBe(false);
    expect(isLongPrompt(Array.from({ length: 13 }, (_, i) => `line ${i}`).join("\n"))).toBe(true);
    expect(isLongPrompt("a".repeat(801))).toBe(true);
  });
});

describe("unwrapHcMessage", () => {
  it("strips the hc wrapper and keeps the sender", () => {
    expect(unwrapHcMessage('<hc from="t2kg">approved</hc>')).toEqual({ text: "approved", from: "t2kg" });
  });
  it("leaves plain text alone", () => {
    expect(unwrapHcMessage("ship it")).toEqual({ text: "ship it", from: null });
  });
});
