import { describe, expect, it } from "vitest";
import { savedPlace } from "./SlackLaterSection";

describe("savedPlace", () => {
  it("shows #channel for named conversations and Direct message for bare ids", () => {
    expect(savedPlace({ channel_id: "C1", channel_name: "dev" })).toBe("#dev");
    expect(savedPlace({ channel_id: "D1", channel_name: "D1" })).toBe("Direct message");
  });
});
