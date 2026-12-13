import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config";

// Node 22.4+ has its own `localStorage` global (Web Storage), which shadows
// jsdom's and is undefined without --localstorage-file. Switch it off where
// the flag exists so tests get jsdom's storage; Node 20 has neither.
const nodeWebStorageOff = process.allowedNodeEnvironmentFlags.has("--experimental-webstorage")
  ? ["--no-experimental-webstorage"]
  : [];

// Unit and component tests. Merges vite.config.ts so the React and Tailwind
// transforms match the app build.
export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      // Components touch window, document and localStorage.
      environment: "jsdom",
      // jest-dom matchers, cleanup and localStorage reset between tests.
      setupFiles: ["./src/test/setup.ts"],
      // Only tests next to the code; Playwright specs live in e2e/ and run under Playwright.
      include: ["src/**/*.test.{ts,tsx}"],
      // Tests assert behaviour, not styles; skipping CSS keeps them fast.
      css: false,
      execArgv: nodeWebStorageOff,
    },
  }),
);
