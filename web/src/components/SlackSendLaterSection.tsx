// @ui-tokens
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, X } from "lucide-react";
import { api } from "../api";
import type { SlackScheduledSend } from "../types";
import { useConfirm } from "../lib/confirm";
import { useToast } from "../lib/toast";
import { slackToPlain } from "../lib/slackText";
import { Time } from "./ui/Time";

export const SLACK_SCHEDULED_KEY = ["slack-scheduled"];

const STATUS_TONE: Record<SlackScheduledSend["status"], string> = {
  pending: "bg-accent/15 text-accent",
  sending: "bg-accent/15 text-accent",
  sent: "bg-success/15 text-success",
  failed: "bg-danger/15 text-danger",
  missed: "bg-warning/15 text-warning",
  cancelled: "bg-line text-fg-muted",
};

/** One-off "send later" messages: pending ones (cancellable) and recently finished ones. */
export function SlackSendLaterSection() {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const { data = [] } = useQuery({
    queryKey: SLACK_SCHEDULED_KEY,
    queryFn: api.slackScheduled,
    refetchInterval: 60_000,
  });
  if (data.length === 0) return null;

  const cancel = (s: SlackScheduledSend) =>
    confirm({
      title: "Cancel send-later message",
      target: s.recipient_label,
      body: "It will not be posted. You can send it again from the Slack dialog.",
      confirmLabel: "Cancel message",
      cancelLabel: "Keep",
      danger: true,
      onConfirm: async () => {
        try {
          await api.cancelSlackScheduled(s.id);
        } catch (e) {
          toast.error(e instanceof Error ? e.message : "Could not cancel");
        }
        await qc.invalidateQueries({ queryKey: SLACK_SCHEDULED_KEY });
      },
    });

  return (
    <div className="space-y-2">
      <h2 className="flex items-center gap-2 text-body font-semibold text-fg">
        <Clock aria-hidden className="h-3.5 w-3.5" /> Send later
      </h2>
      <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-raised">
        {data.map((s) => {
          const plain = slackToPlain(s.body, []);
          return (
            <div
              key={s.id}
              className="flex flex-col gap-1 px-3 py-2.5 text-caption sm:grid sm:grid-cols-[5.5rem_10rem_minmax(0,1fr)_9rem_2rem] sm:items-center sm:gap-3 sm:px-4"
            >
              <span className={`w-fit rounded px-1.5 py-0.5 font-medium ${STATUS_TONE[s.status]}`}>{s.status}</span>
              <span className="truncate font-medium text-fg" title={s.recipient_label}>
                {s.recipient_label}
                {s.thread_ts && <span className="ml-1.5 text-accent">thread</span>}
              </span>
              <span className="min-w-0 truncate text-fg-muted" title={s.error_text || plain}>
                {s.error_text ? <span className="text-danger">{s.error_text}</span> : plain}
              </span>
              <span className="font-mono text-fg-muted sm:text-right">
                <Time value={s.post_at} />
              </span>
              <span>
                {s.status === "pending" && (
                  <button
                    onClick={() => cancel(s)}
                    aria-label={`Cancel message to ${s.recipient_label}`}
                    title="Cancel"
                    className="hit-target inline-flex items-center justify-center rounded-md text-fg-muted hover:bg-danger/10 hover:text-danger"
                  >
                    <X aria-hidden className="h-3.5 w-3.5" />
                  </button>
                )}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
