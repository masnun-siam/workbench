/** Viewports every shell cell runs at (FR-23): phone, tablet, desktop. */
export const VIEWPORTS = [
  { name: "390", width: 390, height: 844 },
  { name: "768", width: 768, height: 1024 },
  { name: "1440", width: 1440, height: 900 },
] as const;

export type Viewport = (typeof VIEWPORTS)[number];

/** Colour schemes, emulated with `test.use({ colorScheme })`. Smoke runs dark only. */
export const THEMES = ["dark", "light"] as const;

export type Theme = (typeof THEMES)[number];

/** The widest width still below the `lg` breakpoint; not in the shell matrix (#6 uses it for FR-1). */
export const VIEWPORT_1023 = { name: "1023", width: 1023, height: 800 } as const;

/** Tag for tests that belong to the `smoke` project. */
export const SMOKE = "@smoke";

/** Tags for a cell: dark cells are smoke, light cells run only in `full`. */
export function cellTags(theme: Theme): string[] {
  return theme === "dark" ? [SMOKE] : [];
}
