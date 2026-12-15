import { useSyncExternalStore } from "react";
import { parseBinding } from "./keys";
import { SHORTCUTS, shortcutDef, type ShortcutDef } from "./registry";

/** User rebindings: shortcut id → its keys. Per browser (localStorage), like other UI prefs. */
export type Overrides = Record<string, string[]>;

export const OVERRIDES_KEY = "workbench.shortcuts.v1";

let cache: Overrides | null = null;
let version = 0;
const listeners = new Set<() => void>();

function read(): Overrides {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(OVERRIDES_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : {};
    cache = {};
    if (parsed && typeof parsed === "object") {
      for (const [id, keys] of Object.entries(parsed as Record<string, unknown>)) {
        if (Array.isArray(keys) && keys.every((k) => typeof k === "string") && SHORTCUTS.some((s) => s.id === id)) {
          cache[id] = keys as string[];
        }
      }
    }
  } catch {
    cache = {};
  }
  return cache;
}

function write(next: Overrides) {
  cache = next;
  version++;
  try {
    if (Object.keys(next).length === 0) localStorage.removeItem(OVERRIDES_KEY);
    else localStorage.setItem(OVERRIDES_KEY, JSON.stringify(next));
  } catch {
    // Storage blocked: the rebinding still lasts for this page load.
  }
  listeners.forEach((l) => l());
}

export function getOverrides(): Overrides {
  return read();
}

/** The keys live for a shortcut: the user's rebinding, else its defaults. */
export function keysFor(id: string): string[] {
  const d = shortcutDef(id);
  if (d.fixed) return d.defaultKeys;
  return read()[id] ?? d.defaultKeys;
}

export function setBinding(id: string, keys: string[]) {
  const d = shortcutDef(id);
  if (d.fixed) return;
  const next = { ...read() };
  const same = keys.length === d.defaultKeys.length && keys.every((k, i) => k === d.defaultKeys[i]);
  if (same) delete next[id];
  else next[id] = keys;
  write(next);
}

export function resetBinding(id: string) {
  const next = { ...read() };
  delete next[id];
  write(next);
}

export function resetAllBindings() {
  write({});
}

/** Test hook: forget the cached copy so the next read hits storage. */
export function _resetOverridesCache() {
  cache = null;
  version++;
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Re-renders when any binding changes; returns a version number to key memos on. */
export function useShortcutsVersion(): number {
  return useSyncExternalStore(subscribe, () => version);
}

/** The live keys for a shortcut, kept current in components (tooltips, help, palette). */
export function useKeysFor(id: string): string[] {
  useShortcutsVersion();
  return keysFor(id);
}

/** Scopes that can be live at the same time, so a shared key is a real clash. */
function canOverlap(a: ShortcutDef, b: ShortcutDef): boolean {
  if (a.scope === "page" && b.scope === "page") return a.group === b.group;
  // Page and drawer keys deliberately shadow list keys; that is not a clash.
  const shadow = new Set(["page", "drawer", "panel"]);
  if ((shadow.has(a.scope) && b.scope === "list") || (shadow.has(b.scope) && a.scope === "list")) return false;
  if (a.scope === "panel" || b.scope === "panel") return a.scope === b.scope;
  return true;
}

function normalize(binding: string): string {
  return parseBinding(binding)
    .map((c) => `${c.mod ? "m" : ""}${c.ctrl ? "c" : ""}${c.alt ? "a" : ""}${c.shift ? "s" : ""}:${c.key}`)
    .join(" ");
}

/**
 * Other shortcuts that `binding` would clash with if given to `id`: the same keys, or
 * one being the first step of the other's chord ("g" vs "g r"), in overlapping scopes.
 */
export function findConflicts(id: string, binding: string): ShortcutDef[] {
  const me = shortcutDef(id);
  const n = normalize(binding);
  const clash = (a: string, b: string) => {
    if (a === b) return true;
    const [a0, ...aRest] = a.split(" ");
    const [b0, ...bRest] = b.split(" ");
    // A single key that is also the first step of a chord makes the chord unreachable.
    return aRest.length === 0 !== (bRest.length === 0) && a0 === b0;
  };
  return SHORTCUTS.filter(
    (other) => other.id !== id && canOverlap(me, other) && keysFor(other.id).some((k) => clash(n, normalize(k))),
  );
}
