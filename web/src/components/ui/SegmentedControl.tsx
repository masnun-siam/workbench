// @ui-tokens
import { useRef } from "react";
import { Check } from "lucide-react";

export interface SegmentOption {
  value: string;
  label: string;
  /** Shown after the label in lighter tabular figures, e.g. a list count. */
  count?: string;
}

interface Common {
  options: SegmentOption[];
  /** Accessible name of the group. */
  label: string;
  className?: string;
  disabled?: boolean;
  /** Fill the parent's width proportionally to each segment's label, each on one line. */
  stretch?: boolean;
  /** Omit the leading check icon on the selected segment (useful in dense filter bars). */
  hideCheck?: boolean;
}

export type SegmentedControlProps =
  | (Common & { mode?: "single"; value: string; onChange: (value: string) => void })
  | (Common & { mode: "toggle"; values: string[]; onChange: (values: string[]) => void });

const segment = (selected: boolean, stretch?: boolean, hideCheck?: boolean) =>
  `inline-flex h-full items-center justify-center gap-1 whitespace-nowrap rounded-md text-caption transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
    stretch ? "flex-auto px-2" : "min-w-7 px-2.5"
  } ${
    selected
      ? `bg-surface text-fg shadow-sm ring-1 ring-line ${hideCheck ? "font-semibold" : "font-medium"}`
      : "font-medium text-fg-muted hover:text-fg"
  }`;

function SegmentLabel({ option }: { option: SegmentOption }) {
  return (
    <>
      {option.label}
      {option.count != null && <span className="font-normal tabular-nums text-fg-muted">{option.count}</span>}
    </>
  );
}

/**
 * Single choice as a radiogroup (arrows move and select) or independent toggles as
 * aria-pressed buttons (FR-16). The selected state is a tick and weight, not colour alone.
 */
export function SegmentedControl(props: SegmentedControlProps) {
  const { options, label, className = "", disabled, stretch, hideCheck } = props;
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  // The wrapper is the control: its border and padding sit inside the standard height.
  const wrap = `control ${stretch ? "flex w-full" : "inline-flex"} gap-0.5 rounded-lg border border-line bg-raised p-0.5 ${className}`;

  if (props.mode === "toggle") {
    const { values, onChange } = props;
    return (
      <div role="group" aria-label={label} className={wrap}>
        {options.map((o) => {
          const pressed = values.includes(o.value);
          return (
            <button
              key={o.value}
              type="button"
              aria-pressed={pressed}
              disabled={disabled}
              onClick={() => onChange(pressed ? values.filter((v) => v !== o.value) : [...values, o.value])}
              className={segment(pressed, stretch, hideCheck)}
            >
              {pressed && !hideCheck && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden />}
              <SegmentLabel option={o} />
            </button>
          );
        })}
      </div>
    );
  }

  const { value, onChange } = props;
  const index = Math.max(0, options.findIndex((o) => o.value === value));
  const move = (to: number) => {
    const i = (to + options.length) % options.length;
    onChange(options[i].value);
    refs.current[i]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} className={wrap}>
      {options.map((o, i) => {
        const selected = i === index && o.value === value;
        return (
          <button
            key={o.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={i === index ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight" || e.key === "ArrowDown") {
                e.preventDefault();
                move(i + 1);
              } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
                e.preventDefault();
                move(i - 1);
              }
            }}
            className={segment(selected, stretch, hideCheck)}
          >
            {selected && !hideCheck && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden />}
            <SegmentLabel option={o} />
          </button>
        );
      })}
    </div>
  );
}
