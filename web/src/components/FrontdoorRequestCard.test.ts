import { describe, expect, it } from "vitest";
import type { RunEventRecord } from "../types";
import { frontdoorTurn } from "./FrontdoorRequestCard";

const ev = (seq: number, event_type: string, text: string, created_at: string): RunEventRecord => ({
  id: seq,
  run_id: "chat",
  seq,
  event_type,
  payload_json: JSON.stringify({ text }),
  created_at,
});

describe("frontdoorTurn", () => {
  const events = [
    ev(1, "user_message", "first", "2026-12-15T10:00:00Z"),
    ev(2, "assistant", "reply one", "2026-12-15T10:00:05Z"),
    ev(3, "user_message", "second", "2026-12-15T10:01:00Z"),
    ev(4, "assistant_delta", "par", "2026-12-15T10:01:02Z"),
    ev(5, "assistant_delta", "tial", "2026-12-15T10:01:03Z"),
  ];

  it("picks the turn sent at or before the card", () => {
    expect(frontdoorTurn(events, "2026-12-15T10:00:00.5Z")).toEqual({ found: true, latest: false, reply: "reply one", error: "" });
  });

  it("joins deltas of the latest turn until the full message lands", () => {
    expect(frontdoorTurn(events, "2026-12-15T10:01:00.2Z")).toEqual({ found: true, latest: true, reply: "partial", error: "" });
    const done = [...events, ev(6, "assistant", "partial answer", "2026-12-15T10:01:09Z")];
    expect(frontdoorTurn(done, "2026-12-15T10:01:00.2Z").reply).toBe("partial answer");
  });

  it("surfaces a failed turn", () => {
    const failed = [
      ...events,
      { ...ev(6, "result", "", "2026-12-15T10:01:09Z"), payload_json: JSON.stringify({ is_error: true, result: "No key" }) },
    ];
    expect(frontdoorTurn(failed, "2026-12-15T10:01:00.2Z").error).toBe("No key");
  });

  it("reports nothing before the chat has the message", () => {
    expect(frontdoorTurn(events, "2026-12-15T09:00:00Z").found).toBe(false);
  });
});
