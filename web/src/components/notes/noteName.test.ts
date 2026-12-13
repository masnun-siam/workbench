import { describe, expect, it } from "vitest";
import { tidyNoteName } from "./noteName";

describe("tidyNoteName", () => {
  it("spaces a trailing hyphen and underscores", () => {
    expect(tidyNoteName("Weekly sync- EPS live")).toBe("Weekly sync - EPS live");
    expect(tidyNoteName("design_review_notes.md")).toBe("design review notes");
  });
  it("leaves hyphenated words and clean names alone", () => {
    expect(tidyNoteName("Follow-up call")).toBe("Follow-up call");
  });
});
