import {
  forwardRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";
import {
  BarChart3,
  BookOpen,
  CornerDownLeft,
  Megaphone,
  Rocket,
  ShieldCheck,
  Sparkles,
  X,
  type LucideIcon,
} from "lucide-react";
import { api } from "../api";
import type { SkillSummary } from "../types";
import { VoiceTextarea, type VoiceTextareaProps } from "./DictationControls";

// ---------------------------------------------------------------------------
// Category look: one icon + accent per catalog category.
// ---------------------------------------------------------------------------

interface SkillLook {
  icon: LucideIcon;
  /** Icon tile in the menu. */
  tile: string;
  /** Chip in the input. */
  chip: string;
}

const LOOKS: Record<string, SkillLook> = {
  Lifecycle: {
    icon: Rocket,
    tile: "bg-indigo-500/15 text-indigo-300 ring-indigo-400/25",
    chip: "border-indigo-400/40 bg-indigo-500/15 text-indigo-200",
  },
  "Review & QA": {
    icon: ShieldCheck,
    tile: "bg-emerald-500/15 text-emerald-300 ring-emerald-400/25",
    chip: "border-emerald-400/40 bg-emerald-500/15 text-emerald-200",
  },
  "Release & Comms": {
    icon: Megaphone,
    tile: "bg-amber-500/15 text-amber-300 ring-amber-400/25",
    chip: "border-amber-400/40 bg-amber-500/15 text-amber-200",
  },
  "Reporting & Reconcile": {
    icon: BarChart3,
    tile: "bg-sky-500/15 text-sky-300 ring-sky-400/25",
    chip: "border-sky-400/40 bg-sky-500/15 text-sky-200",
  },
  "Knowledge & Tasks": {
    icon: BookOpen,
    tile: "bg-violet-500/15 text-violet-300 ring-violet-400/25",
    chip: "border-violet-400/40 bg-violet-500/15 text-violet-200",
  },
};

const DEFAULT_LOOK: SkillLook = {
  icon: Sparkles,
  tile: "bg-fuchsia-500/15 text-fuchsia-300 ring-fuchsia-400/25",
  chip: "border-fuchsia-400/40 bg-fuchsia-500/15 text-fuchsia-200",
};

export function skillLook(category: string): SkillLook {
  return LOOKS[category] ?? DEFAULT_LOOK;
}

/** The text actually sent: `/ns:skill args`. */
export function composeSkillPrompt(skill: SkillSummary | null, text: string): string {
  const body = text.trim();
  if (!skill) return body;
  return body ? `${skill.command} ${body}` : skill.command;
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/** The `/query` token ending at the caret, if any. */
function slashTokenAt(value: string, caret: number): { start: number; query: string } | null {
  const before = value.slice(0, caret);
  const m = /(^|\s)\/([\w:.-]*)$/.exec(before);
  if (!m) return null;
  return { start: before.length - m[2].length - 1, query: m[2].toLowerCase() };
}

function scoreSkill(s: SkillSummary, q: string): number {
  if (!q) return 1;
  const name = s.name.toLowerCase();
  const id = s.id.toLowerCase();
  if (name === q || id === q) return 100;
  if (name.startsWith(q)) return 80;
  if (id.startsWith(q)) return 70;
  if (name.includes(q)) return 50;
  if (id.includes(q)) return 40;
  // Loose subsequence on the id ("bii" → blubird:implement-issue).
  let i = 0;
  for (const ch of id) if (ch === q[i]) i++;
  if (i === q.length) return 20;
  if (s.description.toLowerCase().includes(q)) return 10;
  return 0;
}

function Highlight({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const idx = text.toLowerCase().indexOf(query);
  if (idx < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="rounded-sm bg-indigo-500/25 px-px text-indigo-100">
        {text.slice(idx, idx + query.length)}
      </mark>
      {text.slice(idx + query.length)}
    </>
  );
}

// ---------------------------------------------------------------------------
// Chip
// ---------------------------------------------------------------------------

export function SkillChip({
  skill,
  onRemove,
  size = "sm",
}: {
  skill: SkillSummary;
  onRemove?: () => void;
  size?: "xs" | "sm";
}) {
  const look = skillLook(skill.category);
  const Icon = look.icon;
  return (
    <span
      title={`${skill.command}\n\n${skill.description}`}
      className={`animate-pop inline-flex max-w-[16rem] items-center gap-1 rounded-md border font-sans font-medium shadow-sm shadow-black/30 ${look.chip} ${
        size === "xs" ? "h-5 pl-1 pr-0.5 text-[11px]" : "h-6 pl-1.5 pr-1 text-xs"
      }`}
    >
      <Icon className={size === "xs" ? "h-3 w-3 shrink-0" : "h-3.5 w-3.5 shrink-0"} />
      <span className="truncate">
        <span className="opacity-60">{skill.namespace}:</span>
        {skill.name}
      </span>
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${skill.command}`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onRemove}
          className="ml-0.5 grid h-4 w-4 shrink-0 place-items-center rounded opacity-60 transition hover:bg-white/10 hover:opacity-100"
        >
          <X className="h-3 w-3" />
        </button>
      )}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

export interface SkillPromptInputProps extends VoiceTextareaProps {
  skill: SkillSummary | null;
  onSkillChange: (skill: SkillSummary | null) => void;
}

const MAX_RESULTS = 40;

/**
 * VoiceTextarea with a `/` skill picker. A picked skill becomes a chip at the
 * start of the input; read the final text with `composeSkillPrompt`.
 */
export const SkillPromptInput = forwardRef<HTMLTextAreaElement, SkillPromptInputProps>(
  function SkillPromptInput(
    {
      skill,
      onSkillChange,
      value,
      onValueChange,
      onKeyDown,
      placeholder,
      style,
      disabled,
      wrapperClassName = "",
      ...rest
    },
    forwardedRef
  ) {
    const { data: skills = [] } = useQuery({
      queryKey: ["skills"],
      queryFn: api.listSkills,
      staleTime: 5 * 60_000,
    });

    const taRef = useRef<HTMLTextAreaElement | null>(null);
    const setRefs = useCallback(
      (node: HTMLTextAreaElement | null) => {
        taRef.current = node;
        if (typeof forwardedRef === "function") forwardedRef(node);
        else if (forwardedRef) forwardedRef.current = node;
      },
      [forwardedRef]
    );
    const boxRef = useRef<HTMLDivElement | null>(null);
    const chipRef = useRef<HTMLDivElement | null>(null);
    const listRef = useRef<HTMLDivElement | null>(null);

    const [token, setToken] = useState<{ start: number; query: string } | null>(null);
    const [dismissedAt, setDismissedAt] = useState<number | null>(null);
    const [active, setActive] = useState(0);
    const [placeAbove, setPlaceAbove] = useState(false);
    const [chipBox, setChipBox] = useState({ indent: 0, top: 0, left: 0 });

    const results = useMemo(() => {
      if (!token) return [];
      return skills
        .map((s) => ({ s, score: scoreSkill(s, token.query) }))
        .filter((r) => r.score > 0)
        .sort((a, b) => b.score - a.score || a.s.id.localeCompare(b.s.id))
        .slice(0, MAX_RESULTS)
        .map((r) => r.s);
    }, [skills, token]);

    const open = !!token && token.start !== dismissedAt && !disabled && skills.length > 0;

    const syncToken = useCallback(() => {
      const el = taRef.current;
      if (!el) return;
      const t = slashTokenAt(el.value, el.selectionStart ?? el.value.length);
      setToken((prev) =>
        prev?.start === t?.start && prev?.query === t?.query ? prev : t
      );
    }, []);

    useEffect(() => {
      syncToken();
    }, [value, syncToken]);

    useEffect(() => setActive(0), [token?.query]);
    useEffect(() => {
      if (!token) setDismissedAt(null);
    }, [token]);

    // Open the menu on whichever side of the input has more room.
    useLayoutEffect(() => {
      if (!open || !boxRef.current) return;
      const r = boxRef.current.getBoundingClientRect();
      setPlaceAbove(r.top > window.innerHeight - r.bottom);
    }, [open]);

    useEffect(() => {
      listRef.current
        ?.querySelector<HTMLElement>(`[data-idx="${active}"]`)
        ?.scrollIntoView({ block: "nearest" });
    }, [active]);

    // Line the chip up with the first text line and indent the text past it.
    useLayoutEffect(() => {
      const ta = taRef.current;
      const chip = chipRef.current;
      if (!skill || !ta || !chip) {
        setChipBox((b) => (b.indent ? { indent: 0, top: 0, left: 0 } : b));
        return;
      }
      const measure = () => {
        const cs = getComputedStyle(ta);
        const padTop = parseFloat(cs.paddingTop) || 0;
        const padLeft = parseFloat(cs.paddingLeft) || 0;
        const line = parseFloat(cs.lineHeight) || 20;
        const h = chip.offsetHeight;
        const host = ta.parentElement?.getBoundingClientRect();
        const r = ta.getBoundingClientRect();
        const borderTop = parseFloat(cs.borderTopWidth) || 0;
        const borderLeft = parseFloat(cs.borderLeftWidth) || 0;
        setChipBox({
          indent: chip.offsetWidth + 8,
          top: r.top - (host?.top ?? 0) + borderTop + padTop + (line - h) / 2,
          left: r.left - (host?.left ?? 0) + borderLeft + padLeft - 2,
        });
      };
      measure();
      const ro = new ResizeObserver(measure);
      ro.observe(chip);
      ro.observe(ta);
      return () => ro.disconnect();
    }, [skill]);

    const pick = (s: SkillSummary) => {
      if (!token) return;
      const el = taRef.current;
      const caret = el?.selectionStart ?? value.length;
      const next = (value.slice(0, token.start) + value.slice(caret)).replace(/^\s+/, "");
      onSkillChange(s);
      onValueChange(next);
      setToken(null);
      requestAnimationFrame(() => {
        const t = taRef.current;
        if (!t) return;
        t.focus();
        const pos = Math.min(token.start, next.length);
        t.setSelectionRange(pos, pos);
      });
    };

    const removeSkill = () => {
      onSkillChange(null);
      taRef.current?.focus();
    };

    const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (open && results.length > 0 && !e.nativeEvent.isComposing) {
        if (e.key === "ArrowDown" || (e.key === "n" && e.ctrlKey)) {
          e.preventDefault();
          setActive((i) => (i + 1) % results.length);
          return;
        }
        if (e.key === "ArrowUp" || (e.key === "p" && e.ctrlKey)) {
          e.preventDefault();
          setActive((i) => (i - 1 + results.length) % results.length);
          return;
        }
        if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
          e.preventDefault();
          pick(results[active] ?? results[0]);
          return;
        }
      }
      if (open && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setDismissedAt(token!.start);
        return;
      }
      // Backspace at the very start drops the chip.
      if (
        e.key === "Backspace" &&
        skill &&
        e.currentTarget.selectionStart === 0 &&
        e.currentTarget.selectionEnd === 0
      ) {
        e.preventDefault();
        onSkillChange(null);
        return;
      }
      onKeyDown?.(e);
    };

    const resolvedPlaceholder =
      skill && !value
        ? skill.argument_hint || "Add instructions for this skill (optional)…"
        : placeholder;

    let menu: ReactNode = null;
    if (open) {
      menu = (
        <div
          role="listbox"
          style={{ ["--pop-from" as string]: placeAbove ? "4px" : "-4px" }}
          className={`animate-pop absolute left-0 right-0 z-40 overflow-hidden rounded-xl border border-zinc-700/80 bg-zinc-900/95 shadow-2xl shadow-black/60 ring-1 ring-black/40 backdrop-blur-md ${
            placeAbove ? "bottom-full mb-2" : "top-full mt-2"
          }`}
        >
          <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
            <span className="flex items-center gap-1.5">
              <Sparkles className="h-3 w-3 text-indigo-400" />
              Skills
              {token?.query && (
                <span className="normal-case tracking-normal text-zinc-400">
                  matching “{token.query}”
                </span>
              )}
            </span>
            <span className="tabular-nums normal-case tracking-normal">{results.length}</span>
          </div>
          <div ref={listRef} className="max-h-72 overflow-y-auto overscroll-contain p-1.5">
            {results.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-zinc-500">
                No skill matches “/{token?.query}”
              </div>
            ) : (
              results.map((s, idx) => {
                const look = skillLook(s.category);
                const Icon = look.icon;
                const isActive = idx === active;
                return (
                  <button
                    key={s.id}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    data-idx={idx}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseMove={() => !isActive && setActive(idx)}
                    onClick={() => pick(s)}
                    className={`group flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left font-sans transition-colors ${
                      isActive ? "bg-zinc-800/90" : "hover:bg-zinc-800/50"
                    }`}
                  >
                    <span
                      className={`mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-md ring-1 ${look.tile}`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate font-mono text-xs text-zinc-100">
                          <span className="text-zinc-500">/{s.namespace}:</span>
                          <Highlight text={s.name} query={token?.query ?? ""} />
                        </span>
                        <span className="hidden shrink-0 rounded border border-zinc-700/80 px-1 py-px text-[10px] text-zinc-500 sm:inline">
                          {s.category}
                        </span>
                      </span>
                      <span
                        className={`mt-0.5 text-[11px] leading-4 text-zinc-400 ${
                          isActive ? "line-clamp-2" : "line-clamp-1"
                        }`}
                      >
                        {s.description}
                      </span>
                      {isActive && s.argument_hint && (
                        <span className="mt-1 block truncate font-mono text-[10px] text-zinc-500">
                          {s.argument_hint}
                        </span>
                      )}
                    </span>
                    {isActive && (
                      <CornerDownLeft className="mt-1 h-3.5 w-3.5 shrink-0 text-zinc-500" />
                    )}
                  </button>
                );
              })
            )}
          </div>
          <div className="hidden items-center gap-3 border-t border-zinc-800 px-3 py-1.5 text-[10px] text-zinc-500 sm:flex">
            <Kbd>↑↓</Kbd> navigate <Kbd>↵</Kbd> or <Kbd>Tab</Kbd> select <Kbd>Esc</Kbd> close
          </div>
        </div>
      );
    }

    return (
      <div ref={boxRef} className={`relative ${wrapperClassName}`}>
        <VoiceTextarea
          {...rest}
          ref={setRefs}
          wrapperClassName="h-full"
          value={value}
          onValueChange={onValueChange}
          onKeyDown={handleKeyDown}
          onSelect={syncToken}
          onClick={syncToken}
          onFocus={(e) => {
            syncToken();
            rest.onFocus?.(e);
          }}
          onBlur={(e) => {
            setToken(null);
            rest.onBlur?.(e);
          }}
          disabled={disabled}
          placeholder={resolvedPlaceholder}
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          style={{ ...style, textIndent: chipBox.indent || undefined }}
          textareaOverlay={
            skill ? (
              <div
                ref={chipRef}
                className="pointer-events-auto absolute z-10"
                style={{ top: chipBox.top, left: chipBox.left, visibility: chipBox.indent ? "visible" : "hidden" }}
              >
                <SkillChip skill={skill} onRemove={disabled ? undefined : removeSkill} />
              </div>
            ) : null
          }
        />
        {menu}
      </div>
    );
  }
);

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded border border-zinc-700 bg-zinc-800 px-1 font-sans text-[10px] text-zinc-400">
      {children}
    </kbd>
  );
}
