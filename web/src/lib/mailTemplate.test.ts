import { describe, expect, it } from "vitest";
import { extractVars, fill, hasPlaceholder, humanize, isValidEmail, parseAddrs } from "./mailTemplate";

describe("extractVars", () => {
  it("dedupes in order of first appearance across fields and skips date", () => {
    const vars = extractVars(["{{email}}", "Re {{topic|the launch}}", "Hi {{client_name}}, {{date}} {{topic}} {{email}}"]);
    expect(vars).toEqual([{ name: "email" }, { name: "topic", default: "the launch" }, { name: "client_name" }]);
  });
  it("reads a single string, trims names, keeps default spaces and pipes", () => {
    expect(extractVars("{{ a | x y }} {{b|p|q}} {{}}")).toEqual([
      { name: "a", default: " x y " },
      { name: "b", default: "p|q" },
    ]);
  });
  it("takes a later default when the first use has none", () => {
    expect(extractVars("{{a}} {{a|d}}")).toEqual([{ name: "a", default: "d" }]);
  });
});

describe("fill", () => {
  const today = new Date(2026, 11, 17);
  it("substitutes values, defaults and date", () => {
    expect(fill("Hi {{name}}, {{topic|launch}} on {{date}}", { name: "Ann" }, today)).toBe("Hi Ann, launch on 17 December 2026");
    expect(fill("{{topic|launch}}", { topic: "pricing" }, today)).toBe("pricing");
  });
  it("a blank value falls back to the default, no default leaves the placeholder", () => {
    expect(fill("{{a|d}} {{b}}", { a: "  ", b: "" }, today)).toBe("d {{b}}");
  });
});

describe("humanize", () => {
  it("makes a label", () => {
    expect(humanize("client_name")).toBe("Client name");
    expect(humanize("pr-url")).toBe("Pr url");
    expect(humanize("clientName")).toBe("Client name");
    expect(humanize("x")).toBe("X");
  });
});

describe("addresses", () => {
  it("parseAddrs splits on commas, semicolons and newlines", () => {
    expect(parseAddrs("a@b.co, c@d.co;e@f.co\n g@h.co ,")).toEqual(["a@b.co", "c@d.co", "e@f.co", "g@h.co"]);
    expect(parseAddrs("  ")).toEqual([]);
  });
  it("isValidEmail", () => {
    for (const ok of ["a@b.co", "first.last+tag@sub.example.com"]) expect(isValidEmail(ok)).toBe(true);
    for (const bad of ["", "a", "a@b", "@b.co", "a@@b.co", "a b@c.co", "a@b..co", "A <a@b.co>", "a@.co"]) {
      expect(isValidEmail(bad)).toBe(false);
    }
  });
  it("hasPlaceholder", () => {
    expect(hasPlaceholder("x {{a}}")).toBe(true);
    expect(hasPlaceholder("x")).toBe(false);
  });
});
