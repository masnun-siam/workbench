/** `@` mentions in agent inputs: `@frontdoor` hand-offs and project file references. */

const TOKEN = /(^|\s)@([^\s@]+)/g;
/** Matches the server: `@frontdoor` not followed by a word character, `-` or `.`. */
const FRONTDOOR = /^frontdoor(?![\w.-])/i;

/** `@frontdoor` used as its own word (case-insensitive), as the server matches it. */
export function mentionsFrontdoor(text: string): boolean {
  for (const m of text.matchAll(TOKEN)) {
    if (FRONTDOOR.test(m[2])) return true;
  }
  return false;
}

/** Referenced paths in the text: every `@token` except `@frontdoor`, without a trailing slash. */
export function mentionedFiles(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(TOKEN)) {
    if (FRONTDOOR.test(m[2])) continue;
    const tok = m[2].replace(/[),.;:!?]+$/, "");
    if (!tok) continue;
    const path = tok.replace(/\/+$/, "");
    if (path && !out.includes(path)) out.push(path);
  }
  return out;
}

/** The `@query` token ending at the caret, if any. */
export function mentionTokenAt(value: string, caret: number): { start: number; query: string } | null {
  const before = value.slice(0, caret);
  const m = /(^|\s)@([^\s@]*)$/.exec(before);
  if (!m) return null;
  return { start: before.length - m[2].length - 1, query: m[2] };
}

const OPEN_CHAT_EVENT = "workbench:open-frontdoor-chat";

/** Opens the front-door panel on a given chat (App listens). */
export function openFrontdoorChat(chatId: string) {
  window.dispatchEvent(new CustomEvent<string>(OPEN_CHAT_EVENT, { detail: chatId }));
}

export function onOpenFrontdoorChat(cb: (chatId: string) => void): () => void {
  const handler = (e: Event) => cb((e as CustomEvent<string>).detail);
  window.addEventListener(OPEN_CHAT_EVENT, handler);
  return () => window.removeEventListener(OPEN_CHAT_EVENT, handler);
}
