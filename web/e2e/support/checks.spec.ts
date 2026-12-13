import { expect, test, type Page } from "@playwright/test";
import { expectNoAxeViolations, expectNoOverflow, expectTouchTargets } from "./checks";
import { SMOKE } from "./matrix";
import { mockApi, respond } from "./mockApi";

/**
 * Self-tests for the shared helpers: each one must reject a deliberately bad page
 * and pass a clean one, so a check that silently stopped checking fails here.
 * All in the smoke run.
 */

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

function html(body: string): string {
  return `<!doctype html><html lang="en"><head><title>Check</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;font:16px sans-serif">${body}</body></html>`;
}

async function failureOf(fn: () => Promise<void>): Promise<string> {
  try {
    await fn();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("expected the check to fail, but it passed");
}

test.describe("expectNoOverflow", { tag: SMOKE }, () => {
  test.use({ viewport: PHONE });

  test("rejects a 2000px-wide pane", async ({ page }) => {
    await page.setContent(html(`<main><div id="pane" style="width:2000px">wide</div></main>`));
    const msg = await failureOf(() => expectNoOverflow(page));
    expect(msg).toContain("document scrolls sideways");
  });

  test("rejects content cut off inside an overflow-hidden pane", async ({ page }) => {
    await page.setContent(
      html(`<main><div style="width:200px;overflow:hidden"><div style="width:600px">row</div></div></main>`),
    );
    const msg = await failureOf(() => expectNoOverflow(page));
    expect(msg).toMatch(/scrollWidth 600 > clientWidth 200/);
  });

  test("passes a clean page, a scrolling container, an ellipsis and a pinned badge", async ({ page }) => {
    await page.setContent(
      html(`<main>
        <p>Fits.</p>
        <div style="width:200px;overflow-x:auto"><div style="width:600px">scrolls</div></div>
        <div style="width:100px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">a long label that truncates</div>
        <button style="position:relative;width:44px;height:44px">B<span style="position:absolute;top:-4px;right:-8px;width:16px">3</span></button>
      </main>`),
    );
    await expectNoOverflow(page);
  });
});

test.describe("expectTouchTargets", { tag: SMOKE }, () => {
  test("rejects a 20×20 button at 390", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.setContent(html(`<main><button style="width:20px;height:20px;padding:0">Go</button></main>`));
    const msg = await failureOf(() => expectTouchTargets(page));
    expect(msg).toContain('"Go": 20×20 < 44×44');
  });

  test("rejects an unlabeled 20×20 icon button at 1440", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await page.setContent(
      html(`<main><button style="width:20px;height:20px;padding:0"><svg width="12" height="12"></svg></button></main>`),
    );
    const msg = await failureOf(() => expectTouchTargets(page));
    expect(msg).toContain("20×20 < 32×32");
  });

  test("at 768+ only icon-only buttons are held to 32×32", async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.setContent(
      html(`<main>
        <button style="width:60px;height:20px;padding:0">Text</button>
        <a href="#x" style="font-size:12px">small link</a>
        <button aria-label="Close" style="width:32px;height:32px;padding:0"><svg width="12" height="12"></svg></button>
      </main>`),
    );
    await expectTouchTargets(page);
  });

  test("ignores hidden and zero-size elements, passes 44×44 at 390", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.setContent(
      html(`<main>
        <button style="display:none;width:10px;height:10px">a</button>
        <button style="visibility:hidden;width:10px;height:10px">b</button>
        <button style="width:0;height:0;padding:0;border:0;overflow:hidden">c</button>
        <button style="width:44px;height:44px;padding:0">OK</button>
      </main>`),
    );
    await expectTouchTargets(page);
  });

  test("uses 44×44 at 768+ on a coarse pointer", async ({ browser }) => {
    const context = await browser.newContext({ viewport: DESKTOP, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    try {
      await page.setContent(html(`<main><button style="width:60px;height:36px;padding:0">Text</button></main>`));
      const coarse = await page.evaluate(() => matchMedia("(pointer: coarse)").matches);
      test.skip(!coarse, "this browser does not emulate a coarse pointer");
      const msg = await failureOf(() => expectTouchTargets(page));
      expect(msg).toContain("60×36 < 44×44");
    } finally {
      await context.close();
    }
  });
});

test.describe("expectNoAxeViolations", { tag: SMOKE }, () => {
  test.use({ viewport: DESKTOP });

  test("rejects an img with no alt and a button with no name", async ({ page }) => {
    await page.setContent(
      html(`<main><h1>Page</h1><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="10" height="10"><button></button></main>`),
    );
    const msg = await failureOf(() => expectNoAxeViolations(page));
    expect(msg).toMatch(/image-alt \[critical\] img/);
    expect(msg).toMatch(/button-name \[critical\] button/);
  });

  test("passes a clean page", async ({ page }) => {
    await page.setContent(
      html(`<main><h1>Page</h1><img alt="Logo" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="10" height="10"><button>Save</button></main>`),
    );
    await expectNoAxeViolations(page);
  });

  test("{ rules } scopes the run to those rule ids", async ({ page }) => {
    await page.setContent(html(`<main><h1>Page</h1><button></button><p style="color:#777;background:#888">low contrast</p></main>`));
    await expectNoAxeViolations(page, { rules: ["image-alt"] });
    const msg = await failureOf(() => expectNoAxeViolations(page, { rules: ["color-contrast"] }));
    expect(msg).toContain("color-contrast [serious]");
    expect(msg).not.toContain("button-name");
  });

  test("ignores moderate and minor impact", async ({ page }) => {
    // `region` (content outside landmarks) is a moderate best-practice rule.
    await page.setContent(html(`<div>Outside any landmark</div>`));
    await expectNoAxeViolations(page, { rules: ["region"] });
  });
});

/** A blank page on the preview origin, so `/api/**` requests go through `mockApi`. */
async function blankPage(page: Page): Promise<void> {
  await page.route("**/__blank", (route) =>
    route.fulfill({ contentType: "text/html", body: html("<main>blank</main>") }),
  );
  await page.goto("/__blank");
}

test.describe("mockApi", { tag: SMOKE }, () => {
  test("answers unmocked requests 404 and lists them", async ({ page }) => {
    const calls = await mockApi(page);
    await blankPage(page);
    const res = await page.evaluate(async () => {
      const r = await fetch("/api/nope");
      return { status: r.status, body: await r.json() };
    });
    expect(res).toEqual({ status: 404, body: { error: "unmocked" } });
    expect(calls.unmatched).toEqual(["GET /api/nope"]);
  });

  test("records requests for calls.of, with method, URL, parsed body and headers", async ({ page }) => {
    const calls = await mockApi(page, { "POST /api/make/run": { ok: true } });
    await blankPage(page);
    await page.evaluate(() =>
      fetch("/api/make/run?x=1", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer t" },
        body: JSON.stringify({ target: "test" }),
      }),
    );
    const sent = calls.of("POST /api/make/run");
    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe("POST");
    expect(sent[0].url).toMatch(/\/api\/make\/run\?x=1$/);
    expect(sent[0].body).toEqual({ target: "test" });
    expect(sent[0].headers.authorization).toBe("Bearer t");
    expect(calls.unmatched).toEqual([]);
  });

  test("overrides win; handlers get the request; * matches one segment", async ({ page }) => {
    await mockApi(page, {
      "GET /api/health": { ok: false, auth_required: true, active_runs: 9, tools: [] },
      "GET /api/runs/*": (req) => ({ id: req.path.split("/").pop() }),
    });
    await blankPage(page);
    const out = await page.evaluate(async () => ({
      health: await (await fetch("/api/health")).json(),
      run: await (await fetch("/api/runs/abc")).json(),
    }));
    expect(out.health.active_runs).toBe(9);
    expect(out.run).toEqual({ id: "abc" });
  });

  test("response headers reach the page", async ({ page }) => {
    await mockApi(page, {
      "GET /api/search": respond({ json: [], headers: { "X-Result-Truncated": "true" } }),
    });
    await blankPage(page);
    const header = await page.evaluate(async () => (await fetch("/api/search")).headers.get("X-Result-Truncated"));
    expect(header).toBe("true");
  });

  test("an sse descriptor drives an EventSource", async ({ page }) => {
    await mockApi(page, {
      "GET /api/runs/r1/stream": { sse: [{ type: "a", n: 1 }, { type: "b", n: 2 }] },
    });
    await blankPage(page);
    const events = await page.evaluate(
      () =>
        new Promise<unknown[]>((resolve, reject) => {
          const got: unknown[] = [];
          const es = new EventSource("/api/runs/r1/stream");
          es.onmessage = (ev) => {
            got.push(JSON.parse(ev.data));
            if (got.length === 2) {
              es.close();
              resolve(got);
            }
          };
          setTimeout(() => reject(new Error(`only got ${JSON.stringify(got)}`)), 5000);
        }),
    );
    expect(events).toEqual([{ type: "a", n: 1 }, { type: "b", n: 2 }]);
  });

  test("seeds the token, the project and the theme", async ({ page }) => {
    await mockApi(page);
    await blankPage(page);
    const stored = await page.evaluate(() => ({
      token: localStorage.getItem("workbench_bearer_token"),
      project: localStorage.getItem("wb.selectedProject"),
      theme: localStorage.getItem("wb.theme"),
    }));
    expect(stored).toEqual({ token: "test-token", project: "proj-workbench", theme: "system" });
  });
});
