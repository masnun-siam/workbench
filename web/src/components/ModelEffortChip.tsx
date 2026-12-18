// @ui-tokens
import { choiceSummary } from "../lib/agents";

/** "model · effort" of what the run explicitly picked, as a small muted mono chip; nothing when both are Default. */
export function ModelEffortChip({ model, effort }: { model?: string | null; effort?: string | null }) {
  const text = choiceSummary({ model, effort });
  if (!text) return null;
  return (
    <span
      title={`Model and effort chosen for this run: ${text}`}
      className="min-w-0 max-w-full truncate rounded-md border border-line px-1.5 font-mono text-caption text-fg-muted"
    >
      {text}
    </span>
  );
}
