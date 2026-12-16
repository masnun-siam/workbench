// @ui-tokens
import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlarmClock,
  AlertOctagon,
  Bookmark,
  Check,
  ExternalLink,
  ListChecks,
  Loader2,
  MessageCircle,
  Play,
  Reply,
  Siren,
} from "lucide-react";
import { api } from "../api";
import type { SlackSweepItem, SlackSweepStatus } from "../types";
import { SLACK_SAVED_KEY } from "./SlackLaterSection";
import { SendSlackModal, type SlackReplyPrefill } from "./SendSlackModal";
import { IconButton } from "./ui/IconButton";
import { ErrorState } from "./ui/ListState";
import { Menu } from "./ui/Menu";
import { useConfirm } from "../lib/confirm";
import { openFrontdoorChat } from "../lib/mentions";
import { formatFullTime, formatTime } from "../lib/format";
import { useToast } from "../lib/toast";

const QUERY_KEY = ["slack-sweep"];

/** Minutes from now until 9:00 local time tomorrow. */
export function minutesUntilTomorrowNine(now = new Date()): number {
  const t = new Date(now);
  t.setDate(t.getDate() + 1);
  t.setHours(9, 0, 0, 0);
  return Math.max(5, Math.round((t.getTime() - now.getTime()) / 60_000));
}

/** Relative time as plain text (not focusable), full time on hover. */
function Stamp({
  value,
  className = "",
}: {
  value: string;
  className?: string;
}) {
  return (
    <time dateTime={value} title={formatFullTime(value)} className={className}>
      {formatTime(value)}
    </time>
  );
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function SweepStatusLine({ status }: { status: SlackSweepStatus }) {
  if (!status.exists) return <span>Slack Sweep schedule not found.</span>;
  const running =
    status.last_run_status === "running" || status.last_run_status === "queued";
  return (
    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
      {status.last_run_at ? (
        <>
          <span>Last sweep</span>
          <Stamp value={status.last_run_at} className="text-fg" />
          {status.last_run_status && (
            <span
              className={
                status.last_run_status === "failed"
                  ? "text-danger"
                  : running
                    ? "text-accent"
                    : ""
              }
            >
              · {running ? "running…" : status.last_run_status}
            </span>
          )}
        </>
      ) : (
        <span>No sweep has run yet.</span>
      )}
      {status.enabled && status.next_run_at ? (
        <span>
          · next <Stamp value={status.next_run_at} />
        </span>
      ) : (
        <span>· schedule is off (Home › Scheduled Routines)</span>
      )}
    </span>
  );
}

interface ItemCardProps {
  item: SlackSweepItem;
  busy: boolean;
  onReply: () => void;
  onDone: () => void;
  onSnooze: (minutes: number, label: string) => void;
  onSaveLater: () => void;
}

function SweepItemCard({
  item,
  busy,
  onReply,
  onDone,
  onSnooze,
  onSaveLater,
}: ItemCardProps) {
  const urgent = item.severity === "urgent";
  const place = item.channel_label || item.channel_id;
  return (
    <li
      className={`min-w-0 rounded-lg border bg-surface p-3 ${urgent ? "border-danger/40" : "border-line"}`}
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <p className="min-w-0 flex-1 text-body font-medium text-fg">
          {item.summary}
        </p>
        <div className="flex shrink-0 items-center gap-2 text-caption text-fg-muted">
          {item.deadline && (
            <span className="rounded-md border border-warning/40 bg-warning/10 px-1.5 py-0.5 text-warning">
              Due: {item.deadline}
            </span>
          )}
          {item.message_at && <Stamp value={item.message_at} />}
        </div>
      </div>
      <p className="mt-0.5 truncate text-caption text-fg-muted">
        {item.author_name ? (
          <>
            <span className="text-fg">{item.author_name}</span> in {place}
          </>
        ) : (
          place
        )}
      </p>
      {item.why && (
        <p className="mt-1.5 text-caption text-fg-muted">{item.why}</p>
      )}
      {item.excerpt && (
        <blockquote className="mt-1.5 line-clamp-3 border-l-2 border-line pl-2 text-caption italic text-fg-muted">
          {item.excerpt}
        </blockquote>
      )}
      {item.suggested_action && (
        <p className="mt-1.5 text-caption text-fg">
          <span className="font-medium text-accent">Suggested: </span>
          {item.suggested_action}
        </p>
      )}
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <button
          onClick={onReply}
          className="control inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 text-caption font-semibold text-surface hover:bg-accent/90"
        >
          <Reply aria-hidden className="h-3.5 w-3.5" /> Draft reply
        </button>
        {item.permalink && (
          <a
            href={item.permalink}
            target="_blank"
            rel="noreferrer"
            className="control inline-flex items-center gap-1.5 rounded-lg border border-line bg-line px-3 text-caption text-fg hover:bg-line/70"
          >
            <ExternalLink aria-hidden className="h-3.5 w-3.5" /> Open in Slack
          </a>
        )}
        {item.chat_id && (
          <button
            onClick={() => openFrontdoorChat(item.chat_id!)}
            className="control inline-flex items-center gap-1.5 rounded-lg border border-line bg-line px-3 text-caption text-fg hover:bg-line/70"
          >
            <MessageCircle aria-hidden className="h-3.5 w-3.5" /> Sweep chat
          </button>
        )}
        <span className="ml-auto flex items-center gap-1">
          <Menu
            label={`Snooze: ${item.summary}`}
            trigger={<AlarmClock aria-hidden className="h-4 w-4" />}
            items={[
              { label: "1 hour", onSelect: () => onSnooze(60, "1 hour") },
              { label: "4 hours", onSelect: () => onSnooze(240, "4 hours") },
              {
                label: "Tomorrow 9:00",
                onSelect: () =>
                  onSnooze(minutesUntilTomorrowNine(), "tomorrow 9:00"),
              },
            ]}
          />
          <IconButton
            label={`Save for later: ${item.summary}`}
            onClick={onSaveLater}
            disabled={busy}
          >
            <Bookmark aria-hidden className="h-4 w-4" />
          </IconButton>
          <IconButton
            label={`Mark done: ${item.summary}`}
            onClick={onDone}
            disabled={busy}
          >
            <Check aria-hidden className="h-4 w-4" />
          </IconButton>
        </span>
      </div>
    </li>
  );
}

/** Slack page action pane: emergencies and suggested actions from the Slack Sweep. */
export function SlackSweepPane() {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [replyItem, setReplyItem] = useState<SlackSweepItem | null>(null);
  const [reply, setReply] = useState<SlackReplyPrefill | null>(null);
  const [regenerating, setRegenerating] = useState(false);

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: QUERY_KEY,
    queryFn: api.slackSweep,
    refetchInterval: 60_000,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: QUERY_KEY });

  const items = data?.items ?? [];
  const emergencies = items.filter((i) => i.severity === "urgent");
  const actions = items.filter((i) => i.severity !== "urgent");
  const status = data?.status;
  const sweepRunning =
    status?.last_run_status === "running" ||
    status?.last_run_status === "queued";

  const { data: settings } = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });

  const markDone = async (it: SlackSweepItem) => {
    setBusyKey(it.key);
    try {
      await api.dismissAttention(it.key);
      await refresh();
      if (settings?.slack_mark_read_on_done ?? true) {
        // Best effort: the item stays done in Workbench even if Slack refuses.
        api
          .slackMarkRead(it.channel_id, it.message_ts)
          .catch((e) => toast.error(`Marked done, but not read in Slack: ${errText(e)}`));
      }
      toast.undo({
        message: "Marked done",
        onUndo: () =>
          api
            .restoreAttention(it.key)
            .then(refresh)
            .catch((e) => toast.error(errText(e))),
      });
    } catch (e) {
      toast.error(errText(e), () => markDone(it));
    } finally {
      setBusyKey(null);
    }
  };

  const snooze = async (it: SlackSweepItem, minutes: number, label: string) => {
    setBusyKey(it.key);
    try {
      await api.snoozeAttention(it.key, minutes);
      await refresh();
      toast.undo({
        message: `Snoozed for ${label}`,
        onUndo: () =>
          api
            .restoreAttention(it.key)
            .then(refresh)
            .catch((e) => toast.error(errText(e))),
      });
    } catch (e) {
      toast.error(errText(e), () => snooze(it, minutes, label));
    } finally {
      setBusyKey(null);
    }
  };

  const saveLater = async (it: SlackSweepItem) => {
    setBusyKey(it.key);
    try {
      await api.saveSlackForLater(it.channel_id, it.message_ts);
      qc.invalidateQueries({ queryKey: SLACK_SAVED_KEY });
      toast.info("Saved to Slack Later");
    } catch (e) {
      toast.error(`Could not save to Slack Later: ${errText(e)}`, () => saveLater(it));
    } finally {
      setBusyKey(null);
    }
  };

  const openReply = (it: SlackSweepItem) => {
    setReplyItem(it);
    setReply({
      recipientId: it.channel_id,
      recipientLabel: it.channel_label || it.channel_id,
      body: it.draft_reply,
      threadTs: it.thread_ts || it.message_ts,
    });
  };

  const regenerate = async () => {
    if (!replyItem || regenerating) return;
    setRegenerating(true);
    try {
      const res = await api.regenerateSlackSweepReply(replyItem.id);
      setReply(null);
      setReplyItem(null);
      openFrontdoorChat(res.chat_id);
    } catch (e) {
      toast.error(errText(e));
    } finally {
      setRegenerating(false);
    }
  };

  const runNow = () =>
    confirm({
      title: "Run Slack sweep now",
      target: "Slack Sweep",
      body: "Starts a front-door chat that reads your Slack and refreshes this list. It does not send any messages.",
      confirmLabel: "Run sweep",
      onConfirm: async () => {
        const res = await api.runSlackSweep();
        await refresh();
        toast.info("Slack sweep started", {
          label: "Open chat",
          onClick: () => openFrontdoorChat(res.chat_id),
        });
      },
    });

  const section = (
    title: string,
    icon: ReactNode,
    list: SlackSweepItem[],
    tone: string,
    emptyText: string,
  ) => (
    <div className="min-w-0">
      <h3
        className={`flex items-center gap-1.5 text-caption font-semibold uppercase tracking-wide ${tone}`}
      >
        {icon} {title}{" "}
        <span className="font-normal text-fg-muted">({list.length})</span>
      </h3>
      {list.length === 0 ? (
        <p className="mt-1.5 text-caption text-fg-muted">{emptyText}</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {list.map((it) => (
            <SweepItemCard
              key={it.id}
              item={it}
              busy={busyKey === it.key}
              onReply={() => openReply(it)}
              onDone={() => markDone(it)}
              onSnooze={(m, l) => snooze(it, m, l)}
              onSaveLater={() => saveLater(it)}
            />
          ))}
        </ul>
      )}
    </div>
  );

  return (
    <section
      aria-labelledby="slack-sweep-title"
      className="rounded-xl border border-line bg-raised p-3 sm:p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2
            id="slack-sweep-title"
            className="flex items-center gap-2 text-body font-semibold text-fg"
          >
            <ListChecks aria-hidden className="h-4 w-4 shrink-0 text-accent" />{" "}
            Slack actions
          </h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-caption text-fg-muted">
            {status ? (
              <SweepStatusLine status={status} />
            ) : (
              "Loading sweep status…"
            )}
            {(data?.snoozed_count ?? 0) > 0 && (
              <span>· {data!.snoozed_count} snoozed</span>
            )}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {status?.last_chat_id && (
            <button
              onClick={() => openFrontdoorChat(status.last_chat_id!)}
              className="control inline-flex items-center gap-1.5 rounded-lg border border-line bg-line px-3 text-caption text-fg hover:bg-line/70"
            >
              <MessageCircle aria-hidden className="h-3.5 w-3.5" /> Last sweep
              chat
            </button>
          )}
          <button
            onClick={runNow}
            disabled={!status?.exists || sweepRunning}
            className="control inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-line bg-line px-3 text-caption font-medium text-fg hover:bg-line/70 disabled:opacity-50"
          >
            {sweepRunning ? (
              <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play aria-hidden className="h-3.5 w-3.5" />
            )}
            {sweepRunning ? "Sweeping…" : "Run sweep now"}
          </button>
        </div>
      </div>

      <div className="mt-3 space-y-4">
        {isError ? (
          <ErrorState
            message={`Could not load Slack actions: ${errText(error)}`}
            onRetry={() => refetch()}
          />
        ) : isLoading ? (
          <p className="text-caption text-fg-muted">Loading…</p>
        ) : (
          <>
            {section(
              "Emergencies",
              <Siren aria-hidden className="h-3.5 w-3.5" />,
              emergencies,
              "text-danger",
              "No emergencies.",
            )}
            {section(
              "Suggested actions",
              <AlertOctagon aria-hidden className="h-3.5 w-3.5" />,
              actions,
              "text-fg",
              "Nothing else needs you in Slack.",
            )}
          </>
        )}
      </div>

      <SendSlackModal
        open={reply !== null}
        template={null}
        reply={reply}
        onRegenerate={regenerate}
        regenerating={regenerating}
        onClose={() => {
          setReply(null);
          setReplyItem(null);
        }}
        onSent={() => qc.invalidateQueries({ queryKey: ["slack-history"] })}
      />
    </section>
  );
}
