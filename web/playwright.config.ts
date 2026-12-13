import { defineConfig } from "@playwright/test";

// Port 4174, not 4173: 4173 is the Workbench daemon the owner's live sessions run in.
const PORT = 4174;
const BASE_URL = `http://127.0.0.1:${PORT}`;

// End-to-end tests run against `vite preview`, which serves the production build
// in web/dist. `make test` builds first; after editing the app, run `npm run build`
// before `npx playwright test`, or the tests see the old bundle.
export default defineConfig({
  testDir: "./e2e",
  // Every test mocks its own API, so cells can run in any order and in parallel.
  fullyParallel: true,
  // Fail fast on a stray test.only left in a spec.
  forbidOnly: true,
  reporter: "list",
  webServer: {
    command: `npx vite preview --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: BASE_URL,
    reuseExistingServer: true,
  },
  use: {
    baseURL: BASE_URL,
    // The preview origin is a secure context, so the app would register sw.js
    // and cache its shell between tests.
    serviceWorkers: "block",
    // No transitions mid-measurement: checks see the settled layout.
    reducedMotion: "reduce",
  },
  projects: [
    // `make test`: the cells tagged @smoke (dark theme, every tab, three viewports)
    // plus the helper self-tests.
    { name: "smoke", grep: /@smoke/ },
    // `make test-full`: everything, both themes.
    { name: "full" },
  ],
});
