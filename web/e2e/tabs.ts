/**
 * The app's 15 tabs, in App.tsx `TAB_IDS` order. Hand-kept because App.tsx does
 * not export them and importing it into Playwright's Node process would pull in
 * React and CSS. `src/test/tabs.test.ts` fails when this list and the tab ids in
 * `src/lib/deepLink.ts` `TAB_ALIASES` drift apart.
 */
export const TAB_IDS = [
  "home",
  "ask",
  "flows",
  "projects",
  "runs",
  "skills",
  "slack",
  "mail",
  "pr-review",
  "quick-notes",
  "notes",
  "tasks",
  "vibexp",
  "make",
  "settings",
] as const;

export type TabId = (typeof TAB_IDS)[number];
