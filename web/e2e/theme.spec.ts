import { expect, test, type Page } from "@playwright/test";
import { expectNoAxeViolations, openTab } from "./support/checks";
import { SMOKE, THEMES } from "./support/matrix";
import { mockApi } from "./support/mockApi";
import { cellKey, knownFailure } from "./known-failures";
import { TAB_IDS } from "./tabs";
import { allTabFixtures } from "./fixtures/tabs";

/** The page surface per theme (index.html's boot <style>, the zinc-950 token). */
const SURFACE = { dark: "rgb(9, 9, 11)", light: "rgb(252, 252, 252)" } as const;
const THEME_COLOR = { dark: "#09090b", light: "#fcfcfc" } as const;

async function themeState(page: Page) {
  return page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    background: getComputedStyle(document.documentElement).backgroundColor,
    themeColor: document.querySelector('meta[name="theme-color"]')?.getAttribute("content"),
    colorScheme: document.querySelector('meta[name="color-scheme"]')?.getAttribute("content"),
    appRendered: (document.getElementById("root")?.childElementCount ?? 0) > 0,
  }));
}

test.describe("theme before first paint", { tag: SMOKE }, () => {
  for (const os of THEMES) {
    test.describe(`OS ${os}`, () => {
      test.use({ colorScheme: os });

      test(`no stored choice: the first frame is ${os}, before any app JS or CSS`, async ({ page }) => {
        await mockApi(page, allTabFixtures);
        // Hold back the stylesheet and the entry script: only index.html's inline boot code runs.
        const held: (() => Promise<void>)[] = [];
        await page.route(/\/(assets|src)\/.*\.(js|css|tsx?)(\?.*)?$/, (route) => {
          held.push(() => route.continue());
        });
        await page.goto("/", { waitUntil: "commit" });
        await page.waitForFunction(() => document.body !== null);
        const state = await themeState(page);
        expect(state).toMatchObject({
          theme: os,
          background: SURFACE[os],
          themeColor: THEME_COLOR[os],
          colorScheme: os,
          appRendered: false,
        });
        expect(held.length).toBeGreaterThan(0);
        await Promise.all(held.map((go) => go()));
      });
    });
  }
});

test.describe("theme choice", { tag: SMOKE }, () => {
  test.use({ colorScheme: "dark" });

  test("a stored Light survives a reload with the OS dark; System follows the OS", async ({ page }) => {
    await mockApi(page, allTabFixtures);
    await openTab(page, "home");
    expect((await themeState(page)).theme).toBe("dark");
    await page.evaluate(() => localStorage.setItem("wb.theme", "light"));
    await page.reload();
    await expect(page.locator("main")).toBeVisible();
    expect(await themeState(page)).toMatchObject({ theme: "light", background: SURFACE.light, themeColor: "#fcfcfc" });
    await page.evaluate(() => localStorage.setItem("wb.theme", "system"));
    await page.reload();
    expect((await themeState(page)).theme).toBe("dark");
    // With System, an OS change flips the running app without a reload.
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#fcfcfc");
  });

  test("the choice is per browser context: a fresh context has none", async ({ browser, page }) => {
    await mockApi(page, allTabFixtures, { theme: "light" });
    await openTab(page, "home");
    expect((await themeState(page)).theme).toBe("light");
    const fresh = await browser.newContext({ colorScheme: "dark" });
    const other = await fresh.newPage();
    await other.route("**/api/**", (r) => r.fulfill({ status: 404, body: "{}" }));
    await other.goto("/", { waitUntil: "commit" });
    await other.waitForFunction(() => document.documentElement.dataset.theme !== undefined);
    expect(await other.evaluate(() => localStorage.getItem("wb.theme"))).toBeNull();
    expect(await other.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
    await fresh.close();
  });

  test("private mode (storage throws): the app follows the OS and does not fail on the theme", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript(() => {
      const throwing = new Proxy(window.localStorage, {
        get(target, prop) {
          if (prop === "getItem" || prop === "setItem") {
            return () => {
              throw new DOMException("The operation is insecure.", "SecurityError");
            };
          }
          const v = Reflect.get(target, prop);
          return typeof v === "function" ? v.bind(target) : v;
        },
      });
      Object.defineProperty(window, "localStorage", { configurable: true, get: () => throwing });
    });
    await page.route("**/api/**", (r) => r.fulfill({ status: 401, body: "{}" }));
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("/", { waitUntil: "commit" });
    await page.waitForFunction(() => document.documentElement.dataset.theme !== undefined);
    expect(await themeState(page)).toMatchObject({ theme: "light", background: SURFACE.light });
    await page.waitForLoadState("load");
    expect(errors.filter((m) => /theme/i.test(m))).toEqual([]);
  });
});

test.describe("focus ring", { tag: SMOKE }, () => {
  for (const theme of THEMES) {
    test(`${theme}: a button and a link show a 2px accent outline offset 2px under :focus-visible`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      await mockApi(page, allTabFixtures);
      await openTab(page, "home");
      // Plain elements with no classes of their own: only the base rule styles them.
      await page.evaluate(() => {
        const box = document.createElement("div");
        box.innerHTML =
          '<input id="ring-start" aria-label="start"><button id="ring-button">B</button><a id="ring-link" href="#x">L</a><span id="ring-accent" style="color: var(--color-accent)">a</span>';
        document.body.prepend(box);
      });
      await page.focus("#ring-start");
      const accent = await page.$eval("#ring-accent", (el) => getComputedStyle(el).color);
      for (const id of ["ring-button", "ring-link"]) {
        await page.keyboard.press("Tab");
        const el = page.locator(`#${id}`);
        await expect(el).toBeFocused();
        // Retrying: reduced motion still gives every property a 0.01 ms transition.
        await expect(el).toHaveCSS("outline-style", "solid");
        await expect(el).toHaveCSS("outline-width", "2px");
        await expect(el).toHaveCSS("outline-offset", "2px");
        await expect(el).toHaveCSS("outline-color", accent);
      }
    });
  }
});

/**
 * Contrast in both themes over every tab (FR-4, G-19, G-20). Cells that fail for a
 * page-specific reason are in known-failures.ts as "<tab> <viewport> <theme> contrast"
 * with the issue that fixes them; a listed cell that passes fails the run.
 */
const CONTRAST_VIEWPORTS = [
  { name: "390", width: 390, height: 844 },
  { name: "1440", width: 1440, height: 900 },
] as const;

for (const theme of THEMES) {
  test.describe(`contrast ${theme}`, () => {
    test.use({ colorScheme: theme });
    for (const vp of CONTRAST_VIEWPORTS) {
      test.describe(vp.name, () => {
        test.use({ viewport: { width: vp.width, height: vp.height } });
        for (const tab of TAB_IDS) {
          const key = cellKey(tab, vp.name, theme, "contrast");
          test(key, { tag: theme === "dark" ? [SMOKE] : [] }, async ({ page }) => {
            const known = knownFailure(key);
            if (known) {
              test.info().annotations.push({ type: "known failure", description: `#${known.issue} ${known.findings.join(", ")}: ${known.reason}` });
            }
            const calls = await mockApi(page, allTabFixtures);
            await openTab(page, tab);
            let checkError: unknown = null;
            try {
              await expectNoAxeViolations(page, { rules: ["color-contrast"] });
            } catch (err) {
              checkError = err;
            }
            expect(calls.unmatched, "requests with no fixture").toEqual([]);
            if (checkError && !(checkError instanceof Error && "matcherResult" in checkError)) throw checkError;
            if (known) {
              expect(checkError, `"${key}" passes now: delete it from e2e/known-failures.ts (#${known.issue})`).not.toBeNull();
            } else if (checkError) {
              throw checkError;
            }
          });
        }
      });
    }
  });
}
