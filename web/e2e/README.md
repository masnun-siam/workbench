# Web end-to-end tests

Playwright + `@axe-core/playwright`, run against `vite preview` of the production build (`web/dist`) on `127.0.0.1:4174`. Never against the daemon on 4173: every `/api/**` request is answered from fixtures.

| Command (in `web/`) | Runs |
| :--- | :--- |
| `make test` (repo root) | `cargo test`, `npm run build`, Vitest, `typecheck:e2e`, Playwright `smoke` |
| `make test-full` (repo root) | the same with Playwright `full` |
| `npm run test:e2e` | Playwright `smoke`: tests tagged `@smoke` (dark cells, helper self-tests) |
| `npm run test:e2e:full` | Playwright `full`: every test, dark and light |
| `npm run typecheck:e2e` | `tsc` over `e2e/` and `playwright.config.ts` |
| `npx vitest run` | unit and component tests in `src/**/*.test.ts(x)` |

Playwright tests the last build: run `npm run build` after changing the app. Browsers come from `npx playwright install chromium` (`make setup` runs it).

## Layout

| Path | What |
| :--- | :--- |
| `tabs.ts` | the 14 tab ids; `src/test/tabs.test.ts` fails if they drift from `src/lib/deepLink.ts` |
| `support/matrix.ts` | `VIEWPORTS` (390×844, 768×1024, 1440×900), `THEMES`, `VIEWPORT_1023`, `SMOKE`, `cellTags(theme)` |
| `support/mockApi.ts` | `mockApi(page, overrides?, options?)`, `respond()` |
| `support/checks.ts` | `openTab`, `expectNoOverflow`, `expectTouchTargets`, `expectNoAxeViolations` |
| `support/checks.spec.ts` | self-tests: each helper rejects a bad page and passes a clean one |
| `fixtures/shell.ts` | what every tab loads (health, settings, projects, runs, attention stream…) |
| `fixtures/<area>.ts` | one file per area; `fixtures/tabs.ts` merges them for `shell.spec.ts` |
| `shell.spec.ts` | every tab × viewport × theme × check (overflow, touch, axe) |
| `theme.spec.ts` | theme before first paint, stored choice, private mode, focus ring, and axe `color-contrast` over every tab at 390 and 1440 in both themes (cells `"<tab> <viewport> <theme> contrast"`) |
| `lazy-chunks.spec.ts` | no Mermaid, ELK, xterm or Shiki chunk on a cold load of Home, entry chunk ≤ 915,364 bytes, and each loads on demand |
| `known-failures.ts` | cells that fail today, by audit finding and owning issue |

## Writing a spec

```ts
import { expect, test } from "@playwright/test";
import { openTab, expectNoAxeViolations } from "./support/checks";
import { mockApi, respond } from "./support/mockApi";

test("runs a make target", { tag: "@smoke" }, async ({ page }) => {
  const calls = await mockApi(page, {
    "POST /api/make/run": { id: "job-1" },
    "GET /api/runs/*": (req) => ({ id: req.path.split("/").pop() }),
    "GET /api/search": respond({ json: [], headers: { "X-Result-Truncated": "true" } }),
    "GET /api/runs/r1/stream": { sse: [{ type: "status", status: "running" }] },
  });
  await openTab(page, "make");
  // …
  expect(calls.of("POST /api/make/run")[0].body).toEqual({ target: "test" });
  expect(calls.unmatched).toEqual([]);
});
```

- Call `mockApi` before `page.goto`. Keys are `"METHOD /api/path"` (no query string); a `*` segment matches one path segment, and an exact key wins over a wildcard.
- A fixture is plain JSON, a function of the request, or a response descriptor `{ status?, headers?, json? | body?, sse? }`. Use `respond({...})` when a JSON payload could be mistaken for a descriptor.
- Unmocked requests get `404 {"error":"unmocked"}` and land in `calls.unmatched`; requests to other origins are aborted and listed there too. A `.../stream` path with no fixture gets an empty event stream. `/ws/**` sockets are accepted and stay silent.
- It seeds `workbench_bearer_token`, `wb.selectedProject` (the fixture project) and `wb.theme` (`"system"`, so `colorScheme` decides) only when they are absent.
- Never wait for `networkidle` (the `runs` and `health` queries poll) and never sleep: wait on what the user sees.
- Type fixtures with `src/types.ts`, so an API type change breaks `typecheck:e2e`.
- Tag the dark (or theme-independent) cells `@smoke`; light cells run only in `full`.

## Known failures

`known-failures.ts` lists every `shell.spec.ts` (and `theme.spec.ts` contrast) cell that fails today (key `"<tab> <viewport> <theme> <check>"`), with its audit finding IDs (`docs/ux-audit-2026-12-13.md`) and the issue that fixes it (epic #1, D17). Such a cell must still fail: once it passes, the run fails until its line is deleted. An unmocked request fails a listed cell all the same.

When your change makes listed cells pass, delete their lines in the same pull request. `reason` names the other issues a cell also waits on; if the owner merges first and the cell still fails, leave the line for the next one. Add lines only where your issue says to (epic #1 D17); #11 checks the table is empty.
