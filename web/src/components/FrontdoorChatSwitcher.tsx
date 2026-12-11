import { useEffect, useMemo, useRef, useState } from "react";
import { MessageSquarePlus } from "lucide-react";
import type { RunRecord } from "../types";

interface Props {
  chats: RunRecord[];
  currentId: string | null;
  onPick: (id: string | null) => void;
  onClose: () => void;
}

function when(iso: string) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** ⌘J chat switcher inside the front-door drawer: filter, ↑/↓, Enter. */
export function FrontdoorChatSwitcher({ chats, currentId, onPick, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  // Row 0 is always "New chat"; chats follow.
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? chats.filter((c) => (c.title || "").toLowerCase().includes(q)) : chats;
    return [null, ...list] as (RunRecord | null)[];
  }, [chats, query]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Start on the open chat (or the first match while filtering).
  useEffect(() => {
    if (query.trim()) {
      setActive(rows.length > 1 ? 1 : 0);
    } else {
      const i = rows.findIndex((r) => (r?.id ?? null) === currentId);
      setActive(i >= 0 ? i : 0);
    }
  }, [query]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-row="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  return (
    <div className="absolute inset-0 z-10 flex flex-col bg-zinc-950/95 backdrop-blur-sm">
      <div className="shrink-0 border-b border-zinc-800 p-2.5">
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((i) => Math.min(rows.length - 1, i + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((i) => Math.max(0, i - 1));
            } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              const row = rows[active];
              if (row !== undefined) onPick(row?.id ?? null);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            }
          }}
          placeholder="Jump to chat…"
          aria-label="Filter chats"
          className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-base text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500 md:text-xs"
        />
      </div>
      <ul ref={listRef} role="listbox" aria-label="Chats" className="min-h-0 flex-1 overflow-y-auto py-1">
        {rows.map((c, i) => (
          <li key={c?.id ?? "__new"} data-row={i} role="option" aria-selected={i === active}>
            <button
              onMouseEnter={() => setActive(i)}
              onClick={() => onPick(c?.id ?? null)}
              className={`flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left ${i === active ? "bg-zinc-800/80" : "hover:bg-zinc-900"}`}
            >
              {c ? (
                <>
                  <span className="min-w-0 flex-1 truncate text-sm text-zinc-100 md:text-xs">{c.title || "(untitled)"}</span>
                  {c.id === currentId && <span className="shrink-0 text-[10px] text-indigo-300">current</span>}
                  <span className="shrink-0 text-[10px] text-zinc-500">{when(c.created_at)}</span>
                </>
              ) : (
                <>
                  <MessageSquarePlus className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                  <span className="flex-1 text-sm text-zinc-300 md:text-xs">New chat</span>
                  <kbd className="shrink-0 rounded bg-zinc-800 px-1 text-[10px] text-zinc-400">⇧⌘O</kbd>
                </>
              )}
            </button>
          </li>
        ))}
        {rows.length === 1 && query.trim() && <li className="px-3 py-3 text-xs text-zinc-500">No chats match.</li>}
      </ul>
      <div className="shrink-0 border-t border-zinc-800 px-3 py-1.5 text-[10px] text-zinc-500">↑↓ to move · Enter to open · Esc to close</div>
    </div>
  );
}
