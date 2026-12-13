import { expect, test, type Page } from "@playwright/test";
import { expectNoAxeViolations, expectNoOverflow, expectTouchTargets, openTab } from "./support/checks";
import { cellTags, SMOKE, THEMES, VIEWPORTS } from "./support/matrix";
import { mockApi } from "./support/mockApi";
import { cellKey, knownFailure, type CheckName } from "./known-failures";
import { TAB_IDS } from "./tabs";
import { allTabFixtures } from "./fixtures/tabs";

/**
 * Every tab × viewport × theme runs the three shell checks. Dark cells are tagged
 * @smoke (`make test`); light cells run in `make test-full`. Page specs copy this
 * loop in their own files and never edit this one.
 */
const CHECKS: Record<CheckName, (page: Page) => Promise<void>> = {
  overflow: expectNoOverflow,
  touch: expectTouchTargets,
  axe: (page) => expectNoAxeViolations(page),
};

for (const theme of THEMES) {
  test.describe(`${theme}`, () => {
    test.use({ colorScheme: theme });
    for (const viewport of VIEWPORTS) {
      test.describe(`${viewport.name}`, () => {
        test.use({ viewport: { width: viewport.width, height: viewport.height } });
        for (const tab of TAB_IDS) {
          for (const [check, run] of Object.entries(CHECKS) as [CheckName, (page: Page) => Promise<void>][]) {
            const key = cellKey(tab, viewport.name, theme, check);
            test(key, { tag: cellTags(theme) }, async ({ page }) => {
              const known = knownFailure(key);
              // Like test.fail(), but by hand so an unmocked request still fails a known cell.
              if (known) {
                test.info().annotations.push({
                  type: "known failure",
                  description: `#${known.issue} ${known.findings.join(", ")}: ${known.reason}`,
                });
              }
              const calls = await mockApi(page, allTabFixtures);
              await openTab(page, tab);
              let checkError: unknown = null;
              try {
                await run(page);
              } catch (err) {
                checkError = err;
              }
              expect(calls.unmatched, "requests with no fixture").toEqual([]);
              // A crash in the check itself (not a failed assertion) is never an expected failure.
              if (checkError && !(checkError instanceof Error && "matcherResult" in checkError)) throw checkError;
              if (known) {
                expect(
                  checkError,
                  `"${key}" passes now: delete it from e2e/known-failures.ts (#${known.issue})`,
                ).not.toBeNull();
              } else if (checkError) {
                throw checkError;
              }
            });
          }
        }
      });
    }
  });
}

test.describe("harness", { tag: SMOKE }, () => {
  test("the app loads against the mocks: no service worker, no Unlock screen, nothing unmocked", async ({ page }) => {
    const calls = await mockApi(page, allTabFixtures);
    await openTab(page, "home");
    // registerServiceWorker() registers on `load`; give it that chance.
    await page.waitForLoadState("load");
    const registrations = await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length);
    expect(registrations).toBe(0);
    await expect(page.getByText("Unlock Workbench")).toHaveCount(0);
    expect(calls.of("GET /api/health").length).toBeGreaterThan(0);
    expect(calls.of("GET /api/health")[0].headers.authorization).toBe("Bearer test-token");
    expect(calls.unmatched).toEqual([]);
  });
});
