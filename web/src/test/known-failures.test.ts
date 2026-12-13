import { describe, expect, it } from "vitest";
import { cellKey, isKnownFailure, KNOWN_FAILURES, knownFailure } from "../../e2e/known-failures";
import { TAB_IDS } from "../../e2e/tabs";

const FINDING_ID = /^[GABCD]-\d{2}$/;
const VIEWPORTS = new Set(["390", "768", "1440"]);
const THEMES = new Set(["dark", "light"]);
const CHECKS = new Set(["overflow", "touch", "axe"]);

describe("known-failures lookup", () => {
  it("finds a listed key and not an unlisted one", () => {
    const listed = Object.keys(KNOWN_FAILURES)[0];
    expect(listed).toBeDefined();
    expect(isKnownFailure(listed)).toBe(true);
    expect(knownFailure(listed)).toBe(KNOWN_FAILURES[listed]);
    expect(isKnownFailure("home 390 dark nope")).toBe(false);
    expect(knownFailure("home 390 dark nope")).toBeUndefined();
    // Inherited object keys are not entries.
    expect(isKnownFailure("constructor")).toBe(false);
  });

  it("builds keys as '<tab> <viewport> <theme> <check>'", () => {
    expect(cellKey("runs", "768", "dark", "overflow")).toBe("runs 768 dark overflow");
  });

  it("gives every entry a well-formed key, a finding ID, an owning issue (#5–#10) and a reason", () => {
    const tabs = new Set<string>(TAB_IDS);
    for (const [key, entry] of Object.entries(KNOWN_FAILURES)) {
      const [tab, viewport, theme, check, ...rest] = key.split(" ");
      expect(rest, key).toEqual([]);
      expect(tabs.has(tab), `${key}: tab`).toBe(true);
      expect(VIEWPORTS.has(viewport), `${key}: viewport`).toBe(true);
      expect(THEMES.has(theme), `${key}: theme`).toBe(true);
      expect(CHECKS.has(check), `${key}: check`).toBe(true);
      expect(entry.findings.length, `${key}: findings`).toBeGreaterThan(0);
      for (const id of entry.findings) expect(id, key).toMatch(FINDING_ID);
      expect(entry.issue, `${key}: issue`).toBeGreaterThanOrEqual(5);
      expect(entry.issue, `${key}: issue`).toBeLessThanOrEqual(10);
      expect(entry.reason.trim(), `${key}: reason`).not.toBe("");
    }
  });
});
