// @ui-tokens
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Tooltip } from "./Tooltip";

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label" | "children"> {
  /** Required: becomes the accessible name and the tooltip. */
  label: string;
  /** The icon; mark it aria-hidden. */
  children: ReactNode;
  tone?: "default" | "danger";
}

/** Icon-only button: 32×32 on desktop, 44×44 on phones and touch (hit-target). */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, children, tone = "default", className = "", type = "button", ...rest },
  ref,
) {
  const toneCls =
    tone === "danger" ? "text-danger hover:bg-danger/10" : "text-fg-muted hover:bg-line hover:text-fg";
  return (
    <Tooltip content={label} describe={false}>
      <button
        ref={ref}
        type={type}
        aria-label={label}
        className={`hit-target inline-flex shrink-0 items-center justify-center rounded-md transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${toneCls} ${className}`}
        {...rest}
      >
        {children}
      </button>
    </Tooltip>
  );
});
