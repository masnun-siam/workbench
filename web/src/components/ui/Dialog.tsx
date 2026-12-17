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
import { focusQuietly } from "./focusQuiet";

/* ---------- Layer stack (FR-7: Escape closes only the innermost layer) ---------- */

interface Layer {
  onEscape: () => void;
  modal: boolean;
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
 * Registers an open overlay in the Escape order; `isTop` is true only for the
 * innermost open layer. The hook itself never sets inert or traps focus: `Dialog`
 * does both for its own (modal) layer. Popovers, menus and tooltips pass
 * `modal: false` to say so; the flag is part of the contract (epic #1 D20) and
 * is kept on the layer for readers of the stack.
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
    const l: Layer = { onEscape: () => onEscape.current(), modal: opts.modal ?? true };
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

/** True while any layer (dialog, popover, menu, tooltip) wants Escape. */
export function isAnyLayerOpen(): boolean {
  return stack.length > 0;
}

/** Non-hook form of `useAnyModalOpen`, for event handlers (lib/shortcuts). */
export function isAnyModalOpen(): boolean {
  return stack.some((l) => l.modal);
}

/** True while any modal layer (a `Dialog`) is open. Non-modal popovers don't count. */
export function useAnyModalOpen(): boolean {
  return useSyncExternalStore(subscribeStack, () => stack.some((l) => l.modal));
}

/* ---------- Dialog ---------- */

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';
const FIELD = 'input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [contenteditable="true"]';

/**
 * Focus return that survives a disabled opener (a launch button is disabled while its request runs):
 * park focus on the nearest region so it is not lost to <body>, then move it to the opener once it
 * is enabled again, unless the user has moved focus elsewhere meanwhile.
 */
function restoreFocus(opener: HTMLElement) {
  opener.focus();
  if (document.activeElement === opener) return;
  const host = opener.closest<HTMLElement>("main, [data-tab-panel]");
  if (host) {
    if (!host.hasAttribute("tabindex")) host.setAttribute("tabindex", "-1");
    host.focus({ preventScroll: true });
  }
  const parked = document.activeElement;
  const observer = new MutationObserver(() => {
    if (!opener.isConnected) return observer.disconnect();
    if (opener.matches(":disabled") || (document.activeElement !== parked && document.activeElement !== document.body)) {
      if (document.activeElement !== parked && document.activeElement !== document.body) observer.disconnect();
      return;
    }
    opener.focus();
    observer.disconnect();
  });
  observer.observe(opener, { attributes: true, attributeFilter: ["disabled", "aria-disabled"] });
  setTimeout(() => observer.disconnect(), 15000);
}

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.closest("[inert]"));
}

/** Elements that stay usable under a modal: toasts and portaled non-modal popovers. */
const KEEP_LIVE = "[data-toast-region], [data-layer-popover]";

// How many open dialogs hold each element inert, so closing an outer dialog while an
// inner one is still open does not wake the page under the inner one.
const inertHolds = new Map<Element, number>();

function inertBackground(wrapper: HTMLElement | null): Element[] {
  const held: Element[] = [];
  for (const el of Array.from(document.body.children)) {
    if (el === wrapper || el.matches(KEEP_LIVE) || el.tagName === "SCRIPT" || el.tagName === "STYLE") continue;
    const holds = inertHolds.get(el) ?? 0;
    // Inert for a reason of its own (not one of ours): leave it alone.
    if (holds === 0 && el.hasAttribute("inert")) continue;
    inertHolds.set(el, holds + 1);
    el.setAttribute("inert", "");
    held.push(el);
  }
  return held;
}

function releaseInert(held: Element[]) {
  for (const el of held) {
    const holds = (inertHolds.get(el) ?? 1) - 1;
    if (holds > 0) {
      inertHolds.set(el, holds);
    } else {
      inertHolds.delete(el);
      el.removeAttribute("inert");
    }
  }
}

export type DialogVariant = "modal" | "drawer" | "sheet" | "spotlight";

const WRAPPER: Record<DialogVariant, string> = {
  modal: "fixed inset-0 z-50 flex items-end justify-center bg-black/70 animate-fade sm:items-center sm:p-4",
  sheet: "fixed inset-0 z-50 flex items-end justify-center bg-black/70 animate-fade sm:items-center sm:p-4",
  drawer: "fixed inset-0 z-50 flex justify-end bg-black/70 animate-fade",
  spotlight:
    "fixed inset-0 z-50 flex items-start justify-center bg-black/60 backdrop-blur-sm animate-fade p-2 pt-safe sm:p-4 sm:pt-[11vh]",
};

const PANEL: Record<DialogVariant, string> = {
  modal:
    "flex max-h-[90dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-line bg-raised text-fg shadow-2xl sm:max-w-lg sm:rounded-xl",
  sheet:
    "flex max-h-[90dvh] w-full animate-sheet flex-col overflow-hidden rounded-t-2xl border border-line bg-raised text-fg shadow-2xl sm:max-w-lg sm:rounded-xl",
  drawer: "flex h-full w-full max-w-md flex-col overflow-hidden border-l border-line bg-raised text-fg shadow-2xl",
  spotlight:
    "animate-pop flex w-full flex-col overflow-visible rounded-2xl border border-line bg-raised text-fg shadow-2xl shadow-black/60 ring-1 ring-accent/20 sm:max-w-2xl",
};

const DRAWER_LEFT_WRAPPER = "fixed inset-0 z-50 flex justify-start bg-black/70 animate-fade";
const DRAWER_LEFT_PANEL =
  "flex h-full w-full max-w-xs flex-col overflow-hidden border-r border-line bg-raised text-fg shadow-2xl";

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
  /** Which edge a `drawer` opens from. Default right. */
  side?: "left" | "right";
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
  side = "right",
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
    const inerted = inertBackground(wrapper);
    const panel = panelRef.current;
    const target =
      initialFocusRef?.current ??
      panel?.querySelector<HTMLElement>(`[data-dialog-body] :is(${FIELD})`) ??
      closeRef.current ??
      panel;
    focusQuietly(target);
    return () => {
      releaseInert(inerted);
      if (opener && opener.isConnected) restoreFocus(opener);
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
      className={variant === "drawer" && side === "left" ? DRAWER_LEFT_WRAPPER : WRAPPER[variant]}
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
        className={`${variant === "drawer" && side === "left" ? DRAWER_LEFT_PANEL : PANEL[variant]} outline-none ${className}`}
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
        <div
          data-dialog-body=""
          className={
            variant === "spotlight"
              ? "relative min-h-0 flex-1 overflow-visible"
              : "relative min-h-0 flex-1 overflow-y-auto overscroll-contain"
          }
        >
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
