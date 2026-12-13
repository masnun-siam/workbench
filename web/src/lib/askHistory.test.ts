import { describe, expect, it } from "vitest";
import { chatTitle, groupChats, searchChats } from "./askHistory";

// Fixed clock: Wednesday 2026-12-16 12:00 local.
const NOW = new Date(2026, 11, 16, 12, 0, 0);
const at = (d: number, h = 9) => new Date(2026, 11, d, h, 0, 0).toISOString();

describe("chatTitle", () => {
  it("shows error strings as Untitled chat", () => {
    expect(chatTitle({ title: "HTTP 500 from provider" })).toBe("Untitled chat");
    expect(chatTitle({ title: "error: boom" })).toBe("Untitled chat");
    expect(chatTitle({ title: "ERROR something" })).toBe("Untitled chat");
    expect(chatTitle({ title: "" })).toBe("Untitled chat");
    expect(chatTitle({ title: null })).toBe("Untitled chat");
  });
  it("keeps normal titles and adds an ellipsis at 80 characters", () => {
    expect(chatTitle({ title: "Triage PRs" })).toBe("Triage PRs");
    expect(chatTitle({ title: "HTTP is a protocol" })).toBe("HTTP is a protocol");
    expect(chatTitle({ title: "a".repeat(79) })).toBe("a".repeat(79));
    expect(chatTitle({ title: "a".repeat(80) })).toBe(`${"a".repeat(80)}…`);
  });
});

describe("searchChats", () => {
  const chats = [{ title: "Morning brief" }, { title: "HTTP 500" }, { title: "Slack catchup" }];
  it("matches case-insensitively and returns all for a blank query", () => {
    expect(searchChats(chats, "BRIEF")).toEqual([chats[0]]);
    expect(searchChats(chats, "  ")).toEqual(chats);
    expect(searchChats(chats, "zzzqx")).toEqual([]);
  });
  it("searches the displayed title", () => {
    expect(searchChats(chats, "untitled")).toEqual([chats[1]]);
  });
});

describe("groupChats", () => {
  it("groups by local day against the clock and drops empty groups", () => {
    const chats = [
      { id: "a", created_at: at(16, 8) },
      { id: "b", created_at: at(15, 23) },
      { id: "c", created_at: at(12) },
      { id: "d", created_at: at(9) },
      { id: "e", created_at: "not a date" },
    ];
    const groups = groupChats(chats, NOW);
    expect(groups.map((g) => g.label)).toEqual(["Today", "Yesterday", "This week", "Older"]);
    expect(groups.map((g) => g.chats.map((c) => c.id))).toEqual([["a"], ["b"], ["c"], ["d", "e"]]);
    expect(groupChats([chats[0]], NOW).map((g) => g.label)).toEqual(["Today"]);
  });
});
