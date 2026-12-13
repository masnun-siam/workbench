import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { highlightCode, LANGUAGES } from "./shiki";

// Every language `langFromPath` can return, read from its source so the two never drift.
const prUtils = readFileSync(resolve(__dirname, "../components/pr/prUtils.ts"), "utf8");
const body = prUtils.slice(prUtils.indexOf("export function langFromPath"));
const fnBody = body.slice(0, body.indexOf("\n}\n"));
const RETURNED = new Set([...fnBody.matchAll(/(?::\s*|return\s+)"([a-z+#-]+)"/g)].map((m) => m[1]));

describe("lib/shiki", () => {
  it("has a grammar for exactly the languages langFromPath returns", () => {
    expect(RETURNED.size).toBeGreaterThan(30);
    expect(new Set(Object.keys(LANGUAGES))).toEqual(RETURNED);
  });

  it("returns coloured tokens for every language in both themes", { timeout: 60_000 }, async () => {
    for (const lang of Object.keys(LANGUAGES)) {
      const [dark, light] = await Promise.all([
        highlightCode("x = 1\nfoo()", lang, "dark"),
        highlightCode("x = 1\nfoo()", lang, "light"),
      ]);
      expect(dark, lang).toHaveLength(2);
      expect(light, lang).toHaveLength(2);
      expect(dark.flat().map((t) => t.content).join(""), lang).toBe("x = 1foo()");
      expect(dark.flat().every((t) => typeof t.color === "string"), lang).toBe(true);
    }
  });

  it("uses different colours for the two themes", async () => {
    const [dark, light] = await Promise.all([
      highlightCode("const a = 1;", "typescript", "dark"),
      highlightCode("const a = 1;", "typescript", "light"),
    ]);
    expect(dark[0][0].color).not.toBe(light[0][0].color);
  });

  it("falls back to plain text for an unknown or missing language, without throwing", async () => {
    await expect(highlightCode("a\nb", "wolfram", "dark")).resolves.toEqual([[{ content: "a" }], [{ content: "b" }]]);
    await expect(highlightCode("a", null, "light")).resolves.toEqual([[{ content: "a" }]]);
  });
});
