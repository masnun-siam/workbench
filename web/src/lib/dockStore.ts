export interface DockTab {
  id: string;
  kind: "run" | "pty";
  targetId: string;
  title: string;
}

const TABS_KEY = "wb.dock.tabs";
const HEIGHT_KEY = "wb.dock.height";
const COLLAPSED_KEY = "wb.dock.collapsed";
const PIN_EVENT = "workbench:dock-pin";

export function loadDockTabs(): DockTab[] {
  try {
    const raw = localStorage.getItem(TABS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as DockTab[]) : [];
  } catch {
    return [];
  }
}

export function saveDockTabs(tabs: DockTab[]): void {
  try {
    localStorage.setItem(TABS_KEY, JSON.stringify(tabs));
  } catch {
    // ignore
  }
}

export function loadDockHeight(): number {
  try {
    const n = Number(localStorage.getItem(HEIGHT_KEY));
    return Number.isFinite(n) && n >= 180 && n <= 680 ? n : 280;
  } catch {
    return 280;
  }
}

export function saveDockHeight(h: number): void {
  try {
    localStorage.setItem(HEIGHT_KEY, String(Math.round(h)));
  } catch {
    // ignore
  }
}

export function loadDockCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveDockCollapsed(v: boolean): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, v ? "1" : "0");
  } catch {
    // ignore
  }
}

export function pinToDock(item: { kind: "run" | "pty"; targetId: string; title: string }): void {
  const tab: DockTab = {
    id: `${item.kind}:${item.targetId}`,
    kind: item.kind,
    targetId: item.targetId,
    title: item.title,
  };
  window.dispatchEvent(new CustomEvent<DockTab>(PIN_EVENT, { detail: tab }));
}

export function onDockPin(handler: (tab: DockTab) => void): () => void {
  const listener = (ev: Event) => {
    handler((ev as CustomEvent<DockTab>).detail);
  };
  window.addEventListener(PIN_EVENT, listener);
  return () => window.removeEventListener(PIN_EVENT, listener);
}
