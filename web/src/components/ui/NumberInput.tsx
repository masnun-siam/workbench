// @ui-tokens
import { useEffect, useId, useState } from "react";
import { Field } from "./Field";

export interface NumberInputProps {
  label: string;
  value: number | null;
  onChange: (value: number | null) => void;
  min?: number;
  max?: number;
  /** Shown after the value, e.g. "min" or "MB". */
  unit?: string;
  /** Allow a decimal point (inputMode="decimal"). */
  decimal?: boolean;
  help?: string;
  error?: string | null;
  required?: boolean;
  disabled?: boolean;
  className?: string;
}

function clamp(n: number, min?: number, max?: number) {
  if (min !== undefined && n < min) return min;
  if (max !== undefined && n > max) return max;
  return n;
}

/** A numeric text field (FR-16): no native spinner, unit after the value, clamps on blur. */
export function NumberInput({
  label,
  value,
  onChange,
  min,
  max,
  unit,
  decimal,
  help,
  error,
  required,
  disabled,
  className = "",
}: NumberInputProps) {
  const [draft, setDraft] = useState(value === null ? "" : String(value));
  useEffect(() => setDraft(value === null ? "" : String(value)), [value]);
  const allowNegative = min === undefined || min < 0;
  const pattern = new RegExp(`^${allowNegative ? "-?" : ""}\\d*${decimal ? "(\\.\\d*)?" : ""}$`);

  const commit = () => {
    if (draft === "" || draft === "-" || draft === ".") {
      setDraft(value === null ? "" : String(value));
      if (draft === "" && !required) onChange(null);
      return;
    }
    const n = clamp(Number(draft), min, max);
    setDraft(String(n));
    if (n !== value) onChange(n);
  };

  return (
    <Field label={label} help={help} error={error} required={required} className={className}>
      <InputWithUnit
        draft={draft}
        unit={unit}
        decimal={decimal}
        disabled={disabled}
        onDraft={(v) => {
          // Non-numeric keystrokes are ignored, not shown.
          if (pattern.test(v)) setDraft(v);
        }}
        onCommit={commit}
      />
    </Field>
  );
}

function InputWithUnit({
  draft,
  unit,
  decimal,
  disabled,
  onDraft,
  onCommit,
  ...aria
}: {
  draft: string;
  unit?: string;
  decimal?: boolean;
  disabled?: boolean;
  onDraft: (v: string) => void;
  onCommit: () => void;
  id?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  "aria-required"?: boolean;
}) {
  const unitId = useId();
  const describedBy = [aria["aria-describedby"], unit ? unitId : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className="control flex items-center gap-2 rounded-lg border border-line bg-surface px-3 focus-within:border-focus-quiet">
      <input
        {...aria}
        aria-describedby={describedBy}
        type="text"
        inputMode={decimal ? "decimal" : "numeric"}
        autoComplete="off"
        value={draft}
        disabled={disabled}
        onChange={(e) => onDraft(e.target.value)}
        onBlur={onCommit}
        onKeyDown={(e) => {
          if (e.key === "Enter") onCommit();
        }}
        className="h-full min-w-0 flex-1 bg-transparent text-body text-fg outline-none placeholder:text-fg-muted disabled:opacity-50"
      />
      {unit && (
        <span id={unitId} className="shrink-0 text-caption text-fg-muted">
          {unit}
        </span>
      )}
    </div>
  );
}
