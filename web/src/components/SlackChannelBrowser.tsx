// @ui-tokens
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, BookOpen, FileText, Loader2, MessagesSquare, RefreshCw, Send, SmilePlus } from "lucide-react";
import { api } from "../api";
import type { SlackCanvas, SlackFile, SlackMessage } from "../types";
import { openHref } from "../lib/urlState";
import { useToast } from "../lib/toast";
import { SlackChannelSearch } from "./SlackChannelSearch";
import { SlackMrkdwnPreview } from "./SlackMrkdwnPreview";
import { Time } from "./ui/Time";
import { ErrorState } from "./ui/ListState";
import { useConfirm } from "../lib/confirm";

const QUICK_REACTIONS: { name: string; glyph: string }[] = [
  { name: "eyes", glyph: "👀" },
  { name: "white_check_mark", glyph: "✅" },
  { name: "+1", glyph: "👍" },
  { name: "raised_hands", glyph: "🙌" },
];

const tsDate = (ts: string) => new Date(Number(ts.split(".")[0]) * 1000);

/** Read a channel's recent messages, open a thread, reply in it, and react. */
export function SlackChannelBrowser() {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const [transcribing, setTranscribing] = useState<string | null>(null);
  const [channel, setChannel] = useState<{ id: string; label: string } | null>(null);
  const [thread, setThread] = useState<SlackMessage | null>(null);
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [reactingKey, setReactingKey] = useState<string | null>(null);
  const [pickerFor, setPickerFor] = useState<string | null>(null);
  const [customEmoji, setCustomEmoji] = useState("");
  const [showCanvases, setShowCanvases] = useState(false);
  const [importing, setImporting] = useState<string | null>(null);

  const canvases = useQuery({
    queryKey: ["slack-canvases", channel?.id ?? ""],
    queryFn: () => api.slackCanvases(channel!.id),
    enabled: Boolean(channel) && showCanvases,
    retry: false,
  });

  const importCanvas = async (c: SlackCanvas) => {
    if (importing) return;
    setImporting(c.id);
    try {
      const content = await api.slackCanvas(c.id);
      const note = await api.createQuickNote({
        title: content.title || c.title,
        body: content.markdown,
        context: { label: "Slack canvas" },
      });
      toast.info("Canvas saved as a Quick Note", {
        label: "Open note",
        onClick: () => openHref(`/?tab=quick-notes&note=${encodeURIComponent(note.id)}`),
      });
    } catch (e) {
      toast.error(`Canvas: ${e instanceof Error ? e.message : String(e)}`, () => importCanvas(c));
    } finally {
      setImporting(null);
    }
  };

  const queryKey = ["slack-conversation", channel?.id ?? "", thread?.ts ?? ""];
  const conv = useQuery({
    queryKey,
    queryFn: () => api.readSlackConversation(channel!.id, thread?.ts ?? null, thread ? 100 : 30),
    enabled: Boolean(channel),
    retry: false,
  });

  const selectChannel = (id: string, label: string) => {
    setChannel({ id, label });
    setThread(null);
    setError("");
    setShowCanvases(false);
  };

  const react = async (m: SlackMessage, emoji: string) => {
    if (!channel || !emoji.trim()) return;
    const key = `${m.ts}:${emoji}`;
    setReactingKey(key);
    setError("");
    try {
      await api.reactSlack({ channel: conv.data?.channel_id || channel.id, ts: m.ts, emoji: emoji.trim() });
      setPickerFor(null);
      setCustomEmoji("");
      await qc.invalidateQueries({ queryKey });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to react");
    } finally {
      setReactingKey(null);
    }
  };

  const transcriptToNote = async (f: SlackFile) => {
    if (transcribing) return;
    setTranscribing(f.id);
    try {
      const t = await api.slackTranscript(f.id);
      const note = await api.createQuickNote({
        title: `Transcript: ${f.name}`,
        body: t.text,
        context: { label: "Slack" },
      });
      toast.info("Transcript saved as a Quick Note", {
        label: "Open note",
        onClick: () => openHref(`/?tab=quick-notes&note=${encodeURIComponent(note.id)}`),
      });
    } catch (e) {
      toast.error(`Transcript: ${e instanceof Error ? e.message : String(e)}`, () => transcriptToNote(f));
    } finally {
      setTranscribing(null);
    }
  };

  const sendReply = async () => {
    if (!channel || !reply.trim() || sending) return;
    setSending(true);
    setError("");
    const body = reply;
    const requestId = crypto.randomUUID();
    try {
      const ok = await confirm({
        title: thread ? `Reply in thread in ${channel.label}` : `Post to ${channel.label}`,
        target: channel.label,
        body: <SlackMrkdwnPreview text={body} className="max-h-48 overflow-y-auto" />,
        confirmLabel: `Send to ${channel.label}`,
        onConfirm: async () => {
          const res = await api.sendSlack({
            request_id: requestId,
            recipient_id: conv.data?.channel_id || channel.id,
            recipient_label: channel.label,
            body,
            thread_ts: thread?.ts ?? null,
          });
          if (res.status !== "sent") throw new Error(res.error_text || "Send failed");
        },
      });
      if (!ok) return;
      setReply("");
      await qc.invalidateQueries({ queryKey });
      qc.invalidateQueries({ queryKey: ["slack-history"] });
    } finally {
      setSending(false);
    }
  };

  const messages = conv.data?.messages ?? [];

  return (
    <div className="space-y-3 rounded-xl border border-line bg-raised p-3 sm:p-4">
      <h2 className="flex items-center gap-2 text-body font-semibold text-fg">
        <MessagesSquare aria-hidden className="h-3.5 w-3.5" /> Channels and threads
      </h2>
      <SlackChannelSearch onSelect={selectChannel} selectedId={channel?.id} />

      {channel && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2 text-caption">
              {thread && (
                <button
                  onClick={() => setThread(null)}
                  className="control inline-flex items-center gap-1 rounded-md px-2 text-fg-muted hover:bg-line hover:text-fg"
                >
                  <ArrowLeft className="h-3 w-3" /> Back
                </button>
              )}
              <span className="truncate font-medium text-fg">
                {channel.label}
                {thread && <span className="text-fg-muted"> · thread</span>}
              </span>
            </div>
            <button
              onClick={() => setShowCanvases((v) => !v)}
              aria-pressed={showCanvases}
              className="control inline-flex items-center gap-1 text-caption text-accent hover:text-accent"
            >
              <BookOpen aria-hidden className="h-3 w-3" /> Canvases
            </button>
            <button
              onClick={() => conv.refetch()}
              className="control inline-flex items-center gap-1 text-caption text-accent hover:text-accent"
            >
              <RefreshCw aria-hidden className={`h-3 w-3 ${conv.isFetching ? "animate-spin" : ""}`} /> Refresh
            </button>
          </div>

          {showCanvases && (
            <div className="divide-y divide-line rounded-lg border border-line bg-surface text-caption">
              {canvases.isLoading && (
                <div className="flex items-center gap-2 p-3 text-fg-muted">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading canvases…
                </div>
              )}
              {canvases.error && (
                <ErrorState message="Couldn't list canvases for this channel." onRetry={() => canvases.refetch()} />
              )}
              {!canvases.isLoading && !canvases.error && (canvases.data ?? []).length === 0 && (
                <div className="p-3 text-fg-muted">No canvases in this channel.</div>
              )}
              {(canvases.data ?? []).map((c) => (
                <div key={c.id} className="flex items-center justify-between gap-2 px-3 py-2">
                  <span className="min-w-0 truncate font-medium text-fg">{c.title}</span>
                  <button
                    onClick={() => importCanvas(c)}
                    disabled={importing !== null}
                    className="control inline-flex shrink-0 items-center gap-1 rounded-md border border-line bg-raised px-1.5 text-accent hover:bg-line disabled:opacity-50"
                  >
                    {importing === c.id ? <Loader2 aria-hidden className="h-3 w-3 animate-spin" /> : <FileText aria-hidden className="h-3 w-3" />}
                    Import to Quick Note
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="max-h-[420px] divide-y divide-line overflow-y-auto rounded-lg border border-line bg-surface">
            {conv.isLoading && (
              <div className="flex items-center gap-2 p-4 text-caption text-fg-muted">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Reading…
              </div>
            )}
            {conv.error && (
              <ErrorState
                message="Couldn't read this conversation. Check that Slack is connected, then try again."
                onRetry={() => conv.refetch()}
              />
            )}
            {!conv.isLoading && !conv.error && messages.length === 0 && (
              <div className="p-4 text-caption text-fg-muted">No messages.</div>
            )}
            {messages.map((m) => (
              <div key={m.ts} className="group px-3 py-2 text-caption">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate font-medium text-fg">
                    {m.user_name || m.user || (m.is_bot ? "bot" : "unknown")}
                  </span>
                  <span className="shrink-0 font-mono text-caption text-fg-muted">
                    <Time value={tsDate(m.ts)} />
                  </span>
                </div>
                <div className="mt-0.5 whitespace-pre-wrap break-words text-fg">{m.text || <i className="text-fg-muted">(no text)</i>}</div>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  {(m.files ?? [])
                    .filter((f) => f.kind === "audio" || f.kind === "video")
                    .map((f) => (
                      <button
                        key={f.id}
                        onClick={() => transcriptToNote(f)}
                        disabled={transcribing !== null}
                        title={`Make a Quick Note from the transcript of ${f.name}`}
                        className="control inline-flex items-center gap-1 rounded-md border border-line bg-raised px-1.5 text-caption text-accent hover:bg-line disabled:opacity-50"
                      >
                        {transcribing === f.id ? (
                          <Loader2 aria-hidden className="h-3 w-3 animate-spin" />
                        ) : (
                          <FileText aria-hidden className="h-3 w-3" />
                        )}
                        Transcript → note
                      </button>
                    ))}
                  {m.reactions.map((r) => (
                    <button
                      key={r.name}
                      onClick={() => react(m, r.name)}
                      disabled={reactingKey !== null}
                      title={`Add :${r.name}:`}
                      className="control rounded-full border border-line bg-raised px-1.5 font-mono text-caption text-fg hover:border-line"
                    >
                      :{r.name}: {r.count}
                    </button>
                  ))}
                  {!thread && (
                    <button
                      onClick={() => setThread(m)}
                      className="control inline-flex items-center gap-1 rounded-md px-1.5 text-caption text-accent hover:bg-line"
                    >
                      <MessagesSquare className="h-3 w-3" />
                      {m.reply_count > 0 ? `${m.reply_count} repl${m.reply_count === 1 ? "y" : "ies"}` : "Reply in thread"}
                    </button>
                  )}
                  <button
                    onClick={() => setPickerFor(pickerFor === m.ts ? null : m.ts)}
                    aria-label="Add reaction"
                    className="control inline-flex items-center rounded-md px-1.5 text-fg-muted hover:bg-line hover:text-fg"
                  >
                    <SmilePlus className="h-3.5 w-3.5" />
                  </button>
                  {pickerFor === m.ts && (
                    <span className="inline-flex flex-wrap items-center gap-1">
                      {QUICK_REACTIONS.map((r) => (
                        <button
                          key={r.name}
                          onClick={() => react(m, r.name)}
                          disabled={reactingKey !== null}
                          title={`:${r.name}:`}
                          className="control rounded-md px-1 text-body hover:bg-line disabled:opacity-40"
                        >
                          {reactingKey === `${m.ts}:${r.name}` ? "…" : r.glyph}
                        </button>
                      ))}
                      <input
                        value={customEmoji}
                        onChange={(e) => setCustomEmoji(e.target.value)}
                        onKeyDown={(e) => e.key === "Enter" && react(m, customEmoji)}
                        placeholder="emoji_name"
                        className="control w-24 rounded border border-line bg-surface px-1.5 font-mono text-caption text-fg"
                      />
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <textarea
              rows={1}
              value={reply}
              onChange={(e) => setReply(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) sendReply();
              }}
              aria-label={thread ? "Reply in thread" : `Message ${channel.label}`}
              placeholder={thread ? "Reply in thread… (⌘↵ to send)" : `Message ${channel.label}… (⌘↵ to send)`}
              className="min-h-11 min-w-0 flex-1 resize-y rounded-lg border border-line bg-surface px-3 py-2.5 text-caption text-fg placeholder:text-fg-muted outline-none focus:border-accent"
            />
            <button
              onClick={sendReply}
              disabled={sending || !reply.trim()}
              className="control-lg inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-success px-4 text-caption font-semibold text-surface hover:bg-success/90 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              {sending ? "Sending…" : thread ? "Reply" : "Send"}
            </button>
          </div>
          {error && <div className="text-caption text-danger">{error}</div>}
        </div>
      )}
    </div>
  );
}
