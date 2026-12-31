import { expect, test, type Page } from "@playwright/test";
import { SMOKE } from "./support/matrix";
import { mockApi } from "./support/mockApi";
import { allTabFixtures } from "./fixtures/tabs";
import { runs } from "./fixtures/shell";

// The run transcript follows the newest output while the reader is at the bottom.

type Emit = { type: string; payload: unknown };
type StreamWindow = Window & { __emit: (events: Emit[]) => void };

const messages = (n: number, tag: string): Emit[] =>
  Array.from({ length: n }, (_, i) => ({
    type: "assistant",
    payload: { text: `${tag} ${i}\n\n${"A line of agent output. ".repeat(30)}` },
  }));
const tool = (i: number): Emit => ({
  type: "tool_use",
  payload: { tools: [{ id: `t${i}`, name: "Bash", input: { command: `echo ${i}` } }] },
});

/** Opens a live run whose stream the test drives; `getRunDelay` holds back `GET /api/runs/:id`. */
async function openLiveRun(page: Page, initial: Emit[], getRunDelay = 0) {
  // Smooth scrolling is only real with motion on.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript((first) => {
    const w = window as unknown as StreamWindow;
    const live = new Set<EventSource>();
    let seq = 0;
    const send = (es: EventSource, events: Emit[]) => {
      for (const e of events) {
        seq += 1;
        const event = { id: seq, run_id: "r", seq, event_type: e.type, payload_json: JSON.stringify(e.payload), created_at: "2026-12-15T08:00:00Z" };
        es.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ kind: "event", event }) }));
      }
    };
    const Real = window.EventSource;
    window.EventSource = function (url: string, init?: EventSourceInit) {
      if (!/\/api\/runs\/[^/]+\/stream/.test(url)) return new Real(url, init);
      const es = { close: () => live.delete(es) } as unknown as EventSource;
      live.add(es);
      setTimeout(() => live.has(es) && send(es, first), 0);
      return es;
    } as unknown as typeof EventSource;
    w.__emit = (events) => live.forEach((es) => send(es, events));
  }, initial);
  await mockApi(page, {
    ...allTabFixtures,
    "GET /api/runs/*": async (req: { path: string }) => {
      await new Promise((r) => setTimeout(r, getRunDelay));
      const run = runs.find((r) => r.id === req.path.split("/").pop()) ?? runs[0];
      return { ...run, status: "interactive", activity: "working", pty_session_id: "pty-1", pending_question_json: null };
    },
  });
  await page.goto("/?tab=runs&run=run-done");
}

const emit = (page: Page, events: Emit[]) =>
  page.evaluate((e) => (window as unknown as StreamWindow).__emit(e), events);

const timeline = (page: Page) => page.getByTestId("run-timeline");
const gap = (page: Page) =>
  timeline(page).evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));

async function expectAtBottom(page: Page) {
  await expect(timeline(page)).toBeVisible();
  // Let batches (120ms) and any scroll animation finish, then judge the settled position.
  await page.waitForTimeout(1200);
  expect(await timeline(page).evaluate((el) => el.scrollHeight > el.clientHeight * 2)).toBe(true);
  expect(await gap(page)).toBeLessThanOrEqual(2);
}

test.describe("run transcript follows the latest output", { tag: SMOKE }, () => {
  test("opens at the bottom", async ({ page }) => {
    await openLiveRun(page, messages(40, "history"));
    await expectAtBottom(page);
  });

  test("opens at the bottom when the events arrive before the run", async ({ page }) => {
    await openLiveRun(page, messages(40, "history"), 600);
    await expectAtBottom(page);
  });

  test("keeps up with a stream of messages", async ({ page }) => {
    await openLiveRun(page, messages(40, "history"));
    await expectAtBottom(page);
    for (let i = 0; i < 8; i++) {
      await emit(page, messages(4, `live ${i}`));
      await page.waitForTimeout(150);
    }
    await expectAtBottom(page);
  });

  test("keeps up when tool calls join the last group", async ({ page }) => {
    await openLiveRun(page, [...messages(40, "history"), tool(0)]);
    await expectAtBottom(page);
    await emit(page, Array.from({ length: 12 }, (_, i) => tool(i + 1)));
    await expectAtBottom(page);
  });

  test("keeps up when a batch lands right after another", async ({ page }) => {
    await openLiveRun(page, messages(40, "history"));
    await expectAtBottom(page);
    await emit(page, messages(4, "first"));
    await page.waitForTimeout(220);
    await emit(page, messages(4, "second"));
    await expectAtBottom(page);
    await expect(page.getByRole("button", { name: "Jump to latest" })).toHaveCount(0);
  });

  test("does not jump past a tool call the reader opens", async ({ page }) => {
    const result: Emit = {
      type: "tool_result",
      payload: { results: [{ tool_use_id: "t0", content: "output line\n".repeat(200) }] },
    };
    await openLiveRun(page, [...messages(40, "history"), tool(0), result]);
    await expectAtBottom(page);
    const row = timeline(page).locator("summary", { hasText: "echo 0" });
    const before = await row.boundingBox();
    await row.click();
    await page.waitForTimeout(500);
    expect(await gap(page)).toBeGreaterThan(80);
    expect((await row.boundingBox())!.y).toBeCloseTo(before!.y, 0);
  });

  test("leaves a reader who scrolled up in place", async ({ page }) => {
    await openLiveRun(page, messages(40, "history"));
    await expectAtBottom(page);
    await timeline(page).hover();
    await page.mouse.wheel(0, -1500);
    await page.waitForTimeout(500);
    const before = await timeline(page).evaluate((el) => el.scrollTop);
    await emit(page, messages(4, "live"));
    await page.waitForTimeout(800);
    expect(await timeline(page).evaluate((el) => el.scrollTop)).toBe(before);
    await page.getByRole("button", { name: "Jump to latest" }).click();
    await expectAtBottom(page);
    await emit(page, messages(4, "after"));
    await expectAtBottom(page);
  });
});
