import { describe, expect, it } from "vitest";
import { parsePaletteQuery } from "./palettePrefix";

describe("parsePaletteQuery", () => {
  it.each([
    ["deploy", "all", "deploy"],
    ["> stop", "commands", "stop"],
    ["/grill", "skills", "grill"],
    ["@work", "projects", "work"],
    ["#42", "prs", "42"],
    ["! standup", "slack", "standup"],
    ["?why is CI red", "agent", "why is CI red"],
  ])("%s → %s", (raw, mode, text) => {
    expect(parsePaletteQuery(raw)).toEqual({ mode, text });
  });
});
