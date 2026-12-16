// @ui-tokens
import { formatLongDate } from "./format";
import type { SlackSearchResult } from "../types";

const PLACEHOLDER = /\{\{\s*([\w.-]+)\s*\}\}/g;

/** Names of the `{{placeholders}}` still in `body`, first-seen order, no repeats; `{{date}}` is excluded (it fills itself). */
export function placeholdersIn(body: string): string[] {
  const seen: string[] = [];
  for (const m of body.matchAll(PLACEHOLDER)) {
    if (m[1] !== "date" && !seen.includes(m[1])) seen.push(m[1]);
  }
  return seen;
}

/** Replaces `{{date}}` with today as "13 December 2026" (the server's scheduler uses the same form). */
export function fillDate(body: string): string {
  return body.replace(/\{\{\s*date\s*\}\}/g, formatLongDate(new Date()));
}

const EMOJI: Record<string, string> = {
  white_check_mark: "✅",
  heavy_check_mark: "✔️",
  x: "❌",
  warning: "⚠️",
  rocket: "🚀",
  tada: "🎉",
  eyes: "👀",
  "+1": "👍",
  thumbsup: "👍",
  "-1": "👎",
  thumbsdown: "👎",
  fire: "🔥",
  bug: "🐛",
  memo: "📝",
  wave: "👋",
  pray: "🙏",
  raised_hands: "🙌",
  clap: "👏",
  muscle: "💪",
  smile: "😄",
  grin: "😁",
  joy: "😂",
  slightly_smiling_face: "🙂",
  thinking_face: "🤔",
  heart: "❤️",
  sparkles: "✨",
  star: "⭐",
  "100": "💯",
  bulb: "💡",
  memo_pad: "📝",
  calendar: "📅",
  hourglass: "⌛",
  construction: "🚧",
  zap: "⚡",
  lock: "🔒",
  link: "🔗",
  mag: "🔍",
  point_right: "👉",
  ok_hand: "👌",
  coffee: "☕",
  sunny: "☀️",
  checkered_flag: "🏁",
  package: "📦",
  gear: "⚙️",
  white_circle: "⚪",
  red_circle: "🔴",
  large_green_circle: "🟢",
};

/** The emoji for a `:shortcode:` (without colons), or undefined when unknown. */
export function emojiFor(shortcode: string): string | undefined {
  return EMOJI[shortcode.toLowerCase()];
}

/** "@Name" for a user id, from the cached directory; falls back to the id itself. */
export function mentionName(id: string, people?: SlackSearchResult[], inline?: string): string {
  const hit = people?.find((p) => p.kind === "person" && p.id === id);
  const raw = hit?.label ?? inline ?? id;
  return `@${raw.replace(/^@/, "")}`;
}

/** "@handle" for a user-group id (`<!subteam^S123>`), from the cached directory; falls back to the inline label, then "@group". */
export function groupName(id: string, people?: SlackSearchResult[], inline?: string): string {
  const hit = people?.find((p) => p.kind === "group" && p.id === id);
  const raw = hit?.label ?? inline ?? "group";
  return `@${raw.replace(/^@/, "")}`;
}

/** What an `<...>` token shows: a mention, channel, broadcast or link label. */
export function angleText(inner: string, people?: SlackSearchResult[]): string {
  const bar = inner.indexOf("|");
  const target = bar >= 0 ? inner.slice(0, bar) : inner;
  const label = bar >= 0 ? inner.slice(bar + 1) : undefined;
  if (target.startsWith("@")) return mentionName(target.slice(1), people, label);
  if (target.startsWith("#")) return `#${label ?? target.slice(1)}`;
  if (target.startsWith("!")) {
    const kind = target.slice(1);
    if (kind.startsWith("subteam^")) return groupName(kind.slice("subteam^".length), people, label);
    if (kind === "here" || kind === "channel" || kind === "everyone") return `@${kind}`;
    return label ?? `@${kind}`;
  }
  return label ?? target;
}

/** Slack mrkdwn as one line of plain text: mentions resolved, emoji shortcodes replaced, formatting marks removed. */
export function slackToPlain(text: string, people?: SlackSearchResult[]): string {
  return text
    .replace(/<([^>\n]+)>/g, (_m, inner: string) => angleText(inner, people))
    .replace(/:([a-z0-9_+-]+):/gi, (m, code: string) => emojiFor(code) ?? m)
    .replace(/```/g, "")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/(?<![\w*])\*([^*\n]+)\*(?![\w*])/g, "$1")
    .replace(/(?<![\w_])_([^_\n]+)_(?![\w_])/g, "$1")
    .replace(/(?<![\w~])~([^~\n]+)~(?![\w~])/g, "$1");
}
