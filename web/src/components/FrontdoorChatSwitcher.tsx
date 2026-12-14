// @ui-tokens
import { useEffect, useMemo, useRef, useState } from "react";
import { MessageSquarePlus } from "lucide-react";
import type { RunRecord } from "../types";
import { Time } from "./ui/Time";
import { useDialogLayer } from "./ui/Dialog";
import { EngineBadge } from "./FrontdoorModel";
import { chatTitle } from "../lib/askHistory";

interface Props {
  chats: RunRecord[];
  currentId: string | null;
  onPick: (id: string | null) => void;
  onClose: () => void;
}

/** ⇧⌘J chat switcher inside the front-door drawer: filter, ↑/↓, Enter. */
export function FrontdoorChatSwitcher({ chats, currentId, onPick, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  // Registers in the Escape order: Escape closes this before the chat panel.
  useDialogLayer(true, { onEscape: onClose, modal: false });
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
    <div className="absolute inset-0 z-10 flex flex-col bg-surface/95 backdrop-blur-sm">
      <div className="shrink-0 border-b border-line p-2.5">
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
            }
          }}
          placeholder="Jump to chat…"
          aria-label="Filter chats"
          className="control w-full rounded-lg border border-line bg-raised px-3 text-base text-fg placeholder:text-fg-muted outline-none focus:border-accent md:text-caption"
        />
      </div>
      <ul ref={listRef} role="listbox" aria-label="Chats" className="min-h-0 flex-1 overflow-y-auto py-1">
        {rows.map((c, i) => (
          <li key={c?.id ?? "__new"} data-row={i} role="option" aria-selected={i === active}>
            <div className={`flex w-full min-w-0 items-center gap-2 pr-3 ${i === active ? "bg-line/60" : "hover:bg-raised"}`}>
              <button
                onMouseEnter={() => setActive(i)}
                onClick={() => onPick(c?.id ?? null)}
                className="flex min-h-11 min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left md:min-h-0"
              >
                {c ? (
                  <>
                    <span className="min-w-0 flex-1 truncate text-body text-fg">{chatTitle(c)}</span>
                    {c.id === currentId && <span className="shrink-0 text-caption text-accent">current</span>}
                    <EngineBadge engine={c.engine === "claude" ? "claude" : "hermes"} />
                  </>
                ) : (
                  <>
                    <MessageSquarePlus className="h-3.5 w-3.5 shrink-0 text-fg-muted" aria-hidden />
                    <span className="flex-1 text-body text-fg">New chat</span>
                    <kbd className="shrink-0 rounded bg-line px-1 text-hint text-fg-muted">⇧⌘O</kbd>
                  </>
                )}
              </button>
              {c && <Time value={c.created_at} className="shrink-0 text-caption text-fg-muted" />}
            </div>
          </li>
        ))}
        {rows.length === 1 && query.trim() && <li className="px-3 py-3 text-caption text-fg-muted">No chats match.</li>}
      </ul>
      <div className="shrink-0 border-t border-line px-3 py-1.5 text-caption text-fg-muted">↑↓ to move · Enter to open · Esc to close</div>
    </div>
  );
}
