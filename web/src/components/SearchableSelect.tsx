import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search } from "lucide-react";
import { panelCls, rowCls, sheetCls, triggerCls } from "./Select";
import { useDialogLayer } from "./ui/Dialog";

export interface SearchableOption {
  value: string;
  label: string;
  /** Secondary text shown dimmed and included in search (e.g. path or repo). */
  hint?: string;
}

interface Props {
  value: string;
  onChange: (value: string) => void;
  options: SearchableOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  className?: string;
  size?: "xs" | "sm";
  /** Render at most this many matches (keeps huge lists fast); the user narrows by typing. */
  maxResults?: number;
  /** Trigger text when `value` is not among `options` (e.g. a saved ID not in the list). */
  fallbackLabel?: string;
}

/** Dropdown with a filter box; keyboard: ↑/↓ to move, Enter to pick, Esc to close. */
export default function SearchableSelect({
  value,
  onChange,
  options,
  placeholder = "Select…",
  searchPlaceholder = "Search…",
  className = "",
  size = "xs",
  maxResults,
  fallbackLabel,
}: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [sheet, setSheet] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const selected = options.find((o) => o.value === value);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) =>
      `${o.label} ${o.hint ?? ""} ${o.value}`.toLowerCase().includes(q)
    );
  }, [options, query]);
  const filtered = useMemo(
    () => (maxResults && matches.length > maxResults ? matches.slice(0, maxResults) : matches),
    [matches, maxResults]
  );
  const hidden = matches.length - filtered.length;

  const place = () => {
    const r = buttonRef.current?.getBoundingClientRect();
    if (!r) return;
    const width = Math.max(r.width, 240);
    const left = Math.min(r.left, window.innerWidth - width - 8);
    setPos({ top: r.bottom + 4, left: Math.max(8, left), width });
  };

  useLayoutEffect(() => {
    if (!open) return;
    setSheet(window.innerWidth < 640);
    place();
    const idx = filtered.findIndex((o) => o.value === value);
    setActive(idx >= 0 ? idx : 0);
    inputRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // The panel mounts only once `pos` is set, so the first open needs this second pass (C-06).
  useLayoutEffect(() => {
    if (open && pos) inputRef.current?.focus();
  }, [open, pos !== null]);

  useEffect(() => {
    if (!open) return;
    // A-34: the target can be a non-Node (window); never call contains on it.
    const onDown = (e: MouseEvent) => {
      const t = e.target;
      if (!(t instanceof Node)) return;
      if (!panelRef.current?.contains(t) && !buttonRef.current?.contains(t)) close();
    };
    const onMove = () => place();
    document.addEventListener("mousedown", onDown);
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
  }, [open]);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-idx="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const close = () => {
    setOpen(false);
    setQuery("");
  };

  // A non-modal layer: inside a Dialog, Escape closes this listbox first and keeps focus on the trigger.
  useDialogLayer(open, {
    onEscape: () => {
      close();
      buttonRef.current?.focus();
    },
    modal: false,
  });

  const pick = (v: string) => {
    onChange(v);
    close();
    buttonRef.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const o = filtered[active];
      if (o) pick(o.value);
    } else if (e.key === "Tab") {
      close();
    }
  };

  const pad = size === "sm" ? "px-3 py-2 text-body" : "min-h-11 md:min-h-0 px-2.5 py-1.5 text-caption";

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => (open ? close() : setOpen(true))}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`${triggerCls} rounded-lg border border-zinc-800 bg-zinc-950 text-zinc-200 ${open ? "!border-indigo-500 ring-2 ring-indigo-500/25" : ""} ${pad} ${className}`}
      >
        <span className={`truncate ${selected || (value && fallbackLabel) ? "" : "text-zinc-500"}`}>
          {selected ? selected.label : value && fallbackLabel ? fallbackLabel : placeholder}
        </span>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-zinc-500 transition-transform duration-200 ${open ? "rotate-180 text-indigo-400" : ""}`} />
      </button>

      {open &&
        pos &&
        createPortal(
          <>
          {sheet && <div data-layer-popover="" className="fixed inset-0 z-[999] bg-black/60 animate-fade" />}
          <div
            ref={panelRef}
            data-layer-popover=""
            style={sheet ? undefined : { top: pos.top, left: pos.left, width: pos.width }}
            className={
              sheet
                ? sheetCls
                : `${panelCls} max-h-80`
            }
            onKeyDown={onKeyDown}
          >
            <div className="flex shrink-0 items-center gap-2 border-b border-zinc-800 px-3 py-2 max-sm:px-4 max-sm:py-3">
              <Search className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActive(0);
                }}
                placeholder={searchPlaceholder}
                className="min-w-0 flex-1 bg-transparent text-caption text-zinc-100 placeholder-zinc-500 outline-none"
              />
            </div>
            <ul ref={listRef} role="listbox" className={`min-h-0 flex-1 overflow-y-auto overscroll-contain p-1`}>
              {filtered.length === 0 && (
                <li className="px-3 py-2 text-caption text-zinc-500">No matches</li>
              )}
              {filtered.map((o, i) => (
                <li
                  key={o.value || "__empty"}
                  data-idx={i}
                  role="option"
                  aria-selected={o.value === value}
                  onMouseEnter={() => setActive(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(o.value)}
                  className={rowCls(i === active, o.value === value)}
                >
                  <Check
                    className={`h-3.5 w-3.5 shrink-0 ${
                      o.value === value ? "text-indigo-400" : "invisible"
                    }`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{o.label}</span>
                    {o.hint && (
                      <span className="block truncate text-caption text-zinc-500">{o.hint}</span>
                    )}
                  </span>
                </li>
              ))}
              {hidden > 0 && (
                <li className="px-3 py-2 text-caption text-zinc-500">
                  {hidden} more — type to narrow down
                </li>
              )}
            </ul>
          </div>
          </>,
          document.body
        )}
    </>
  );
}
