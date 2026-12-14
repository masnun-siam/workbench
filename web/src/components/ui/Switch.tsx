// @ui-tokens
import { useId } from "react";

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Visible label next to the switch; also its accessible name. */
  label: string;
  /** Visually hide the label (it stays the accessible name). */
  hideLabel?: boolean;
  description?: string;
  disabled?: boolean;
  className?: string;
}

/** On/off control (FR-15): role="switch", Space and Enter toggle, 44px hit area on touch. */
export function Switch({ checked, onChange, label, hideLabel, description, disabled, className = "" }: SwitchProps) {
  const labelId = useId();
  const descId = useId();
  const toggle = () => {
    if (!disabled) onChange(!checked);
  };
  return (
    <div className={`relative flex items-center gap-3 ${className}`}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        aria-describedby={description ? descId : undefined}
        disabled={disabled}
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            toggle();
          }
        }}
        onKeyUp={(e) => {
          // Space would also click on key up; it already toggled on key down.
          if (e.key === " ") e.preventDefault();
        }}
        className="hit-target inline-flex shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-50"
      >
        <span
          aria-hidden
          className={`relative inline-flex h-5 w-9 items-center rounded-full border-2 transition-colors ${
            checked ? "border-accent bg-accent" : "border-fg-muted bg-transparent"
          }`}
        >
          <span
            className={`inline-block h-3 w-3 rounded-full transition-transform ${
              checked ? "translate-x-[18px] bg-surface" : "translate-x-0.5 bg-fg-muted"
            }`}
          />
        </span>
      </button>
      <span className={`min-w-0 ${hideLabel ? "sr-only" : ""}`}>
        <span id={labelId} className="block text-body text-fg">
          {label}
        </span>
        {description && (
          <span id={descId} className="block text-caption text-fg-muted">
            {description}
          </span>
        )}
      </span>
    </div>
  );
}
