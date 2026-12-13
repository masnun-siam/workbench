import { describe, expect, it } from "vitest";
import { TAB_IDS } from "../../e2e/tabs";
import { TAB_ALIASES } from "../lib/deepLink";

/** Tab ids in one list and not the other, both ways. */
function tabDrift(app: Iterable<string>, e2e: Iterable<string>) {
  const a = new Set(app);
  const b = new Set(e2e);
  return {
    missingFromE2e: [...a].filter((t) => !b.has(t)).sort(),
    extraInE2e: [...b].filter((t) => !a.has(t)).sort(),
  };
}

describe("e2e tab list", () => {
  it("matches the tab ids in TAB_ALIASES", () => {
    expect(tabDrift(Object.values(TAB_ALIASES), TAB_IDS)).toEqual({ missingFromE2e: [], extraInE2e: [] });
    expect(new Set(TAB_IDS).size).toBe(TAB_IDS.length);
  });

  it("reports a tab missing from the e2e list", () => {
    const withoutMake = TAB_IDS.filter((t) => t !== "make");
    expect(tabDrift(Object.values(TAB_ALIASES), withoutMake)).toEqual({
      missingFromE2e: ["make"],
      extraInE2e: [],
    });
  });

  it("reports a tab the app does not have", () => {
    expect(tabDrift(Object.values(TAB_ALIASES), [...TAB_IDS, "ghost"]).extraInE2e).toEqual(["ghost"]);
  });
});
