import { useEffect, useId, useRef } from "react";
import type { LucideIcon } from "lucide-react";

/**
 * Actions that pages (and the app shell) offer in the command palette.
 * A page registers its actions while it is the visible tab; the palette reads them when it renders.
 */

export interface PaletteSubAction {
  id: string;
  label: string;
  /** When set the action is outward or destructive: the palette asks once more, showing this text. */
  confirm?: string;
  /** The action changes the palette's own view (e.g. opens the agent composer), so it must not close it. */
  stay?: boolean;
  run: () => unknown;
}

export interface PaletteCommand {
  /** Stable across renders and across items of the same kind (frecency learns by id). */
  id: string;
  label: string;
  sub?: string;
  icon?: LucideIcon;
  /** Extra words to match on (not shown). */
  keywords?: string;
  /** Section title; page actions default to "On this page", global ones to "Workbench". */
  group?: string;
  confirm?: string;
  run: () => unknown;
  /** ⌘↵ */
  alt?: { label: string; run: () => unknown; stay?: boolean };
  /** Tab opens this list. */
  actions?: PaletteSubAction[];
}

export type PaletteScope = "page" | "global";

const registry = new Map<string, { scope: PaletteScope; get: () => PaletteCommand[] }>();

/**
 * Offer `actions` in the palette while `enabled` (pages: gate on being the visible tab — pages
 * stay mounted in the background). The latest array is read lazily, so passing a fresh array
 * every render is fine.
 */
export function usePaletteActions(scope: PaletteScope, actions: PaletteCommand[], enabled = true): void {
  const id = useId();
  const ref = useRef(actions);
  ref.current = actions;
  useEffect(() => {
    if (!enabled) return;
    registry.set(id, { scope, get: () => ref.current });
    return () => {
      registry.delete(id);
    };
  }, [id, scope, enabled]);
}

export function collectPaletteActions(scope: PaletteScope): PaletteCommand[] {
  const out: PaletteCommand[] = [];
  for (const entry of registry.values()) {
    if (entry.scope === scope) out.push(...entry.get());
  }
  return out;
}

/** Test helper. */
export function clearPaletteActions(): void {
  registry.clear();
}
