import { useEffect, useRef, useSyncExternalStore } from "react";
import { isAnyLayerOpen, isAnyModalOpen } from "../../components/ui/Dialog";
import { formatBinding, hasMod, isEditableTarget, matchEvent, parseBinding } from "./keys";
import { keysFor } from "./overrides";
import { SCOPES, shortcutDef } from "./registry";

/** Return `false` to say "not handled": the key then goes to the next binding or the page. */
export type ShortcutHandler = (e: KeyboardEvent, binding: string) => boolean | void;

interface Registration {
  id: string;
  handler: { current: ShortcutHandler };
  enabled: { current: boolean };
  when: { current: ((e: KeyboardEvent) => boolean) | undefined };
}

const registrations = new Set<Registration>();
let installed = false;

/** How long the first step of a chord ("g") waits for the second. */
export const CHORD_TIMEOUT_MS = 1000;

interface Pending {
  snapshot: KeyboardEvent;
  label: string;
  timer: ReturnType<typeof setTimeout>;
}
let pending: Pending | null = null;
const pendingListeners = new Set<() => void>();
let pendingLabel: string | null = null;

function setPending(p: Pending | null) {
  if (pending) clearTimeout(pending.timer);
  pending = p;
  pendingLabel = p?.label ?? null;
  pendingListeners.forEach((l) => l());
}

function snapshotOf(e: KeyboardEvent): KeyboardEvent {
  // A plain object is enough for matchEvent and outlives event pooling.
  return {
    key: e.key,
    code: e.code,
    metaKey: e.metaKey,
    ctrlKey: e.ctrlKey,
    altKey: e.altKey,
    shiftKey: e.shiftKey,
  } as KeyboardEvent;
}

const scopeRank = (id: string) => SCOPES.indexOf(shortcutDef(id).scope);

function live(e: KeyboardEvent): Registration[] {
  return [...registrations]
    .filter((r) => r.enabled.current && (r.when.current ? r.when.current(e) : true))
    .sort((a, b) => scopeRank(a.id) - scopeRank(b.id));
}

/** Whether this binding may fire given where focus is and what is open. */
function gated(id: string, binding: string, e: KeyboardEvent): boolean {
  const d = shortcutDef(id);
  const mod = hasMod(binding);
  if (isEditableTarget(e.target) && !(d.allowInInput ?? mod)) return false;
  if (isAnyModalOpen() && !(d.allowInDialog ?? mod)) return false;
  // Escape belongs to the innermost dialog, popover or menu first.
  if (parseBinding(binding)[0]?.key === "escape" && isAnyLayerOpen()) return false;
  return true;
}

function fire(r: Registration, e: KeyboardEvent, binding: string): boolean {
  const result = r.handler.current(e, binding);
  if (result === false) return false;
  e.preventDefault();
  e.stopPropagation();
  return true;
}

/** Runs a shortcut by id, for callers without a key press (the Mac app's menu). */
export function runShortcut(id: string): boolean {
  if (paused) return false;
  setPending(null);
  const e = new KeyboardEvent("keydown", { cancelable: true });
  return live(e).some((r) => r.id === id && fire(r, e, keysFor(id)[0] ?? ""));
}

let paused = false;
/** Stops every shortcut, e.g. while Settings records a new key. */
export function setShortcutsPaused(v: boolean) {
  paused = v;
  if (v) setPending(null);
}

export function onKeyDown(e: KeyboardEvent) {
  if (paused || e.isComposing || e.defaultPrevented) return;
  if (["Meta", "Control", "Alt", "Shift"].includes(e.key)) return;
  const regs = live(e);

  if (pending) {
    const first = pending.snapshot;
    setPending(null);
    for (const r of regs) {
      for (const b of keysFor(r.id)) {
        const steps = parseBinding(b);
        if (steps.length === 2 && matchEvent(first, steps[0]) && matchEvent(e, steps[1]) && gated(r.id, b, e)) {
          if (fire(r, e, b)) return;
        }
      }
    }
    // An unfinished chord swallows Escape; any other key is handled as a fresh press.
    if (e.key === "Escape") {
      e.preventDefault();
      return;
    }
  }

  let chordStart: string | null = null;
  for (const r of regs) {
    for (const b of keysFor(r.id)) {
      const steps = parseBinding(b);
      if (!matchEvent(e, steps[0]) || !gated(r.id, b, e)) continue;
      if (steps.length === 1) {
        if (fire(r, e, b)) return;
      } else if (!chordStart) {
        chordStart = formatBinding(b).split(" ")[0];
      }
    }
  }

  if (chordStart) {
    e.preventDefault();
    e.stopPropagation();
    setPending({
      snapshot: snapshotOf(e),
      label: chordStart,
      timer: setTimeout(() => setPending(null), CHORD_TIMEOUT_MS),
    });
  }
}

function install() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  // Capture phase on window: runs before page handlers and the dialog stack's document listener.
  window.addEventListener("keydown", onKeyDown, true);
}

/**
 * Binds a registry shortcut (lib/shortcuts/registry.ts) to a handler while the
 * component is mounted and `enabled` is true. `when` is checked per key press,
 * e.g. "only while focus is inside the panel".
 */
export function useShortcut(
  id: string,
  handler: ShortcutHandler,
  opts: { enabled?: boolean; when?: (e: KeyboardEvent) => boolean } = {},
) {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  const enabledRef = useRef(opts.enabled ?? true);
  enabledRef.current = opts.enabled ?? true;
  const whenRef = useRef(opts.when);
  whenRef.current = opts.when;

  useEffect(() => {
    shortcutDef(id); // throws early on a typo
    install();
    const r: Registration = { id, handler: handlerRef, enabled: enabledRef, when: whenRef };
    registrations.add(r);
    return () => {
      registrations.delete(r);
    };
  }, [id]);
}

function subscribePending(l: () => void) {
  pendingListeners.add(l);
  return () => pendingListeners.delete(l);
}

/** The first step of a chord waiting for its second ("g"), or null. */
export function usePendingChord(): string | null {
  return useSyncExternalStore(subscribePending, () => pendingLabel);
}

/** Test hook. */
export function _resetDispatcher() {
  registrations.clear();
  setPending(null);
}
