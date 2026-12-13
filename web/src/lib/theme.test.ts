import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type ThemeModule = typeof import("./theme");

const html = readFileSync(resolve(__dirname, "../../index.html"), "utf8");
const bootScript = /<script id="theme-boot">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";

/** A matchMedia whose dark preference the test controls and can flip. */
function mockOs(prefersDark: boolean) {
  const listeners = new Set<() => void>();
  const state = { dark: prefersDark };
  window.matchMedia = vi.fn((query: string) => ({
    get matches() {
      return query.includes("dark") ? state.dark : false;
    },
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: (_: string, l: () => void) => listeners.add(l),
    removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    dispatchEvent: vi.fn(() => false),
  })) as unknown as typeof window.matchMedia;
  return {
    flip(dark: boolean) {
      state.dark = dark;
      listeners.forEach((l) => l());
    },
  };
}

type Stored = string | null | "throws";

function setStorage(stored: Stored) {
  vi.restoreAllMocks();
  if (stored === "throws") {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
  } else if (stored !== null) {
    localStorage.setItem("wb.theme", stored);
  }
}

async function loadTheme(): Promise<ThemeModule> {
  vi.resetModules();
  return import("./theme");
}

function resetDom() {
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.style.colorScheme = "";
  document.head.innerHTML =
    '<meta name="theme-color" content="#09090b" /><meta name="color-scheme" content="dark light" />';
}

const meta = (name: string) => document.querySelector(`meta[name="${name}"]`)?.getAttribute("content");

beforeEach(() => {
  localStorage.clear();
  resetDom();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("theme choice", () => {
  it.each<[Stored]>([[null], ["garbage"], ['"light"'], ["throws"]])(
    "is system when the stored value is %s",
    async (stored) => {
      mockOs(true);
      setStorage(stored);
      const theme = await loadTheme();
      expect(theme.getThemeChoice()).toBe("system");
      expect(theme.getResolvedTheme()).toBe("dark");
    },
  );

  it("persists the choice and applies data-theme, color-scheme and theme-color at once", async () => {
    mockOs(true);
    const theme = await loadTheme();
    theme.setThemeChoice("light");
    expect(localStorage.getItem("wb.theme")).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.style.colorScheme).toBe("light");
    expect(meta("theme-color")).toBe("#fcfcfc");
    expect(meta("color-scheme")).toBe("light");
    theme.setThemeChoice("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(meta("theme-color")).toBe("#09090b");
    theme.setThemeChoice("system");
    expect(localStorage.getItem("wb.theme")).toBe("system");
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("re-renders subscribers of useResolvedTheme and useThemeChoice", async () => {
    mockOs(false);
    const theme = await loadTheme();
    const resolved = renderHook(() => theme.useResolvedTheme());
    const chosen = renderHook(() => theme.useThemeChoice());
    expect(resolved.result.current).toBe("light");
    expect(chosen.result.current[0]).toBe("system");
    act(() => chosen.result.current[1]("dark"));
    expect(resolved.result.current).toBe("dark");
    expect(chosen.result.current[0]).toBe("dark");
  });

  it("follows an OS change live while the choice is system, and ignores it otherwise", async () => {
    const os = mockOs(false);
    const theme = await loadTheme();
    const resolved = renderHook(() => theme.useResolvedTheme());
    expect(resolved.result.current).toBe("light");
    act(() => os.flip(true));
    expect(resolved.result.current).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    act(() => theme.setThemeChoice("light"));
    act(() => os.flip(false));
    act(() => os.flip(true));
    expect(resolved.result.current).toBe("light");
  });

  it("private mode: renders per system without throwing, and a choice still applies for the session", async () => {
    mockOs(false);
    setStorage("throws");
    const theme = await loadTheme();
    expect(theme.getResolvedTheme()).toBe("light");
    expect(() => theme.setThemeChoice("dark")).not.toThrow();
    expect(theme.getThemeChoice()).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("picks up a change made in another tab", async () => {
    mockOs(true);
    const theme = await loadTheme();
    localStorage.setItem("wb.theme", "light");
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: "wb.theme" }));
    });
    expect(theme.getThemeChoice()).toBe("light");
  });
});

describe("boot script in index.html", () => {
  it("is present, small and has the expected id", () => {
    expect(bootScript.length).toBeGreaterThan(0);
    expect(bootScript.replace(/\s+/g, " ").length).toBeLessThan(600);
  });

  const stored: Stored[] = [null, "dark", "light", "system", "garbage", "throws"];
  const cases = stored.flatMap((s) => [true, false].map((dark) => [s, dark] as const));

  it.each(cases)("agrees with theme.ts for stored %s and OS dark=%s", async (s, dark) => {
    mockOs(dark);
    setStorage(s);
    new Function(bootScript)();
    const boot = {
      theme: document.documentElement.dataset.theme,
      scheme: document.documentElement.style.colorScheme,
      color: meta("theme-color"),
      metaScheme: meta("color-scheme"),
    };
    resetDom();
    const theme = await loadTheme();
    expect(boot).toEqual({
      theme: theme.getResolvedTheme(),
      scheme: theme.getResolvedTheme(),
      color: theme.THEME_COLORS[theme.getResolvedTheme()],
      metaScheme: theme.getResolvedTheme(),
    });
  });
});
