export interface ChatLike {
  title?: string | null;
  created_at: string;
}

export const UNTITLED = "Untitled chat";
export const TITLE_MAX = 80;

/** A title that is really an error message ("HTTP 500 …", "Error: …") is not a title. */
const ERROR_TITLE = /^\s*(HTTP\s*\d{3}|Error)/i;

/** Display title: error strings and blanks become "Untitled chat"; a title cut at 80 characters gets an ellipsis. */
export function chatTitle(chat: { title?: string | null }): string {
  const t = (chat.title ?? "").trim();
  if (!t || ERROR_TITLE.test(t)) return UNTITLED;
  return t.length >= TITLE_MAX ? `${t.slice(0, TITLE_MAX)}…` : t;
}

/** Case-insensitive match on the displayed title. */
export function searchChats<T extends { title?: string | null }>(chats: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return chats;
  return chats.filter((c) => chatTitle(c).toLowerCase().includes(q));
}

export type ChatGroupLabel = "Today" | "Yesterday" | "This week" | "Older";

const ORDER: ChatGroupLabel[] = ["Today", "Yesterday", "This week", "Older"];

/** Local calendar days: today, yesterday, the 5 days before that (this week), then older. Empty groups are dropped; input order is kept. */
export function groupChats<T extends ChatLike>(chats: T[], now: Date): { label: ChatGroupLabel; chats: T[] }[] {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = (n: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - n).getTime();
  const buckets = new Map<ChatGroupLabel, T[]>(ORDER.map((l) => [l, []]));
  for (const c of chats) {
    const t = new Date(c.created_at).getTime();
    let label: ChatGroupLabel = "Older";
    if (!Number.isNaN(t)) {
      if (t >= startOfToday) label = "Today";
      else if (t >= day(1)) label = "Yesterday";
      else if (t >= day(6)) label = "This week";
    }
    buckets.get(label)!.push(c);
  }
  return ORDER.filter((l) => buckets.get(l)!.length > 0).map((label) => ({ label, chats: buckets.get(label)! }));
}
