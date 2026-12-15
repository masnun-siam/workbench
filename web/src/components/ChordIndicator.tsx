// @ui-tokens
import { usePendingChord } from "../lib/shortcuts/dispatcher";

/** Shows "g …" while the first key of a chord waits for the second (lib/shortcuts). */
export function ChordIndicator() {
  const label = usePendingChord();
  if (!label) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed bottom-4 left-1/2 z-[60] -translate-x-1/2 rounded-md border border-line bg-raised px-3 py-1.5 font-mono text-caption text-fg shadow-lg"
    >
      {label} …
    </div>
  );
}
