// @ui-tokens
import { useSyncExternalStore } from "react";
import { formatFullTime, formatTime, toDate, type DateInput, EMPTY } from "../../lib/format";
import { Tooltip } from "./Tooltip";

export const TICK_MS = 30_000;

// One shared 30 s tick for every <Time> on the page; it stops when none is mounted.
let now = Date.now();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

function subscribe(l: () => void) {
  listeners.add(l);
  if (!timer) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      listeners.forEach((fn) => fn());
    }, TICK_MS);
  }
  return () => {
    listeners.delete(l);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

const getNow = () => now;

/** A time as relative text (FR-14); hover, focus or long-press shows the full form. */
export function Time({ value, className = "" }: { value: DateInput; className?: string }) {
  const tick = useSyncExternalStore(subscribe, getNow);
  const d = toDate(value);
  if (!d) return <span className={className}>{EMPTY}</span>;
  return (
    <Tooltip content={formatFullTime(d)}>
      <time dateTime={d.toISOString()} tabIndex={0} className={`rounded-sm ${className}`}>
        {formatTime(d, new Date(tick))}
      </time>
    </Tooltip>
  );
}
