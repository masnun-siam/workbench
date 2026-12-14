/**
 * Front-door idle sessions, as chat widgets do it: once the chat has been idle
 * for FRONTDOOR_IDLE_MS, reopening the panel (bubble, ⌘K, palette) starts a new
 * chat. While the panel stays open, messages keep going to the current chat.
 * Activity = a message sent, an event received, or the panel being hidden.
 */
export const FRONTDOOR_IDLE_MS = 15 * 60_000;

const KEY = "wb.frontdoor.lastActive";

export function markFrontdoorActivity(now = Date.now()): void {
  try {
    localStorage.setItem(KEY, String(now));
  } catch {
    // ignore
  }
}

export function frontdoorLastActivity(): number | null {
  try {
    const v = Number(localStorage.getItem(KEY));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

/** True when the chat has been idle long enough that reopening should start a new one. */
export function isFrontdoorIdle(lastActivity: number | null, now = Date.now()): boolean {
  return lastActivity !== null && now - lastActivity >= FRONTDOOR_IDLE_MS;
}
