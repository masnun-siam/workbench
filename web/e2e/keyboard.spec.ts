import { expect, test } from "@playwright/test";
import { openTab } from "./support/checks";
import { SMOKE } from "./support/matrix";
import { mockApi } from "./support/mockApi";
import { allTabFixtures } from "./fixtures/tabs";

/** Keyboard-first shell (lib/shortcuts): go-to chords, list nav, help, rebinding. */
test.describe("keyboard", { tag: SMOKE }, () => {
  test.beforeEach(async ({ page }) => {
    await mockApi(page, allTabFixtures);
  });

  test("g r jumps to Runs and j moves the list cursor", async ({ page }) => {
    await openTab(page, "home");
    await page.locator("main").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("g");
    await expect(page.getByRole("status").filter({ hasText: "g …" })).toBeVisible();
    await page.keyboard.press("r");
    await expect(page).toHaveURL(/tab=runs/);
    // The fixture's runs are all finished; the default filter is Active.
    await page.getByRole("radio", { name: /^All/ }).click();
    await page.keyboard.press("j");
    await expect(page.locator('[data-kbd-active="true"]')).toHaveCount(1);
    await expect(page).toHaveURL(/run=/);
  });

  test("/ focuses search, and chords don't fire while typing", async ({ page }) => {
    await openTab(page, "quick-notes");
    await page.locator("main").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("/");
    const search = page.getByPlaceholder("Search notes, #tags…");
    await expect(search).toBeFocused();
    await page.keyboard.type("gr");
    await expect(page).toHaveURL(/tab=quick-notes/);
    await expect(search).toHaveValue("gr");
  });

  test("? lists the shortcuts, and a rebinding in Settings works and shows there", async ({ page }) => {
    await openTab(page, "settings");
    await page.goto("/?tab=settings&section=keyboard");
    const goTo = page.getByRole("region", { name: "Go to" });
    const runsRow = goTo.locator("div.py-2").filter({ hasText: "Runs & Terminal" });
    await runsRow.getByRole("button", { name: "Change" }).click();
    await page.keyboard.press("g");
    await page.keyboard.press("x");
    await expect(runsRow.getByText("changed")).toBeVisible();

    await page.locator("main").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("g");
    await page.keyboard.press("x");
    await expect(page).toHaveURL(/tab=runs/);

    await page.keyboard.press("?");
    const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(help).toBeVisible();
    await expect(help.getByRole("region", { name: "Go to" }).getByText("g x")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(help).toHaveCount(0);
  });
});
