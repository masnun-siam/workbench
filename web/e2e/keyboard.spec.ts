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

  test("⌘⇧K palette: fuzzy search, scope prefix, ? opens the composer, ⌘/ toggles it", async ({ page }) => {
    await openTab(page, "home");
    await page.locator("main").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("ControlOrMeta+Shift+K");
    const box = page.getByRole("combobox", { name: "Search commands" });
    await expect(box).toBeFocused();
    await box.fill("stng");
    await expect(page.getByRole("option").first()).toContainText("Settings");
    await box.fill(">");
    await expect(page.getByText("Commands", { exact: true })).toBeVisible();
    await box.fill("");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("?why is CI red");
    await expect(page.getByPlaceholder(/ask anything/i)).toHaveValue("why is CI red");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Command palette" })).toBeHidden();
    await page.keyboard.press("ControlOrMeta+/");
    await expect(page.getByPlaceholder(/ask anything/i)).toBeFocused();
    await page.keyboard.press("ControlOrMeta+/");
    await expect(page.getByRole("dialog", { name: "Command palette" })).toBeHidden();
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
