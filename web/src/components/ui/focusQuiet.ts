// @ui-tokens
/**
 * Focus moved by a layer on open (a dialog's initial focus) must not pop the target's tooltip:
 * the tooltip is itself an Escape layer, so the first Escape would only dismiss it.
 */
let quiet = false;

export function focusQuietly(el: HTMLElement | null | undefined) {
  quiet = true;
  try {
    el?.focus();
  } finally {
    quiet = false;
  }
}

export function isQuietFocus() {
  return quiet;
}
