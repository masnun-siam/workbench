/**
 * The one formatter for times, durations and numbers (FR-14, epic #1 D23).
 * 24-hour clock, the browser's time zone, English month names. Every function
 * takes `now` where the answer depends on it, so tests never read the real clock.
 */
export type DateInput = Date | string | number | null | undefined;

export const EMPTY = "—";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LONG_MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function toDate(value: DateInput): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

const pad = (n: number) => String(n).padStart(2, "0");
const clock = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Whole calendar days from `a` to `b` in the local time zone (DST-safe). */
function calendarDays(a: Date, b: Date): number {
  const da = new Date(a.getFullYear(), a.getMonth(), a.getDate());
  const db = new Date(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((db.getTime() - da.getTime()) / DAY);
}

/** "13 Dec 18:29", with the year when it is not `now`'s year. */
function absolute(d: Date, now: Date): string {
  const year = d.getFullYear() === now.getFullYear() ? "" : ` ${d.getFullYear()}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${year} ${clock(d)}`;
}

/**
 * Relative under 7 days ("just now", "5m ago", "3h ago", "Yesterday 18:29",
 * "3 days ago"; future times mirror it), absolute from 7 calendar days on.
 */
export function formatTime(value: DateInput, now: Date = new Date()): string {
  const d = toDate(value);
  if (!d) return EMPTY;
  const diff = now.getTime() - d.getTime();
  const future = diff < 0;
  const abs = Math.abs(diff);
  const rel = (s: string) => (future ? `in ${s}` : `${s} ago`);

  if (abs < MINUTE) return "just now";
  if (abs < HOUR) return rel(`${Math.floor(abs / MINUTE)}m`);
  const days = Math.abs(calendarDays(d, now));
  if (days === 0) return rel(`${Math.floor(abs / HOUR)}h`);
  if (days === 1) return `${future ? "Tomorrow" : "Yesterday"} ${clock(d)}`;
  if (days < 7) return rel(`${days} days`);
  return absolute(d, now);
}

/** "13 Dec 2026, 18:29:07 (Asia/Dhaka)": the hover and long-press form. */
export function formatFullTime(value: DateInput): string {
  const d = toDate(value);
  if (!d) return EMPTY;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${clock(d)}:${pad(d.getSeconds())} (${zone})`;
}

/** "13 December 2026": Slack's `{{date}}` (lib/blockKit.ts). */
export function formatLongDate(value: DateInput): string {
  const d = toDate(value);
  if (!d) return EMPTY;
  return `${d.getDate()} ${LONG_MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** Milliseconds as "7 days", "1 day", "1h 30m", "2h", "12m", "45s", "0s". */
export function formatDuration(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return EMPTY;
  if (ms >= DAY) {
    const days = Math.floor(ms / DAY);
    return days === 1 ? "1 day" : `${days} days`;
  }
  if (ms >= HOUR) {
    const h = Math.floor(ms / HOUR);
    const m = Math.floor((ms % HOUR) / MINUTE);
    return m ? `${h}h ${m}m` : `${h}h`;
  }
  if (ms >= MINUTE) return `${Math.floor(ms / MINUTE)}m`;
  return `${Math.floor(ms / 1000)}s`;
}

const numberFormat = new Intl.NumberFormat("en-US");

/** Grouped digits: 1234567 → "1,234,567". */
export function formatNumber(n: number | null | undefined): string {
  return typeof n === "number" && Number.isFinite(n) ? numberFormat.format(n) : EMPTY;
}

/**
 * A path short enough for a list row: the home folder becomes `~` and only the last two
 * folders are kept, so the part that tells rows apart is the part that shows.
 */
export function shortPath(path: string | null | undefined): string {
  if (!path) return EMPTY;
  const tilde = path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, "~");
  const parts = tilde.split("/").filter(Boolean);
  return parts.length > 3 ? `…/${parts.slice(-2).join("/")}` : tilde;
}
