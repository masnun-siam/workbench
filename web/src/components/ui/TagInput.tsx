// @ui-tokens
import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { X } from "lucide-react";

export interface TagInputProps {
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  /** Hard cap; shows an "n / max" counter and blocks adding past it. */
  max?: number;
  mono?: boolean;
  /** Set by `Field`. */
  id?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}

/** Split pasted or typed text into terms: commas and newlines separate, spaces stay inside a term. */
export function splitTerms(text: string): string[] {
  return text
    .split(/[,\n\r]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/** Chips with a × each. Enter or comma adds the typed term, paste splits, Backspace on empty removes the last. */
export function TagInput({
  value,
  onChange,
  placeholder,
  max,
  mono = false,
  id,
  "aria-describedby": describedBy,
  "aria-invalid": invalid,
}: TagInputProps) {
  const [draft, setDraft] = useState("");
  const [flash, setFlash] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const full = max !== undefined && value.length >= max;

  useEffect(() => {
    if (flash === null) return;
    const t = window.setTimeout(() => setFlash(null), 900);
    return () => window.clearTimeout(t);
  }, [flash]);

  /** Adds new terms, skipping case-insensitive duplicates; flashes the first duplicate. Returns true if anything was handled. */
  const add = (terms: string[]) => {
    if (terms.length === 0) return false;
    const next = [...value];
    let dupe: number | null = null;
    for (const term of terms) {
      const at = next.findIndex((t) => t.toLowerCase() === term.toLowerCase());
      if (at !== -1) {
        dupe ??= at;
        continue;
      }
      if (max !== undefined && next.length >= max) break;
      next.push(term);
    }
    if (next.length !== value.length) onChange(next);
    if (dupe !== null) setFlash(dupe);
    return true;
  };

  const commit = () => {
    if (add(splitTerms(draft))) setDraft("");
  };

  const remove = (index: number) => {
    onChange(value.filter((_, i) => i !== index));
    inputRef.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      commit();
    } else if (e.key === "Backspace" && draft === "" && value.length > 0) {
      e.preventDefault();
      onChange(value.slice(0, -1));
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text");
    if (!/[,\n\r]/.test(text)) return;
    e.preventDefault();
    add(splitTerms(draft + text));
    setDraft("");
  };

  return (
    <div
      className={`flex min-h-8 w-full cursor-text flex-wrap items-center gap-1.5 rounded-lg border bg-surface px-2 py-1.5 focus-within:border-accent ${
        invalid ? "border-danger" : "border-line"
      }`}
      onClick={(e) => {
        if (e.target === e.currentTarget) inputRef.current?.focus();
      }}
    >
      {value.map((term, i) => (
        <span
          key={term}
          className={`inline-flex max-w-full items-center gap-1 rounded-full border bg-raised py-0.5 pl-2.5 pr-1 text-caption text-fg transition-colors ${
            mono ? "font-mono" : ""
          } ${flash === i ? "border-accent bg-accent/15" : "border-line"}`}
        >
          <span className="truncate">{term}</span>
          <button
            type="button"
            aria-label={`Remove ${term}`}
            onClick={() => remove(i)}
            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-fg-muted hover:bg-line hover:text-fg"
          >
            <X className="h-3 w-3" aria-hidden />
          </button>
        </span>
      ))}
      <input
        ref={inputRef}
        id={id}
        type="text"
        value={draft}
        disabled={full}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onBlur={commit}
        placeholder={full ? `Limit of ${max} reached` : value.length === 0 ? placeholder : "Add another…"}
        aria-describedby={describedBy}
        aria-invalid={invalid}
        className={`min-w-32 flex-1 bg-transparent px-1 py-0.5 text-body text-fg outline-none placeholder:text-fg-muted disabled:cursor-not-allowed ${
          mono ? "font-mono" : ""
        }`}
      />
      {max !== undefined && (
        <span className="ml-auto shrink-0 px-1 text-caption tabular-nums text-fg-muted" aria-live="polite">
          {value.length} / {max}
        </span>
      )}
    </div>
  );
}
