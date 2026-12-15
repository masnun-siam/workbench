import { describe, expect, it } from "vitest";
import { mentionedFiles, mentionsFrontdoor, mentionTokenAt } from "./mentions";

describe("mentions", () => {
  it("detects @frontdoor as its own word", () => {
    expect(mentionsFrontdoor("@frontdoor save this")).toBe(true);
    expect(mentionsFrontdoor("save this @FrontDoor")).toBe(true);
    expect(mentionsFrontdoor("mail me@frontdoor.dev")).toBe(false);
    expect(mentionsFrontdoor("@frontdoors")).toBe(false);
    expect(mentionsFrontdoor("hey @frontdoor, save it")).toBe(true);
  });

  it("lists referenced files, not @frontdoor", () => {
    expect(mentionedFiles("@frontdoor note @src/a.ts and @web/src/, also @src/a.ts.")).toEqual([
      "src/a.ts",
      "web/src",
    ]);
  });

  it("finds the token at the caret", () => {
    expect(mentionTokenAt("look at @src/ma", 15)).toEqual({ start: 8, query: "src/ma" });
    expect(mentionTokenAt("@", 1)).toEqual({ start: 0, query: "" });
    expect(mentionTokenAt("me@x", 4)).toBeNull();
    expect(mentionTokenAt("@a b", 4)).toBeNull();
  });
});
