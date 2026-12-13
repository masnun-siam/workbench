import { useSyncExternalStore } from "react";

/**
 * Theme choice (FR-5): Dark, Light or System, stored per device in `wb.theme`.
 * The inline `#theme-boot` script in index.html applies the same rule before the
 * first paint; this module keeps it applied while the app runs. Keep the two in
 * step (theme.test.ts runs the script text against this module).
 */
export type ThemeChoice = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

const KEY = "wb.theme";
const DARK_QUERY = "(prefers-color-scheme: dark)";
/** `theme-color` per resolved theme: the surface token's value. */
export const THEME_COLORS: Record<ResolvedTheme, string> = { dark: "#09090b", light: "#fcfcfc" };

function parseChoice(raw: string | null): ThemeChoice {
  return raw === "light" || raw === "dark" || raw === "system" ? raw : "system";
}

function readStored(): ThemeChoice {
  try {
    return parseChoice(localStorage.getItem(KEY));
  } catch {
    return "system";
  }
}

function osPrefersDark(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(DARK_QUERY).matches;
}

export function resolveTheme(choice: ThemeChoice, prefersDark: boolean): ResolvedTheme {
  return choice === "system" ? (prefersDark ? "dark" : "light") : choice;
}

// The choice lives in memory too, so a session without storage (private mode) still switches.
let choice: ThemeChoice = readStored();
let resolved: ResolvedTheme = resolveTheme(choice, osPrefersDark());
const listeners = new Set<() => void>();

function apply() {
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLORS[resolved]);
  document.querySelector('meta[name="color-scheme"]')?.setAttribute("content", resolved);
}

function update(next: ThemeChoice) {
  choice = next;
  resolved = resolveTheme(choice, osPrefersDark());
  apply();
  listeners.forEach((l) => l());
}

// Follow the OS while the choice is System, and other tabs' changes.
if (typeof window !== "undefined") {
  window.matchMedia?.(DARK_QUERY).addEventListener?.("change", () => update(choice));
  window.addEventListener("storage", (e) => {
    if (e.key === KEY || e.key === null) update(readStored());
  });
}

export function getThemeChoice(): ThemeChoice {
  return choice;
}

export function getResolvedTheme(): ResolvedTheme {
  return resolved;
}

export function setThemeChoice(next: ThemeChoice): void {
  try {
    localStorage.setItem(KEY, next);
  } catch {
    /* storage unavailable: the choice lasts for this session */
  }
  update(next);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useResolvedTheme(): ResolvedTheme {
  return useSyncExternalStore(subscribe, getResolvedTheme);
}

export function useThemeChoice(): [ThemeChoice, (c: ThemeChoice) => void] {
  return [useSyncExternalStore(subscribe, getThemeChoice), setThemeChoice];
}

/** Test hook: re-read storage and the OS preference, as on a fresh page load. */
export function reloadThemeForTests(): void {
  update(readStored());
}
