// @ui-tokens
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bookmark, Check, Loader2 } from "lucide-react";
import { api } from "../api";
import type { SlackSavedItem } from "../types";
import { useToast } from "../lib/toast";
import { slackToPlain } from "../lib/slackText";
import { Time } from "./ui/Time";

export const SLACK_SAVED_KEY = ["slack-saved"];

/** Display name of a saved item's conversation: `#channel`, or "Direct message" for a bare id. */
export function savedPlace(i: Pick<SlackSavedItem, "channel_id" | "channel_name">): string {
  return i.channel_name && i.channel_name !== i.channel_id ? `#${i.channel_name.replace(/^#/, "")}` : "Direct message";
}

/** Slack "Later" to-dos, with a Complete button each. Hidden when the list is empty or unavailable. */
export function SlackLaterSection() {
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const { data = [] } = useQuery({
    queryKey: SLACK_SAVED_KEY,
    queryFn: api.slackSaved,
    refetchInterval: 120_000,
    retry: false,
  });
  if (data.length === 0) return null;

  const complete = async (i: SlackSavedItem) => {
    const key = `${i.channel_id}:${i.ts}`;
    setBusy(key);
    try {
      await api.completeSlackSaved(i.channel_id, i.ts);
      await qc.invalidateQueries({ queryKey: SLACK_SAVED_KEY });
      toast.info("Completed in Slack Later");
    } catch (e) {
      toast.error(`Could not complete: ${e instanceof Error ? e.message : String(e)}`, () => complete(i));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-2">
      <h2 className="flex items-center gap-2 text-body font-semibold text-fg">
        <Bookmark aria-hidden className="h-3.5 w-3.5" /> Slack Later{" "}
        <span className="font-normal text-fg-muted">({data.length})</span>
      </h2>
      <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-raised">
        {data.map((i) => {
          const key = `${i.channel_id}:${i.ts}`;
          return (
            <li key={key} className="flex items-center gap-3 px-3 py-2 text-caption sm:px-4">
              <span className="w-32 shrink-0 truncate font-medium text-fg" title={savedPlace(i)}>
                {savedPlace(i)}
              </span>
              <span className="min-w-0 flex-1 truncate text-fg-muted" title={slackToPlain(i.text, [])}>
                {slackToPlain(i.text, []) || "(no text)"}
              </span>
              <span className="hidden shrink-0 font-mono text-fg-muted sm:inline">
                <Time value={new Date((i.date_due ?? i.date_saved) * 1000)} />
              </span>
              <button
                onClick={() => complete(i)}
                disabled={busy !== null}
                aria-label={`Complete: ${savedPlace(i)}`}
                className="control inline-flex shrink-0 items-center gap-1 rounded-md border border-line bg-line px-2 text-fg hover:bg-line/70 disabled:opacity-50"
              >
                {busy === key ? (
                  <Loader2 aria-hidden className="h-3 w-3 animate-spin" />
                ) : (
                  <Check aria-hidden className="h-3 w-3" />
                )}
                Complete
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
