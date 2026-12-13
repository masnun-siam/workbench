import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { openTab } from "./support/checks";
import { SMOKE } from "./support/matrix";
import { mockApi } from "./support/mockApi";
import { allTabFixtures } from "./fixtures/tabs";
import { prDetail } from "./fixtures/projects";
import { runs } from "./fixtures/shell";
import type { RunRecord } from "../src/types";

/** The entry chunk before #5 (G-35): it may not grow past this. */
const MAIN_CHUNK_LIMIT = 915_364;

/** Grammar names `langFromPath` returns (lib/shiki.ts); each is its own lazy chunk. */
const GRAMMARS =
  "typescript|tsx|javascript|jsx|rust|python|go|ruby|php|java|kotlin|swift|c|cpp|csharp|json|yaml|toml|markdown|sql|bash|css|scss|html|vue|svelte|xml|graphql|hcl|blade|dart|lua|elixir|docker|make";
const HEAVY = {
  mermaid: /\/assets\/(mermaid|elk|[a-zA-Z]+Diagram|flowchart|dagre|cytoscape)[^/]*\.js/,
  xterm: /\/assets\/(PtyTerminalImpl|xterm|addon-fit)[^/]*\.js/,
  shiki: new RegExp(`/assets/((${GRAMMARS})-[\\w-]{8}|github-(dark|light)-default[^/]*|wasm[^/]*|engine-oniguruma[^/]*|core-[\\w-]{8}|shiki[^/]*)\\.js|\\.wasm`),
};

function recordAssets(page: Page): string[] {
  const urls: string[] = [];
  page.on("request", (req) => {
    if (req.url().includes("/assets/") || req.url().endsWith(".wasm")) urls.push(new URL(req.url()).pathname);
  });
  return urls;
}

test.describe("lazy chunks", { tag: SMOKE }, () => {
  test("a cold load of Home fetches no Mermaid, ELK, xterm or Shiki chunk, and the entry chunk is within budget", async ({ page }) => {
    const assets = recordAssets(page);
    await mockApi(page, allTabFixtures);
    await openTab(page, "home");
    await page.waitForLoadState("load");
    for (const [name, re] of Object.entries(HEAVY)) {
      expect(assets.filter((u) => re.test(u)), `${name} chunks on cold load`).toEqual([]);
    }
    const dist = join(test.info().project.testDir, "..", "dist", "assets");
    const entries = readdirSync(dist).filter((f) => /^index-[\w-]+\.js$/.test(f));
    expect(entries).toHaveLength(1);
    expect(statSync(join(dist, entries[0])).size).toBeLessThanOrEqual(MAIN_CHUNK_LIMIT);
    expect(assets).toContain(`/assets/${entries[0]}`);
  });

  test("a Mermaid block loads Mermaid on demand and renders", async ({ page }) => {
    const assets = recordAssets(page);
    await mockApi(page, {
      ...allTabFixtures,
      "GET /api/notes/file": {
        path: "/home/dev/vault/Inbox/Webhooks.md",
        content: "# Webhooks\n\n```mermaid\ngraph TD\n  A[Queue] --> B[Retry]\n```\n",
      },
    });
    await openTab(page, "notes");
    await expect(page.locator("main svg[id^='mermaid-']").first()).toBeVisible({ timeout: 15_000 });
    expect(assets.some((u) => HEAVY.mermaid.test(u))).toBe(true);
  });

  test("a PR diff loads Shiki and the file's grammar on demand and highlights", async ({ page }) => {
    const assets = recordAssets(page);
    await mockApi(page, {
      ...allTabFixtures,
      "GET /api/projects/proj-workbench/prs/101": {
        ...prDetail,
        diff_files: [
          {
            old_path: "src/retry.ts",
            new_path: "src/retry.ts",
            status: "modified",
            additions: 1,
            deletions: 0,
            hunks: [
              {
                header: "@@ -1,1 +1,2 @@",
                lines: [
                  { kind: "context", old_line: 1, new_line: 1, content: "export const retries = 3;" },
                  { kind: "add", old_line: null, new_line: 2, content: "export const backoffMs = 500;" },
                ],
              },
            ],
          },
        ],
      },
    });
    await openTab(page, "pr-review");
    // No PR is auto-selected (FR-11): pick it from the list.
    await page.getByRole("button", { name: /fix\(#42\): retry the webhook sweep/ }).first().click();
    await expect(page.getByRole("heading", { name: "fix(#42): retry the webhook sweep" })).toBeVisible();
    await page.getByRole("button", { name: /^Files/ }).click();
    await page.getByRole("button", { name: /^retry\.ts/ }).click();
    await expect(page.getByText("backoffMs").first()).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => assets.some((u) => /\/assets\/typescript-/.test(u)), { timeout: 15_000 }).toBe(true);
    expect(assets.some((u) => /\/assets\/(cpp|emacs-lisp|wolfram)-/.test(u))).toBe(false);
  });

  test("a terminal loads xterm on demand", async ({ page }) => {
    const assets = recordAssets(page);
    const live: RunRecord = {
      ...runs[0],
      id: "run-live",
      status: "interactive",
      mode: "interactive",
      pty_session_id: "pty-1",
      provider_session_id: "sess-1",
      activity: "working",
      finished_at: null,
    };
    await mockApi(page, {
      ...allTabFixtures,
      "GET /api/runs": [live, ...runs],
      "GET /api/runs/run-live": live,
      "GET /api/runs/run-live/events": [],
    });
    await page.goto("/?tab=runs&run=run-live");
    await page.getByRole("radio", { name: "Raw" }).click();
    await expect(page.locator(".xterm").first()).toBeVisible({ timeout: 15_000 });
    expect(assets.some((u) => HEAVY.xterm.test(u))).toBe(true);
  });
});
