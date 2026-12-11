/**
 * Tiny store for page-level selections (PR, note, …) that live in page-local state, so the
 * front-door chat can send them as context. Pages call `setPageContext`; the chat reads
 * `getPageContext`. Not reactive on purpose: it is only read when a message is sent.
 */
const ctx: Record<string, string | number | undefined> = {};

export function setPageContext(key: string, value: string | number | null | undefined) {
  if (value === null || value === undefined || value === "") delete ctx[key];
  else ctx[key] = value;
}

export function getPageContext(): Record<string, string | number | undefined> {
  return { ...ctx };
}
