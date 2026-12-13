// @ui-tokens
import {
  cloneElement,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useDialogLayer } from "./Dialog";
import { isQuietFocus } from "./focusQuiet";

export const TOOLTIP_DELAY_MS = 400;
export const LONG_PRESS_MS = 500;

/* Focus shows a tooltip only once the keyboard is in use: a dialog that moves focus to its Close
 * button on open (no key pressed yet) must not pop "Close", or the first Escape only dismisses it. */
let keyboardInUse = false;
if (typeof document !== "undefined") {
  document.addEventListener("keydown", () => (keyboardInUse = true), true);
  document.addEventListener("pointerdown", () => (keyboardInUse = false), true);
}

interface TriggerProps {
  onMouseEnter?: (e: React.MouseEvent) => void;
  onMouseLeave?: (e: React.MouseEvent) => void;
  onFocus?: (e: React.FocusEvent) => void;
  onBlur?: (e: React.FocusEvent) => void;
  onTouchStart?: (e: React.TouchEvent) => void;
  onTouchEnd?: (e: React.TouchEvent) => void;
  onTouchMove?: (e: React.TouchEvent) => void;
  "aria-describedby"?: string;
}

/** Keyboard focus only: a dialog focusing its close button after a click shows no tooltip. */
function focusVisible(el: Element): boolean {
  try {
    return el.matches(":focus-visible");
  } catch {
    return true;
  }
}

export interface TooltipProps {
  content: ReactNode;
  /** One element that accepts the trigger handlers (a button, `<time>`, …). */
  children: ReactElement<TriggerProps>;
  /**
   * Set aria-describedby on the trigger. Off when the content is already the
   * trigger's name (IconButton's label), so screen readers do not hear it twice.
   */
  describe?: boolean;
}

/**
 * Hover or focus shows it after a short delay on desktop; a long-press shows it on
 * touch. Escape dismisses it without closing a dialog beneath (it is a layer).
 */
export function Tooltip({ content, children, describe = true }: TooltipProps) {
  const id = useId();
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const triggerEl = useRef<Element | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const visible = pos !== null;

  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const hide = useCallback(() => {
    clear();
    setPos(null);
  }, []);
  const show = (el: Element) => {
    const r = el.getBoundingClientRect();
    setPos({ top: r.top, left: r.left + r.width / 2 });
  };
  const schedule = (el: Element, ms: number) => {
    clear();
    triggerEl.current = el;
    timer.current = setTimeout(() => show(el), ms);
  };

  useDialogLayer(visible, { onEscape: hide, modal: false });
  useEffect(() => clear, []);
  // Shown by a long-press: the next touch elsewhere hides it.
  useEffect(() => {
    if (!visible) return;
    const onTouch = (e: TouchEvent) => {
      if (!(e.target instanceof Node) || !triggerEl.current?.contains(e.target)) hide();
    };
    document.addEventListener("touchstart", onTouch, true);
    return () => document.removeEventListener("touchstart", onTouch, true);
  }, [visible, hide]);
  // Browsers emulate mouseenter after a tap; only a long-press shows it on touch.
  const lastTouch = useRef(0);

  const p = children.props;
  const trigger = cloneElement(children, {
    "aria-describedby": describe && visible ? [p["aria-describedby"], id].filter(Boolean).join(" ") : p["aria-describedby"],
    onMouseEnter: (e: React.MouseEvent) => {
      p.onMouseEnter?.(e);
      if (Date.now() - lastTouch.current > 1000) schedule(e.currentTarget, TOOLTIP_DELAY_MS);
    },
    onMouseLeave: (e: React.MouseEvent) => {
      p.onMouseLeave?.(e);
      hide();
    },
    onFocus: (e: React.FocusEvent) => {
      p.onFocus?.(e);
      if (keyboardInUse && !isQuietFocus() && Date.now() - lastTouch.current > 1000 && focusVisible(e.currentTarget)) {
        schedule(e.currentTarget, TOOLTIP_DELAY_MS);
      }
    },
    onBlur: (e: React.FocusEvent) => {
      p.onBlur?.(e);
      hide();
    },
    onTouchStart: (e: React.TouchEvent) => {
      p.onTouchStart?.(e);
      lastTouch.current = Date.now();
      schedule(e.currentTarget, LONG_PRESS_MS);
    },
    onTouchEnd: (e: React.TouchEvent) => {
      p.onTouchEnd?.(e);
      // A long-press keeps it up until the next touch elsewhere; a tap cancels.
      if (!visible) clear();
    },
    onTouchMove: (e: React.TouchEvent) => {
      p.onTouchMove?.(e);
      clear();
    },
  });

  return (
    <>
      {trigger}
      {visible &&
        createPortal(
          <div
            id={id}
            role="tooltip"
            data-layer-popover=""
            style={{ top: pos.top, left: pos.left }}
            className="pointer-events-none fixed z-[1100] max-w-xs -translate-x-1/2 -translate-y-full -mt-1.5 rounded-md border border-line bg-raised px-2 py-1 text-caption text-fg shadow-lg"
          >
            {content}
          </div>,
          document.body,
        )}
    </>
  );
}
