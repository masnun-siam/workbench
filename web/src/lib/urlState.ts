import { createContext, createElement, useCallback, useContext, useSyncExternalStore, type ReactNode } from "react";

/**
 * The one URL-state layer (FR-11, FR-12). The query string is the source of truth
 * for the open tab, the global project and each page's view state.
 *
 * - `tab` and `project` are global keys. Every other key belongs to one tab
 *   (`TAB_KEYS`) and is read through that tab's `<TabScope>`.
 * - A user action pushes a history entry; an automatic selection passes
 *   `{ push: false }` and replaces the current one (D21).
 * - Pages stay mounted once visited. A hidden page reads and writes a per-tab
 *   in-memory copy of its keys and never touches history; `navigate(tab)` rebuilds
 *   the query from `tab`, `project` and that tab's remembered keys (D41).
 * - Unknown query params are kept; on a tab change only the old tab's keys go.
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

export function isTabId(v: unknown): v is TabId {
  return typeof v === "string" && (TAB_IDS as readonly string[]).includes(v);
}

export const GLOBAL_KEYS = ["tab", "project"] as const;

/** Each page's own query keys (epic #1 FR-11; pages adopt them in #7-#10). */
export const TAB_KEYS: Record<TabId, readonly string[]> = {
  home: [],
  ask: ["sub", "chat"],
  flows: ["flow"],
  projects: ["view", "issue", "repo", "gitview"],
  runs: ["view", "run"],
  skills: [],
  slack: [],
  mail: ["template"],
  "pr-review": ["pr", "repo", "view", "file", "filter"],
  "quick-notes": ["note"],
  notes: ["source", "path", "q", "folder"],
  tasks: ["task"],
  vibexp: [],
  make: [],
  settings: ["section"],
};

const PAGE_KEYS = new Set(Object.values(TAB_KEYS).flat());

export type UrlParams = Record<string, string>;

export interface SetOptions {
  /** true (default): a user action, pushes a history entry. false: replaces it. */
  push?: boolean;
}

/** Marker this layer keeps in `history.state` to know which entries it pushed. */
interface WbState {
  /** The key whose value this entry set from empty, when the layer pushed it. */
  opened?: string;
}

const EVENT = "wb:urlchange";

/* ---------- reading ---------- */

function search(): string {
  return typeof window === "undefined" ? "" : window.location.search;
}

export function tabOf(query: string): TabId {
  const t = new URLSearchParams(query).get("tab");
  return isTabId(t) ? t : "home";
}

/** Each tab's keys as last seen while it was active. */
const remembered = new Map<TabId, UrlParams>();
let lastSearch = search();

function pageParams(query: string, tab: TabId): UrlParams {
  const sp = new URLSearchParams(query);
  const out: UrlParams = {};
  for (const k of TAB_KEYS[tab]) {
    const v = sp.get(k);
    if (v !== null) out[k] = v;
  }
  return out;
}

function rememberActive(query: string) {
  const tab = tabOf(query);
  remembered.set(tab, pageParams(query, tab));
}

/** Called after every URL change: what was active before is remembered. */
function sync() {
  const now = search();
  if (tabOf(now) !== tabOf(lastSearch)) rememberActive(lastSearch);
  lastSearch = now;
}

const listeners = new Set<() => void>();

function notify() {
  sync();
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  if (listeners.size === 0 && typeof window !== "undefined") {
    window.addEventListener("popstate", notify);
    window.addEventListener(EVENT, notify);
  }
  listeners.add(l);
  return () => {
    listeners.delete(l);
    if (listeners.size === 0 && typeof window !== "undefined") {
      window.removeEventListener("popstate", notify);
      window.removeEventListener(EVENT, notify);
    }
  };
}

/* ---------- writing (the one writer) ---------- */

function write(sp: URLSearchParams, push: boolean, state: WbState = {}) {
  const qs = sp.toString();
  const url = `/${qs ? `?${qs}` : ""}`;
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (url === current) return;
  const full = { ...(window.history.state ?? {}), wb: state };
  if (push) window.history.pushState(full, "", url);
  else window.history.replaceState(full, "", url);
  window.dispatchEvent(new Event(EVENT));
}

/** Sets or removes global keys or keys of the active tab. */
export function setParams(updates: Record<string, string | null>, opts: SetOptions = {}) {
  const sp = new URLSearchParams(search());
  let opened: string | undefined;
  for (const [k, v] of Object.entries(updates)) {
    if (v === null || v === "") sp.delete(k);
    else {
      if (!sp.get(k)) opened = k;
      sp.set(k, v);
    }
  }
  if (!sp.get("tab")) sp.set("tab", tabOf(search()));
  const push = opts.push ?? true;
  write(sp, push, push && opened ? { opened } : {});
}

/** Forgets keys in every hidden tab's remembered copy (ids of a project that is gone). */
export function forgetRemembered(keys: string[]) {
  for (const [tab, params] of remembered) {
    const next = { ...params };
    keys.forEach((k) => delete next[k]);
    remembered.set(tab, next);
  }
}

/** Removes keys with replace (PWA `capture=1`, `share=1`). */
export function stripParams(keys: string[]) {
  const sp = new URLSearchParams(search());
  keys.forEach((k) => sp.delete(k));
  write(sp, false);
}

/**
 * Opens a tab. Without `params` the tab's remembered keys come back; with them
 * (a deep link) exactly those keys are set. `params.project` sets the project.
 */
export function navigate(tab: TabId, params?: UrlParams, opts: SetOptions = {}) {
  const current = search();
  const from = tabOf(current);
  if (from !== tab) rememberActive(current);
  const sp = new URLSearchParams(current);
  // Drop page keys (the old tab's, and stale ones of any tab); keep unknown params.
  for (const k of [...sp.keys()]) if (PAGE_KEYS.has(k)) sp.delete(k);
  sp.set("tab", tab);
  const { project, ...rest } = params ?? {};
  if (project) sp.set("project", project);
  const own = params ? rest : from === tab ? pageParams(current, tab) : (remembered.get(tab) ?? {});
  for (const [k, v] of Object.entries(own)) if (v) sp.set(k, v);
  // Keep `tab` first, then `project`, for readable URLs.
  const ordered = new URLSearchParams();
  ordered.set("tab", tab);
  const proj = sp.get("project");
  if (proj) ordered.set("project", proj);
  for (const [k, v] of sp) if (k !== "tab" && k !== "project") ordered.append(k, v);
  write(ordered, opts.push ?? true);
}

/**
 * Leaves a detail view (phone Back, "Back to list"). When this layer pushed the
 * entry that set `key`, it steps back, so Back never doubles an entry; otherwise
 * it removes the key with replace.
 */
export function closeView(key: string) {
  const state = window.history.state as { wb?: WbState } | null;
  if (state?.wb?.opened === key && new URLSearchParams(search()).get(key)) {
    window.history.back();
    return;
  }
  setParams({ [key]: null }, { push: false });
}

/** A link's href. Kept bare (no remembered keys): a new tab opens what it says. */
export function hrefFor(tab: TabId, params?: UrlParams): string {
  const sp = new URLSearchParams({ tab });
  for (const [k, v] of Object.entries(params ?? {})) if (v) sp.set(k, v);
  return `/?${sp.toString()}`;
}

/* ---------- link handler shared by AppLink and in-app deep links ---------- */

type HrefHandler = (href: string, opts: SetOptions) => boolean;
let hrefHandler: HrefHandler | null = null;

/** The App registers its deep-link handler; `AppLink` and chat links share it. */
export function setHrefHandler(h: HrefHandler | null) {
  hrefHandler = h;
}

export function openHref(href: string, opts: SetOptions = {}): boolean {
  return hrefHandler ? hrefHandler(href, opts) : false;
}

/* ---------- hooks ---------- */

const TabScopeContext = createContext<TabId | null>(null);

/** Scopes `useUrlParam` to one tab's keys; a hidden tab reads its in-memory copy. */
export function TabScope({ tab, children }: { tab: TabId; children?: ReactNode }) {
  return createElement(TabScopeContext.Provider, { value: tab }, children);
}

export function useTabScope(): TabId | null {
  return useContext(TabScopeContext);
}

function readParam(scope: TabId | null, key: string): string | null {
  const query = search();
  const global = (GLOBAL_KEYS as readonly string[]).includes(key);
  if (key === "tab") return tabOf(query);
  if (global || scope === null || tabOf(query) === scope) return new URLSearchParams(query).get(key);
  return remembered.get(scope)?.[key] ?? null;
}

function writeParam(scope: TabId | null, key: string, value: string | null, opts: SetOptions = {}) {
  if (key === "tab") {
    navigate(isTabId(value) ? value : "home", undefined, opts);
    return;
  }
  const global = (GLOBAL_KEYS as readonly string[]).includes(key);
  if (!global && scope !== null && tabOf(search()) !== scope) {
    // A hidden page: remember only, never touch history.
    const next = { ...(remembered.get(scope) ?? {}) };
    if (value) next[key] = value;
    else delete next[key];
    remembered.set(scope, next);
    listeners.forEach((l) => l());
    return;
  }
  setParams({ [key]: value }, opts);
}

/** A key of tab `tab`, read and written as that tab's `TabScope` would. */
export function useTabParam(
  tab: TabId | null,
  key: string,
): [string | null, (v: string | null, opts?: SetOptions) => void] {
  const value = useSyncExternalStore(subscribe, () => readParam(tab, key), () => null);
  const set = useCallback((v: string | null, opts?: SetOptions) => writeParam(tab, key, v, opts), [tab, key]);
  return [value, set];
}

/** `[value, set]` for one query key, scoped by the nearest `TabScope`. Default `push` is true. */
export function useUrlParam(key: string): [string | null, (v: string | null, opts?: SetOptions) => void] {
  return useTabParam(useTabScope(), key);
}

/** The active tab (unknown or missing `tab` is Home). */
export function useTab(): TabId {
  return useSyncExternalStore(subscribe, () => tabOf(search()), () => "home" as TabId);
}

/** Test helper: forget remembered keys between tests. */
export function resetUrlStateForTests() {
  remembered.clear();
  lastSearch = search();
}
