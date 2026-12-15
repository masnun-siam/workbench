import { useCallback, useState, type RefObject } from "react";
import { useShortcut } from "./dispatcher";

export interface ListNavOptions<T> {
  /** Unique per page, so rows of pages kept mounted in the background never collide. */
  listKey: string;
  items: readonly T[];
  getId: (item: T) => string;
  /** Usually the page's `isActive`; nothing fires while false. */
  enabled: boolean;
  /**
   * Controlled cursor. Leave both out and the hook keeps its own cursor, separate from
   * what is open (j/k move, Enter opens). Pass them when moving should select (Quick Notes).
   */
  activeId?: string | null;
  onSelect?: (id: string) => void;
  /** Enter / o on the cursor row. */
  onOpen?: (id: string) => void;
  /** Input focused by "/". */
  searchRef?: RefObject<HTMLInputElement | HTMLTextAreaElement | null>;
  /** Esc with nothing else to leave (e.g. close the open detail). Return false to let Esc through. */
  onBack?: () => boolean | void;
}

function rowSelector(listKey: string, id: string) {
  const esc = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(`${listKey}:${id}`) : `${listKey}:${id}`;
  return `[data-list-id="${esc}"]`;
}

/**
 * j/k (↓/↑) through a list, gg/G for the ends, Enter/o to open, "/" to search, Esc to
 * back out. Spread `rowProps(id)` on each row: it marks the cursor row with
 * `data-kbd-active` (styled in index.css) and lets the hook scroll it into view.
 */
export function useListNav<T>(opts: ListNavOptions<T>) {
  const { listKey, items, getId, enabled, onOpen, searchRef, onBack } = opts;
  const [ownCursor, setOwnCursor] = useState<string | null>(null);
  const controlled = opts.onSelect !== undefined;
  const cursorId = controlled ? (opts.activeId ?? null) : ownCursor;

  const select = useCallback(
    (id: string) => {
      if (controlled) opts.onSelect!(id);
      else setOwnCursor(id);
      requestAnimationFrame(() => {
        const el = document.querySelector<HTMLElement>(rowSelector(listKey, id));
        el?.scrollIntoView?.({ block: "nearest" });
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [controlled, opts.onSelect, listKey],
  );

  const ids = items.map(getId);
  const idx = cursorId ? ids.indexOf(cursorId) : -1;
  const has = enabled && ids.length > 0;

  useShortcut("list.next", () => select(ids[idx < 0 ? 0 : Math.min(ids.length - 1, idx + 1)]), { enabled: has });
  useShortcut("list.prev", () => select(ids[idx < 0 ? 0 : Math.max(0, idx - 1)]), { enabled: has });
  useShortcut("list.first", () => select(ids[0]), { enabled: has });
  useShortcut("list.last", () => select(ids[ids.length - 1]), { enabled: has });
  useShortcut(
    "list.open",
    (e) => {
      // Enter on a focused button or link is that control's own action.
      if (e.key === "Enter" && e.target instanceof HTMLElement && e.target.closest("button, a, [role=button], [role=option]")) return false;
      if (!cursorId || idx < 0) return false;
      onOpen!(cursorId);
    },
    { enabled: has && !!onOpen },
  );
  useShortcut(
    "list.search",
    () => {
      const el = searchRef?.current;
      if (!el) return false;
      el.focus();
      el.select?.();
    },
    { enabled: enabled && !!searchRef },
  );
  useShortcut(
    "list.back",
    (e) => {
      const search = searchRef?.current;
      if (search && e.target === search) {
        // With text, Esc is the field's own (native clear or the page's handler); empty, it leaves.
        if (search.value) return false;
        search.blur();
        return;
      }
      // In any other field Esc is the field's own.
      if (e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return false;
      if (!controlled && ownCursor) {
        setOwnCursor(null);
        return;
      }
      return onBack ? onBack() : false;
    },
    { enabled },
  );

  const rowProps = useCallback(
    (id: string) => ({
      "data-list-id": `${listKey}:${id}`,
      "data-kbd-active": enabled && id === cursorId ? "true" : undefined,
    }),
    [listKey, cursorId, enabled],
  );

  return { cursorId, setCursorId: select, rowProps };
}
