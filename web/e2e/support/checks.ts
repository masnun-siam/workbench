import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import type { TabId } from "../tabs";

/** Most offenders listed in one failure message. */
const MAX_REPORTED = 12;

/**
 * Opens a tab by deep link and waits until its lazy page has rendered. Never waits
 * for `networkidle`: the `runs` and `health` queries poll for as long as the page is open.
 */
export async function openTab(page: Page, tabId: TabId): Promise<void> {
  await page.goto(`/?tab=${tabId}`);
  const main = page.locator("main");
  await expect(main).toBeVisible();
  // App.tsx's <Suspense> fallback while the tab's chunk loads.
  await expect(main.getByText("Loading…", { exact: true })).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

interface OverflowOffender {
  selector: string;
  scrollWidth: number;
  clientWidth: number;
}

/**
 * Fails when the document scrolls sideways, or when any visible element's content
 * is wider than the element while its `overflow-x` is `visible` or `hidden`
 * (content spills out or is cut off). A container that scrolls (`auto`/`scroll`)
 * may scroll, and an ellipsis truncation (`text-overflow: ellipsis`) is intended.
 */
export async function expectNoOverflow(page: Page): Promise<void> {
  const result = await page.evaluate(() => {
    const path = (el: Element): string => {
      const parts: string[] = [];
      let cur: Element | null = el;
      while (cur && cur !== document.body && parts.length < 4) {
        let part = cur.tagName.toLowerCase();
        if (cur.id) part += `#${cur.id}`;
        const cls = [...cur.classList].slice(0, 2);
        if (cls.length) part += `.${cls.join(".")}`;
        parts.unshift(part);
        cur = cur.parentElement;
      }
      return parts.join(" > ");
    };
    // True when an in-flow child (element or text) ends past the element's inner
    // right edge. Absolutely placed children (badges, popovers pinned to a corner)
    // are left out: they sit outside on purpose. A child whose own content
    // overflows is reported for itself, so each offender is the innermost box.
    const inFlowChildOverflows = (el: HTMLElement): boolean => {
      const innerRight = el.getBoundingClientRect().left + el.clientLeft + el.clientWidth + 1;
      for (const child of el.childNodes) {
        let right = -Infinity;
        if (child instanceof Element) {
          const pos = getComputedStyle(child).position;
          if (pos === "absolute" || pos === "fixed") continue;
          right = child.getBoundingClientRect().right;
        } else if (child.nodeType === Node.TEXT_NODE && child.textContent?.trim()) {
          const range = document.createRange();
          range.selectNodeContents(child);
          right = range.getBoundingClientRect().right;
        }
        if (right > innerRight) return true;
      }
      return false;
    };
    const doc = document.documentElement;
    const offenders: { selector: string; scrollWidth: number; clientWidth: number }[] = [];
    for (const el of document.body.querySelectorAll("*")) {
      if (!(el instanceof HTMLElement) || el.clientWidth === 0) continue;
      if (!el.checkVisibility({ checkVisibilityCSS: true })) continue;
      const style = getComputedStyle(el);
      if (style.overflowX !== "visible" && style.overflowX !== "hidden" && style.overflowX !== "clip") continue;
      if (style.textOverflow === "ellipsis") continue;
      // One pixel of slack for sub-pixel rounding.
      if (el.scrollWidth > el.clientWidth + 1 && inFlowChildOverflows(el)) {
        offenders.push({ selector: path(el), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth });
      }
    }
    return {
      document: { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth },
      offenders,
    };
  });
  const problems: string[] = [];
  if (result.document.scrollWidth > result.document.clientWidth) {
    problems.push(
      `document scrolls sideways: scrollWidth ${result.document.scrollWidth} > clientWidth ${result.document.clientWidth}`,
    );
  }
  problems.push(...result.offenders.slice(0, MAX_REPORTED).map(formatOverflow));
  if (result.offenders.length > MAX_REPORTED) problems.push(`…and ${result.offenders.length - MAX_REPORTED} more`);
  expect(problems, `horizontal overflow:\n  ${problems.join("\n  ")}`).toEqual([]);
}

function formatOverflow(o: OverflowOffender): string {
  return `${o.selector}: scrollWidth ${o.scrollWidth} > clientWidth ${o.clientWidth}`;
}

/** Interactive elements the touch-target rule measures. */
export const INTERACTIVE_SELECTOR = [
  "a[href]",
  "button",
  "input:not([type=hidden])",
  "select",
  "textarea",
  "summary",
  "[role=button]",
  "[role=link]",
  "[role=tab]",
  "[role=menuitem]",
  "[role=checkbox]",
  "[role=switch]",
  "[role=option]",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

/**
 * Touch-target size (FR-3). Below 768 px wide, or on a coarse pointer, every
 * visible interactive element must be at least 44×44. From 768 px on a fine
 * pointer, icon-only buttons (no visible text) must be at least 32×32. Hidden
 * elements (`display: none`, `visibility: hidden`, zero size) are ignored.
 */
export async function expectTouchTargets(page: Page): Promise<void> {
  const offenders = await page.evaluate((selector) => {
    const coarse = window.innerWidth < 768 || window.matchMedia("(pointer: coarse)").matches;
    const min = coarse ? 44 : 32;
    const path = (el: Element): string => {
      const parts: string[] = [];
      let cur: Element | null = el;
      while (cur && cur !== document.body && parts.length < 3) {
        let part = cur.tagName.toLowerCase();
        if (cur.id) part += `#${cur.id}`;
        const cls = [...cur.classList].slice(0, 2);
        if (cls.length) part += `.${cls.join(".")}`;
        parts.unshift(part);
        cur = cur.parentElement;
      }
      return parts.join(" > ");
    };
    const isButton = (el: Element) => el.tagName === "BUTTON" || el.getAttribute("role") === "button";
    const out: { selector: string; name: string; width: number; height: number; min: number }[] = [];
    for (const el of document.querySelectorAll(selector)) {
      if (!el.checkVisibility({ checkVisibilityCSS: true })) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const text = (el.textContent ?? "").trim();
      if (!coarse && !(isButton(el) && text === "")) continue;
      if (r.width + 0.5 >= min && r.height + 0.5 >= min) continue;
      const name =
        el.getAttribute("aria-label") ?? el.getAttribute("title") ?? (text || (el as HTMLInputElement).placeholder || "");
      out.push({
        selector: path(el),
        name: name.slice(0, 40),
        width: Math.round(r.width),
        height: Math.round(r.height),
        min,
      });
    }
    return out;
  }, INTERACTIVE_SELECTOR);
  const lines = offenders
    .slice(0, MAX_REPORTED)
    .map((o) => `${o.selector} "${o.name}": ${o.width}×${o.height} < ${o.min}×${o.min}`);
  if (offenders.length > MAX_REPORTED) lines.push(`…and ${offenders.length - MAX_REPORTED} more`);
  expect(lines, `touch targets too small:\n  ${lines.join("\n  ")}`).toEqual([]);
}

/** WCAG 2.1 A and AA, the org default for frontend. */
export const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

/**
 * Fails on axe violations of `serious` or `critical` impact. `rules` scopes the run
 * to those rule ids (for example `["color-contrast"]`) instead of the WCAG tags.
 */
export async function expectNoAxeViolations(page: Page, options: { rules?: string[] } = {}): Promise<void> {
  let builder = new AxeBuilder({ page });
  builder = options.rules?.length ? builder.withRules(options.rules) : builder.withTags(AXE_TAGS);
  const { violations } = await builder.analyze();
  const bad = violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  const lines = bad.map((v) => {
    const first = v.nodes[0]?.target.join(" ") ?? "(no node)";
    return `${v.id} [${v.impact}] ${first} (${v.nodes.length} node${v.nodes.length === 1 ? "" : "s"})`;
  });
  expect(lines, `axe serious/critical violations:\n  ${lines.join("\n  ")}`).toEqual([]);
}
