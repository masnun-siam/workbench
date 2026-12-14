import {
  Children,
  isValidElement,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search } from "lucide-react";
import { useDialogLayer } from "./ui/Dialog";

/** Shared look for every dropdown panel and row (also used by SearchableSelect). */
export const panelCls =
  "fixed z-[1000] flex flex-col overflow-hidden rounded-xl border border-zinc-700/70 bg-zinc-900/95 shadow-2xl shadow-black/60 ring-1 ring-white/5 backdrop-blur-md animate-pop";
export const sheetCls =
  "fixed inset-x-0 bottom-0 z-[1000] flex max-h-[75dvh] animate-sheet flex-col overflow-hidden rounded-t-2xl border border-zinc-700 bg-zinc-900 pb-safe shadow-2xl";
export const rowCls = (active: boolean, selected: boolean) =>
  `group flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-caption transition-colors max-sm:min-h-11 max-sm:text-body ${
    active ? "bg-indigo-500/15 text-zinc-50" : selected ? "text-zinc-100" : "text-zinc-300"
  }`;
export const triggerCls =
  "control inline-flex min-w-0 cursor-pointer items-center justify-between gap-2 text-left outline-none transition-colors hover:border-zinc-600 focus-visible:border-indigo-500 focus-visible:ring-2 focus-visible:ring-indigo-500/25 disabled:cursor-not-allowed disabled:opacity-50";

interface Opt {
  value: string;
  label: string;
  disabled?: boolean;
  /** From `<option data-hint="…">`: one line shown under the label in the list. */
  hint?: string;
}

/** Plain text of an <option>'s children: `{a} — {b}` becomes "a — b". */
function textOf(node: ReactNode): string {
  return Children.toArray(node)
    .map((c) =>
      typeof c === "string" || typeof c === "number"
        ? String(c)
        : isValidElement<{ children?: ReactNode }>(c)
          ? textOf(c.props.children)
          : ""
    )
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

function collect(children: ReactNode, out: Opt[] = []): Opt[] {
  Children.forEach(children, (c) => {
    if (
      !isValidElement<{ value?: string | number; children?: ReactNode; disabled?: boolean; "data-hint"?: string }>(c)
    )
      return;
    if (c.type === "option") {
      const label = textOf(c.props.children);
      out.push({
        value: String(c.props.value ?? label),
        label,
        disabled: c.props.disabled,
        hint: c.props["data-hint"],
      });
    } else {
      collect(c.props.children, out);
    }
  });
  return out;
}

interface Props {
  value: string | number;
  /** Same shape as a native select's handler, so `e.target.value` keeps working. */
  onChange: (e: { target: { value: string } }) => void;
  children: ReactNode;
  className?: string;
  disabled?: boolean;
  title?: string;
  id?: string;
  "aria-label"?: string;
}

/** Drop-in replacement for a native <select> with <option> children. */
export default function Select({
  value,
  onChange,
  children,
  className = "",
  disabled,
  title,
  id,
  "aria-label": ariaLabel,
}: Props) {
  const options = useMemo(() => collect(children), [children]);
  const current = String(value);
  const selected = options.find((o) => o.value === current);
  const searchable = options.length > 8;

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [sheet, setSheet] = useState(false);
  const [pos, setPos] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    minWidth: number;
    maxHeight: number;
    up: boolean;
  } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const typeahead = useRef({ text: "", at: 0 });

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
  }, [options, query]);

  const place = () => {
    const r = buttonRef.current?.getBoundingClientRect();
    if (!r) return;
    const minWidth = Math.max(r.width, 160);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - minWidth - 8));
    const below = window.innerHeight - r.bottom - 12;
    const above = r.top - 12;
    const up = below < 220 && above > below;
    const maxHeight = Math.min(320, up ? above : below);
    setPos(
      up
        ? { bottom: window.innerHeight - r.top + 6, left, minWidth, maxHeight, up }
        : { top: r.bottom + 6, left, minWidth, maxHeight, up }
    );
  };

  useLayoutEffect(() => {
    if (!open) return;
    setSheet(window.innerWidth < 640);
    place();
    const idx = options.findIndex((o) => o.value === current);
    setActive(idx >= 0 ? idx : 0);
    if (searchable) inputRef.current?.focus();
    else panelRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // A-34: the target can be a non-Node (window, a text selection's owner); never call contains on it.
    const onDown = (e: MouseEvent) => {
      const t = e.target;
      if (!(t instanceof Node)) return;
      if (!panelRef.current?.contains(t) && !buttonRef.current?.contains(t)) close();
    };
    const onMove = (e: Event) => {
      if (e.target instanceof Node && panelRef.current?.contains(e.target)) return;
      place();
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-idx="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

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

  const pick = (o: Opt) => {
    if (o.disabled) return;
    if (o.value !== current) onChange({ target: { value: o.value } });
    close();
    buttonRef.current?.focus();
  };

  const move = (dir: 1 | -1) =>
    setActive((a) => {
      let i = a;
      for (let n = 0; n < filtered.length; n++) {
        i = Math.min(Math.max(i + dir, 0), filtered.length - 1);
        if (!filtered[i]?.disabled) return i;
      }
      return a;
    });

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      move(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      move(-1);
    } else if (e.key === "Home") {
      e.preventDefault();
      setActive(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setActive(filtered.length - 1);
    } else if (e.key === "Enter" || (e.key === " " && !searchable)) {
      e.preventDefault();
      const o = filtered[active];
      if (o) pick(o);
    } else if (e.key === "Tab") {
      close();
    } else if (!searchable && e.key.length === 1 && !e.metaKey && !e.ctrlKey) {
      const now = Date.now();
      const t = typeahead.current;
      t.text = (now - t.at < 600 ? t.text : "") + e.key.toLowerCase();
      t.at = now;
      const i = filtered.findIndex((o) => o.label.toLowerCase().startsWith(t.text));
      if (i >= 0) setActive(i);
    }
  };

  return (
    <>
      <button
        ref={buttonRef}
        id={id}
        type="button"
        title={title}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className={`${triggerCls} ${open ? "!border-indigo-500 ring-2 ring-indigo-500/25" : ""} ${className}`}
      >
        <span className={`truncate ${selected ? "" : "text-zinc-500"}`}>
          {selected ? selected.label : "Select…"}
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-zinc-500 transition-transform duration-200 ${
            open ? "rotate-180 text-indigo-400" : ""
          }`}
        />
      </button>

      {open &&
        pos &&
        createPortal(
          <>
            {sheet && <div data-layer-popover="" className="fixed inset-0 z-[999] bg-black/60 animate-fade" />}
            <div
              ref={panelRef}
              data-layer-popover=""
              tabIndex={-1}
              role="presentation"
              onKeyDown={onKeyDown}
              style={
                sheet
                  ? undefined
                  : ({
                      top: pos.top,
                      bottom: pos.bottom,
                      left: pos.left,
                      minWidth: pos.minWidth,
                      maxWidth: Math.min(480, window.innerWidth - 16),
                      maxHeight: pos.maxHeight,
                      "--pop-from": pos.up ? "4px" : "-4px",
                    } as React.CSSProperties)
              }
              className={`${sheet ? sheetCls : panelCls} outline-none`}
            >
              {sheet && (
                <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-zinc-700" />
              )}
              {searchable && (
                <div className="flex shrink-0 items-center gap-2 border-b border-zinc-800 px-3 py-2 max-sm:px-4 max-sm:py-3">
                  <Search className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                  <input
                    ref={inputRef}
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setActive(0);
                    }}
                    placeholder="Search…"
                    className="min-w-0 flex-1 bg-transparent text-caption text-zinc-100 placeholder-zinc-500 outline-none"
                  />
                </div>
              )}
              <ul
                ref={listRef}
                role="listbox"
                className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1"
              >
                {filtered.length === 0 && (
                  <li className="px-3 py-2 text-caption text-zinc-500">No matches</li>
                )}
                {filtered.map((o, i) => {
                  const isSel = o.value === current;
                  return (
                    <li
                      key={o.value || "__empty"}
                      data-idx={i}
                      role="option"
                      aria-selected={isSel}
                      aria-disabled={o.disabled}
                      onMouseEnter={() => !o.disabled && setActive(i)}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => pick(o)}
                      className={`${rowCls(i === active, isSel)} ${
                        o.disabled ? "cursor-not-allowed opacity-40" : ""
                      }`}
                    >
                      {o.hint ? (
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className={`truncate ${isSel ? "font-medium" : ""}`}>{o.label}</span>
                          <span className="whitespace-normal text-zinc-400">{o.hint}</span>
                        </span>
                      ) : (
                        <span className={`min-w-0 flex-1 truncate ${isSel ? "font-medium" : ""}`}>
                          {o.label}
                        </span>
                      )}
                      <Check
                        className={`h-3.5 w-3.5 shrink-0 text-indigo-400 ${isSel ? "" : "invisible"}`}
                      />
                    </li>
                  );
                })}
              </ul>
            </div>
          </>,
          document.body
        )}
    </>
  );
}
