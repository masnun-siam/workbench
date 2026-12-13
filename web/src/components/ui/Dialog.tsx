// @ui-tokens
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { IconButton } from "./IconButton";

/* ---------- Layer stack (FR-7: Escape closes only the innermost layer) ---------- */

interface Layer {
  onEscape: () => void;
}

const stack: Layer[] = [];
const stackListeners = new Set<() => void>();
let stackVersion = 0;

function notifyStack() {
  stackVersion++;
  stackListeners.forEach((l) => l());
}

// One capture-phase listener on document: it runs before any handler on the page,
// so unmigrated modals' own Escape handlers do not also fire while a layer is on top.
function onDocumentKeyDown(e: KeyboardEvent) {
  if (e.key !== "Escape" || e.isComposing) return;
  const top = stack[stack.length - 1];
  if (!top) return;
  e.preventDefault();
  e.stopPropagation();
  top.onEscape();
}

function push(layer: Layer) {
  if (stack.length === 0) document.addEventListener("keydown", onDocumentKeyDown, true);
  stack.push(layer);
  notifyStack();
}

function remove(layer: Layer) {
  const i = stack.indexOf(layer);
  if (i >= 0) stack.splice(i, 1);
  if (stack.length === 0) document.removeEventListener("keydown", onDocumentKeyDown, true);
  notifyStack();
}

function subscribeStack(l: () => void) {
  stackListeners.add(l);
  return () => stackListeners.delete(l);
}

/**
 * Registers an open overlay in the Escape order. `modal: false` (popovers, menus,
 * tooltips) takes part in the Escape order only; `Dialog` adds inert and the focus
 * trap for modal layers. `isTop` is true only for the innermost open layer.
 */
export function useDialogLayer(
  open: boolean,
  opts: { onEscape: () => void; modal?: boolean },
): { isTop: boolean } {
  const onEscape = useRef(opts.onEscape);
  onEscape.current = opts.onEscape;
  const layer = useRef<Layer | null>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const l: Layer = { onEscape: () => onEscape.current() };
    layer.current = l;
    push(l);
    return () => {
      layer.current = null;
      remove(l);
    };
  }, [open]);

  useSyncExternalStore(subscribeStack, () => stackVersion);
  return { isTop: open && layer.current !== null && stack[stack.length - 1] === layer.current };
}

/* ---------- Dialog ---------- */

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';
const FIELD = 'input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [contenteditable="true"]';

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.closest("[inert]"));
}

/** Elements that stay usable under a modal: toasts and portaled non-modal popovers. */
const KEEP_LIVE = "[data-toast-region], [data-layer-popover]";

export type DialogVariant = "modal" | "drawer" | "sheet";

const WRAPPER: Record<DialogVariant, string> = {
  modal: "fixed inset-0 z-50 flex items-end justify-center bg-black/70 animate-fade sm:items-center sm:p-4",
  sheet: "fixed inset-0 z-50 flex items-end justify-center bg-black/70 animate-fade sm:items-center sm:p-4",
  drawer: "fixed inset-0 z-50 flex justify-end bg-black/70 animate-fade",
};

const PANEL: Record<DialogVariant, string> = {
  modal:
    "flex max-h-[90dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-line bg-raised text-fg shadow-2xl sm:max-w-lg sm:rounded-xl",
  sheet:
    "flex max-h-[90dvh] w-full animate-sheet flex-col overflow-hidden rounded-t-2xl border border-line bg-raised text-fg shadow-2xl sm:max-w-lg sm:rounded-xl",
  drawer: "flex h-full w-full max-w-md flex-col overflow-hidden border-l border-line bg-raised text-fg shadow-2xl",
};

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  /** Accessible name; shown as the heading unless `hideHeader`. */
  label: string;
  /** No visible header (and no close button): the name is set with aria-label. */
  hideHeader?: boolean;
  variant?: DialogVariant;
  /** Element to focus on open; otherwise the first field, otherwise the close button. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** When this changes after open (the view behind it changed), the dialog closes (C-49). */
  viewKey?: unknown;
  /** Primary actions; sticky at the bottom on phones for `variant="sheet"`. */
  footer?: ReactNode;
  /** Close on a press on the backdrop. Default true. */
  closeOnBackdrop?: boolean;
  className?: string;
  children?: ReactNode;
}

/**
 * Modal overlay (FR-7): focus moves in and is trapped, the rest of the app is
 * inert, Escape closes only the innermost layer, focus returns to the opener.
 */
export function Dialog({
  open,
  onClose,
  label,
  hideHeader,
  variant = "modal",
  initialFocusRef,
  viewKey,
  footer,
  closeOnBackdrop = true,
  className = "",
  children,
}: DialogProps) {
  const headingId = useId();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useDialogLayer(open, { onEscape: () => onCloseRef.current() });

  // Inert background, initial focus, and focus return on close.
  useLayoutEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const wrapper = wrapperRef.current;
    const inerted: Element[] = [];
    for (const el of Array.from(document.body.children)) {
      if (el === wrapper || el.matches(KEEP_LIVE) || el.hasAttribute("inert")) continue;
      if (el.tagName === "SCRIPT" || el.tagName === "STYLE") continue;
      el.setAttribute("inert", "");
      inerted.push(el);
    }
    const panel = panelRef.current;
    const target =
      initialFocusRef?.current ??
      panel?.querySelector<HTMLElement>(`[data-dialog-body] :is(${FIELD})`) ??
      closeRef.current ??
      panel;
    target?.focus();
    return () => {
      inerted.forEach((el) => el.removeAttribute("inert"));
      if (opener && opener.isConnected) opener.focus();
      else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    };
    // initialFocusRef is read once, on open, so it is not a dependency.
  }, [open]);

  // C-49: the view behind the dialog changed.
  const openedView = useRef<{ key: unknown } | null>(null);
  useEffect(() => {
    if (!open) {
      openedView.current = null;
      return;
    }
    if (openedView.current === null) openedView.current = { key: viewKey };
    else if (!Object.is(openedView.current.key, viewKey)) onCloseRef.current();
  }, [open, viewKey]);

  if (!open) return null;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "Tab" || !panelRef.current) return;
    const items = focusables(panelRef.current);
    if (items.length === 0) {
      e.preventDefault();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    const inside = active instanceof Node && panelRef.current.contains(active);
    if (e.shiftKey && (active === first || !inside)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !inside)) {
      e.preventDefault();
      first.focus();
    }
  };

  return createPortal(
    <div
      ref={wrapperRef}
      data-dialog-layer=""
      className={WRAPPER[variant]}
      onMouseDown={(e) => {
        if (closeOnBackdrop && e.target === e.currentTarget) onCloseRef.current();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={hideHeader ? undefined : headingId}
        aria-label={hideHeader ? label : undefined}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className={`${PANEL[variant]} outline-none ${className}`}
      >
        {!hideHeader && (
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-4 py-3">
            <h2 id={headingId} className="min-w-0 truncate text-body font-semibold text-fg">
              {label}
            </h2>
            <IconButton ref={closeRef} label="Close" onClick={() => onCloseRef.current()}>
              <X className="h-4 w-4" aria-hidden />
            </IconButton>
          </div>
        )}
        <div data-dialog-body="" className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {children}
        </div>
        {footer && (
          <div
            data-dialog-footer=""
            className={`flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line bg-raised px-4 py-3 ${
              variant === "sheet" ? "max-sm:sticky max-sm:bottom-0 max-sm:pb-sheet" : ""
            }`}
          >
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
