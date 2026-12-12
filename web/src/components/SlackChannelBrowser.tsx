import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Loader2, MessagesSquare, RefreshCw, Send, SmilePlus } from "lucide-react";
import { api } from "../api";
import type { SlackMessage } from "../types";
import { SlackChannelSearch } from "./SlackChannelSearch";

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
  const [channel, setChannel] = useState<{ id: string; label: string } | null>(null);
  const [thread, setThread] = useState<SlackMessage | null>(null);
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [reactingKey, setReactingKey] = useState<string | null>(null);
  const [pickerFor, setPickerFor] = useState<string | null>(null);
  const [customEmoji, setCustomEmoji] = useState("");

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

  const sendReply = async () => {
    if (!channel || !reply.trim() || sending) return;
    setSending(true);
    setError("");
    try {
      const res = await api.sendSlack({
        request_id: crypto.randomUUID(),
        recipient_id: conv.data?.channel_id || channel.id,
        recipient_label: channel.label,
        body: reply,
        thread_ts: thread?.ts ?? null,
      });
      if (res.status !== "sent") throw new Error(res.error_text || "Send failed");
      setReply("");
      await qc.invalidateQueries({ queryKey });
      qc.invalidateQueries({ queryKey: ["slack-history"] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to send");
    } finally {
      setSending(false);
    }
  };

  const messages = conv.data?.messages ?? [];

  return (
    <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 sm:p-4">
      <div className="flex items-center gap-2 text-xs font-semibold text-sky-300">
        <MessagesSquare className="h-3.5 w-3.5" /> Channels & Threads
      </div>
      <SlackChannelSearch onSelect={selectChannel} selectedId={channel?.id} />

      {channel && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2 text-xs">
              {thread && (
                <button
                  onClick={() => setThread(null)}
                  className="inline-flex min-h-9 items-center gap-1 rounded-md px-2 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 md:min-h-0 md:py-0.5"
                >
                  <ArrowLeft className="h-3 w-3" /> Back
                </button>
              )}
              <span className="truncate font-medium text-zinc-200">
                {channel.label}
                {thread && <span className="text-zinc-500"> · thread</span>}
              </span>
            </div>
            <button
              onClick={() => conv.refetch()}
              className="inline-flex min-h-9 items-center gap-1 text-xs text-indigo-400 hover:text-indigo-300 md:min-h-0"
            >
              <RefreshCw className={`h-3 w-3 ${conv.isFetching ? "animate-spin" : ""}`} /> Refresh
            </button>
          </div>

          <div className="max-h-[420px] divide-y divide-zinc-800/70 overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-950/60">
            {conv.isLoading && (
              <div className="flex items-center gap-2 p-4 text-xs text-zinc-500">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Reading…
              </div>
            )}
            {conv.error && <div className="p-4 text-xs text-rose-400">{(conv.error as Error).message}</div>}
            {!conv.isLoading && !conv.error && messages.length === 0 && (
              <div className="p-4 text-xs text-zinc-500">No messages.</div>
            )}
            {messages.map((m) => (
              <div key={m.ts} className="group px-3 py-2 text-xs">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate font-medium text-zinc-200">
                    {m.user_name || m.user || (m.is_bot ? "bot" : "unknown")}
                  </span>
                  <span className="shrink-0 font-mono text-[10px] text-zinc-500">{tsDate(m.ts).toLocaleString()}</span>
                </div>
                <div className="mt-0.5 whitespace-pre-wrap break-words text-zinc-300">{m.text || <i className="text-zinc-600">(no text)</i>}</div>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  {m.reactions.map((r) => (
                    <button
                      key={r.name}
                      onClick={() => react(m, r.name)}
                      disabled={reactingKey !== null}
                      title={`Add :${r.name}:`}
                      className="rounded-full border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300 hover:border-zinc-600"
                    >
                      :{r.name}: {r.count}
                    </button>
                  ))}
                  {!thread && (
                    <button
                      onClick={() => setThread(m)}
                      className="inline-flex min-h-8 items-center gap-1 rounded-md px-1.5 text-[11px] text-sky-400 hover:bg-zinc-800 md:min-h-0"
                    >
                      <MessagesSquare className="h-3 w-3" />
                      {m.reply_count > 0 ? `${m.reply_count} repl${m.reply_count === 1 ? "y" : "ies"}` : "Reply in thread"}
                    </button>
                  )}
                  <button
                    onClick={() => setPickerFor(pickerFor === m.ts ? null : m.ts)}
                    aria-label="Add reaction"
                    className="inline-flex min-h-8 items-center rounded-md px-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 md:min-h-0"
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
                          className="rounded-md px-1 text-sm hover:bg-zinc-800 disabled:opacity-40"
                        >
                          {reactingKey === `${m.ts}:${r.name}` ? "…" : r.glyph}
                        </button>
                      ))}
                      <input
                        value={customEmoji}
                        onChange={(e) => setCustomEmoji(e.target.value)}
                        onKeyDown={(e) => e.key === "Enter" && react(m, customEmoji)}
                        placeholder="emoji_name"
                        className="w-24 rounded border border-zinc-800 bg-zinc-950 px-1.5 py-0.5 font-mono text-[11px] text-zinc-200"
                      />
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-col gap-2 sm:flex-row">
            <textarea
              rows={2}
              value={reply}
              onChange={(e) => setReply(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) sendReply();
              }}
              placeholder={thread ? "Reply in thread… (⌘↵ to send)" : `Message ${channel.label}… (⌘↵ to send)`}
              className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-950 p-2 text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500"
            />
            <button
              onClick={sendReply}
              disabled={sending || !reply.trim()}
              className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 sm:min-h-0"
            >
              <Send className="h-3.5 w-3.5" />
              {sending ? "Sending…" : thread ? "Reply" : "Send"}
            </button>
          </div>
          {error && <div className="text-[11px] text-rose-400">{error}</div>}
        </div>
      )}
    </div>
  );
}
