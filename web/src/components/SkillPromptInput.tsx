// @ui-tokens
import { Tooltip } from "./ui/Tooltip";
import { useDialogLayer } from "./ui/Dialog";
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
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  BarChart3,
  BookOpen,
  CornerDownLeft,
  DoorOpen,
  FileText,
  Folder,
  Megaphone,
  Rocket,
  ShieldCheck,
  Sparkles,
  TerminalSquare,
  X,
  type LucideIcon,
} from "lucide-react";
import { api } from "../api";
import type { MentionFile, SkillSummary } from "../types";
import { mentionTokenAt } from "../lib/mentions";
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
    tile: "bg-accent/15 text-accent ring-accent/25",
    chip: "border-accent/40 bg-accent/15 text-fg",
  },
  "Review & QA": {
    icon: ShieldCheck,
    tile: "bg-success/15 text-success ring-success/25",
    chip: "border-success/40 bg-success/15 text-fg",
  },
  "Release & Comms": {
    icon: Megaphone,
    tile: "bg-warning/15 text-warning ring-warning/25",
    chip: "border-warning/40 bg-warning/15 text-fg",
  },
  "Reporting & Reconcile": {
    icon: BarChart3,
    tile: "bg-line text-fg ring-fg-muted/25",
    chip: "border-fg-muted/40 bg-line text-fg",
  },
  "Claude Commands": {
    icon: TerminalSquare,
    tile: "bg-accent/10 text-fg ring-accent/20",
    chip: "border-accent/30 bg-accent/10 text-fg",
  },
  "Knowledge & Tasks": {
    icon: BookOpen,
    tile: "bg-danger/15 text-danger ring-danger/25",
    chip: "border-danger/40 bg-danger/15 text-fg",
  },
};

const DEFAULT_LOOK: SkillLook = {
  icon: Sparkles,
  tile: "bg-raised text-fg-muted ring-line",
  chip: "border-line bg-raised text-fg",
};

export function skillLook(category: string): SkillLook {
  return LOOKS[category] ?? DEFAULT_LOOK;
}

/** What the command shows before the name: `/blubird:` for `/blubird:implement-issue`, `/` for `/release-note`. */
export function commandPrefix(skill: Pick<SkillSummary, "command" | "name">): string {
  return skill.command.endsWith(skill.name)
    ? skill.command.slice(0, skill.command.length - skill.name.length)
    : "/";
}

function firstSentence(text: string): string {
  const m = /^.*?[.!?](?=\s|$)/s.exec(text.trim());
  return m ? m[0] : text;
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
      <mark className="rounded-sm bg-accent/25 px-px text-fg">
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
    <Tooltip content={`${skill.command}\n\n${skill.description}`}>
    <span
      className={`animate-pop inline-flex max-w-[16rem] items-center gap-1 rounded-md border font-sans font-medium shadow-sm shadow-black/30 ${look.chip} ${
        size === "xs" ? "h-5 pl-1 pr-0.5 text-caption" : "h-6 pl-1.5 pr-1 text-caption"
      }`}
    >
      <Icon className={size === "xs" ? "h-3 w-3 shrink-0" : "h-3.5 w-3.5 shrink-0"} />
      <span className="truncate">
        <span className="opacity-60">{commandPrefix(skill).slice(1)}</span>
        {skill.name}
      </span>
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${skill.command}`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onRemove}
          className="ml-0.5 grid h-4 w-4 shrink-0 place-items-center rounded opacity-60 transition hover:bg-line hover:opacity-100"
        >
          <X className="h-3 w-3" />
        </button>
      )}
    </span>
    </Tooltip>
  );
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

export interface MentionScope {
  /** Search this run's working folder. */
  runId?: string;
  /** Else this project's folder; with neither, the menu offers only `@frontdoor`. */
  projectId?: string | null;
}

export interface SkillPromptInputProps extends VoiceTextareaProps {
  skill: SkillSummary | null;
  onSkillChange: (skill: SkillSummary | null) => void;
  /** Turns on the `@` menu: `@frontdoor` plus files and folders of this scope. */
  mentionScope?: MentionScope | null;
}

type MentionItem = { kind: "frontdoor" } | { kind: "file" | "dir"; path: string };

const FRONTDOOR_ITEM: MentionItem = { kind: "frontdoor" };

function mentionKey(m: MentionItem) {
  return m.kind === "frontdoor" ? "@frontdoor" : `${m.kind}:${m.path}`;
}

/** `@frontdoor` stays first; it is hidden only when the query clearly names something else. */
function showFrontdoor(query: string) {
  const q = query.toLowerCase();
  return !q || "frontdoor".startsWith(q) || !q.includes("/");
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
      mentionScope,
      value,
      onValueChange,
      onKeyDown,
      placeholder,
      style,
      disabled,
      wrapperClassName = "",
      "aria-label": ariaLabel,
      "aria-labelledby": ariaLabelledBy,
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
    const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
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

    const slashOpen = !!token && token.start !== dismissedAt && !disabled && skills.length > 0;

    const mentionsOn = mentionScope != null;
    const scopeRun = mentionScope?.runId;
    const scopeProject = mentionScope?.projectId ?? null;
    const hasFolder = Boolean(scopeRun || scopeProject);
    const mentionActive = mentionsOn && !!mention && mention.start !== dismissedAt && !disabled;
    const { data: fileData, isFetching: filesLoading } = useQuery({
      queryKey: ["mention-files", scopeRun ?? null, scopeProject, mention?.query ?? ""],
      queryFn: ({ signal }) =>
        api.mentionFiles({ run_id: scopeRun, project_id: scopeProject }, mention?.query ?? "", signal),
      enabled: mentionActive && hasFolder,
      staleTime: 15_000,
      placeholderData: keepPreviousData,
    });
    const mentionResults = useMemo<MentionItem[]>(() => {
      if (!mentionActive || !mention) return [];
      const files: MentionItem[] = hasFolder
        ? (fileData?.files ?? []).map((f: MentionFile) => ({ kind: f.kind, path: f.path }))
        : [];
      return showFrontdoor(mention.query) ? [FRONTDOOR_ITEM, ...files] : files;
    }, [mentionActive, mention, hasFolder, fileData]);

    const open = slashOpen || mentionActive;
    const itemCount = slashOpen ? results.length : mentionResults.length;

    // Register the open / or @ menu on Dialog's Escape layer stack so pressing Escape
    // inside a modal closes the autocomplete menu first instead of dismissing the modal.
    useDialogLayer(open, {
      modal: false,
      onEscape: () => {
        if (slashOpen && token) setDismissedAt(token.start);
        else if (mention) setDismissedAt(mention.start);
      },
    });

    const syncToken = useCallback(() => {
      const el = taRef.current;
      if (!el) return;
      const caret = el.selectionStart ?? el.value.length;
      const t = slashTokenAt(el.value, caret);
      setToken((prev) =>
        prev?.start === t?.start && prev?.query === t?.query ? prev : t
      );
      const m = mentionsOn ? mentionTokenAt(el.value, caret) : null;
      setMention((prev) => (prev?.start === m?.start && prev?.query === m?.query ? prev : m));
    }, [mentionsOn]);

    useEffect(() => {
      syncToken();
    }, [value, syncToken]);

    // `@frontdoor` stays pinned first, but a query naming something else highlights the first file.
    const mentionQuery = mention?.query ?? "";
    const firstFileActive =
      !!mentionQuery && !"frontdoor".startsWith(mentionQuery.toLowerCase()) && mentionResults.length > 1;
    useEffect(() => setActive(firstFileActive ? 1 : 0), [token?.query, mentionQuery, firstFileActive]);
    useEffect(() => {
      if (!token && !mention) setDismissedAt(null);
    }, [token, mention]);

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

    const pickMention = (m: MentionItem) => {
      if (!mention) return;
      const el = taRef.current;
      const caret = el?.selectionStart ?? value.length;
      const insert = m.kind === "frontdoor" ? "@frontdoor" : m.kind === "dir" ? `@${m.path}/` : `@${m.path}`;
      const after = value.slice(caret);
      const sep = after.startsWith(" ") ? "" : " ";
      const next = value.slice(0, mention.start) + insert + sep + after;
      const pos = mention.start + insert.length + sep.length;
      onValueChange(next);
      setMention(null);
      requestAnimationFrame(() => {
        const t = taRef.current;
        if (!t) return;
        t.focus();
        t.setSelectionRange(pos, pos);
      });
    };

    const removeSkill = () => {
      onSkillChange(null);
      taRef.current?.focus();
    };

    const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (open && itemCount > 0 && !e.nativeEvent.isComposing) {
        if (e.key === "ArrowDown" || (e.key === "n" && e.ctrlKey)) {
          e.preventDefault();
          setActive((i) => (i + 1) % itemCount);
          return;
        }
        if (e.key === "ArrowUp" || (e.key === "p" && e.ctrlKey)) {
          e.preventDefault();
          setActive((i) => (i - 1 + itemCount) % itemCount);
          return;
        }
        if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
          e.preventDefault();
          if (slashOpen) pick(results[active] ?? results[0]);
          else pickMention(mentionResults[active] ?? mentionResults[0]);
          return;
        }
      }
      // Skill picker open with no match: Enter does nothing (FR-17); Esc dismisses it, then Enter sends.
      // An @ menu with no match lets Enter send (an @word need not be a file).
      if (slashOpen && results.length === 0 && e.key === "Enter" && !e.nativeEvent.isComposing) {
        e.preventDefault();
        return;
      }
      if (open && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setDismissedAt(slashOpen ? token!.start : mention!.start);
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
    if (mentionActive && !slashOpen) {
      const q = mention?.query ?? "";
      menu = (
        <div
          role="listbox"
          aria-label="Mentions"
          style={{ ["--pop-from" as string]: placeAbove ? "4px" : "-4px" }}
          className={`animate-pop absolute left-0 right-0 z-40 overflow-hidden rounded-xl border border-line bg-raised shadow-2xl shadow-black/60 ring-1 ring-black/40 backdrop-blur-md ${
            placeAbove ? "bottom-full mb-2" : "top-full mt-2"
          }`}
        >
          <div className="flex items-center justify-between border-b border-line px-3 py-2 text-caption font-medium text-fg-muted">
            <span className="flex items-center gap-1.5">
              <FileText className="h-3 w-3 text-accent" />
              Mention
              {q && <span className="text-fg-muted">matching “{q}”</span>}
            </span>
            {filesLoading && hasFolder && <span>Searching…</span>}
          </div>
          <div ref={listRef} className="max-h-72 overflow-y-auto overscroll-contain p-1.5">
            {mentionResults.length === 0 ? (
              <div className="px-3 py-6 text-center text-caption text-fg-muted">
                {filesLoading ? "Searching…" : "No file matches — Esc to close"}
              </div>
            ) : (
              mentionResults.map((m, idx) => {
                const isActive = idx === active;
                const Icon = m.kind === "frontdoor" ? DoorOpen : m.kind === "dir" ? Folder : FileText;
                const slash = m.kind === "frontdoor" ? -1 : m.path.lastIndexOf("/");
                const name = m.kind === "frontdoor" ? "frontdoor" : m.path.slice(slash + 1);
                const parent = m.kind === "frontdoor" ? "" : m.path.slice(0, slash + 1);
                return (
                  <button
                    key={mentionKey(m)}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    data-idx={idx}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseMove={() => !isActive && setActive(idx)}
                    onClick={() => pickMention(m)}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left font-sans transition-colors ${
                      isActive ? "bg-line" : "hover:bg-line/50"
                    }`}
                  >
                    <span
                      className={`grid h-6 w-6 shrink-0 place-items-center rounded-md ring-1 ${
                        m.kind === "frontdoor" ? "bg-accent/15 text-accent ring-accent/25" : "bg-surface text-fg-muted ring-line"
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-baseline gap-2">
                        <span className="shrink-0 font-mono text-caption text-fg">
                          <Highlight text={name + (m.kind === "dir" ? "/" : "")} query={q.toLowerCase().split("/").pop() ?? ""} />
                        </span>
                        <span className="truncate font-mono text-caption text-fg-muted">
                          {m.kind === "frontdoor" ? "Hand this message to the front door (not the agent)" : parent}
                        </span>
                      </span>
                    </span>
                    {isActive && <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-fg-muted" />}
                  </button>
                );
              })
            )}
          </div>
          <div className="hidden items-center gap-3 border-t border-line px-3 py-1.5 text-caption text-fg-muted sm:flex">
            <Kbd>↑↓</Kbd> navigate <Kbd>↵</Kbd> or <Kbd>Tab</Kbd> insert <Kbd>Esc</Kbd> close
          </div>
        </div>
      );
    }
    if (slashOpen) {
      menu = (
        <div
          role="listbox"
          aria-label="Skills"
          style={{ ["--pop-from" as string]: placeAbove ? "4px" : "-4px" }}
          className={`animate-pop absolute left-0 right-0 z-40 overflow-hidden rounded-xl border border-line bg-raised shadow-2xl shadow-black/60 ring-1 ring-black/40 backdrop-blur-md ${
            placeAbove ? "bottom-full mb-2" : "top-full mt-2"
          }`}
        >
          <div className="flex items-center justify-between border-b border-line px-3 py-2 text-caption font-medium text-fg-muted">
            <span className="flex items-center gap-1.5">
              <Sparkles className="h-3 w-3 text-accent" />
              Skills
              {token?.query && (
                <span className="normal-case tracking-normal text-fg-muted">
                  matching “{token.query}”
                </span>
              )}
            </span>
            <span className="tabular-nums normal-case tracking-normal">{results.length}</span>
          </div>
          <div ref={listRef} className="max-h-72 overflow-y-auto overscroll-contain p-1.5">
            {results.length === 0 ? (
              <div className="px-3 py-6 text-center text-caption text-fg-muted">
                No skill matches — Esc to type plain text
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
                      isActive ? "bg-line" : "hover:bg-line/50"
                    }`}
                  >
                    <span
                      className={`mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-md ring-1 ${look.tile}`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        <span className="truncate font-mono text-caption text-fg">
                          <span className="text-fg-muted">{commandPrefix(s)}</span>
                          <Highlight text={s.name} query={token?.query ?? ""} />
                        </span>
                        <span className="hidden shrink-0 rounded border border-line px-1 py-px text-caption text-fg-muted sm:inline">
                          {s.category}
                        </span>
                      </span>
                      <span
                        className={`mt-0.5 text-caption leading-4 text-fg-muted ${
                          isActive ? "line-clamp-2" : "line-clamp-1"
                        }`}
                      >
                        {firstSentence(s.description)}
                      </span>
                      {isActive && s.argument_hint && (
                        <span className="mt-1 block truncate font-mono text-caption text-fg-muted">
                          {s.argument_hint}
                        </span>
                      )}
                    </span>
                    {isActive && (
                      <CornerDownLeft className="mt-1 h-3.5 w-3.5 shrink-0 text-fg-muted" />
                    )}
                  </button>
                );
              })
            )}
          </div>
          <div className="hidden items-center gap-3 border-t border-line px-3 py-1.5 text-caption text-fg-muted sm:flex">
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
            setMention(null);
            rest.onBlur?.(e);
          }}
          disabled={disabled}
          placeholder={resolvedPlaceholder}
          role="combobox"
          aria-label={ariaLabelledBy ? undefined : ariaLabel ?? "Prompt"}
          aria-labelledby={ariaLabelledBy}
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
    <kbd className="rounded border border-line bg-surface px-1 font-sans text-hint text-fg-muted">
      {children}
    </kbd>
  );
}
