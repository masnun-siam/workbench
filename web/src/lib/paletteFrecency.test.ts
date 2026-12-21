import { beforeEach, describe, expect, it } from "vitest";
import { frecencyReader, recordPaletteUse } from "./paletteFrecency";

describe("palette frecency", () => {
  beforeEach(() => localStorage.clear());

  it("boosts what is picked often, and fades with age", () => {
    const now = Date.parse("2026-12-21T12:00:00Z");
    recordPaletteUse("a", now);
    recordPaletteUse("a", now);
    recordPaletteUse("b", now);
    recordPaletteUse("old", now - 60 * 86_400_000);
    const score = frecencyReader(now);
    expect(score("a")).toBeGreaterThan(score("b"));
    expect(score("b")).toBeGreaterThan(score("old"));
    expect(score("never")).toBe(0);
  });
});
