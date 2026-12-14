import type { RunEventRecord, RunRecord } from "../types";
import { toDate } from "./format";

/** A front-door chat idle this long is closed: the next message starts a new chat. */
export const FRONTDOOR_IDLE_MS = 15 * 60_000;

/** Latest activity time (ms) of a chat: its newest event, or its run timestamps. */
export function lastActivityMs(run: RunRecord | null, events: RunEventRecord[]): number | null {
  let latest: number | null = null;
  const consider = (v: string | null | undefined) => {
    const d = toDate(v);
    if (d && (latest === null || d.getTime() > latest)) latest = d.getTime();
  };
  if (run) {
    consider(run.created_at);
    consider(run.started_at);
    consider(run.finished_at);
  }
  for (const e of events) consider(e.created_at);
  return latest;
}

/** True when the chat has been idle for at least FRONTDOOR_IDLE_MS (never while unknown). */
export function isChatStale(run: RunRecord | null, events: RunEventRecord[], now = Date.now()): boolean {
  const last = lastActivityMs(run, events);
  return last !== null && now - last >= FRONTDOOR_IDLE_MS;
}
