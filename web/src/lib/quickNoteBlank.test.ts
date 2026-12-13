// @ui-tokens
import { describe, expect, it } from "vitest";
import { isBlankNeverEdited } from "./quickNoteBlank";

const base = {
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  title: "Untitled note",
  body: "",
  trashed_at: null,
};

describe("isBlankNeverEdited", () => {
  it("accepts a fresh default note and an empty title", () => {
    expect(isBlankNeverEdited(base)).toBe(true);
    expect(isBlankNeverEdited({ ...base, title: "" })).toBe(true);
    expect(isBlankNeverEdited({ ...base, body: "  \n " })).toBe(true);
  });
  it("rejects an edited, titled, filled or trashed note", () => {
    expect(isBlankNeverEdited({ ...base, updated_at: "2026-01-01T00:00:01Z" })).toBe(false);
    expect(isBlankNeverEdited({ ...base, title: "Plan" })).toBe(false);
    expect(isBlankNeverEdited({ ...base, body: "x" })).toBe(false);
    expect(isBlankNeverEdited({ ...base, trashed_at: "2026-01-02T00:00:00Z" })).toBe(false);
  });
});
