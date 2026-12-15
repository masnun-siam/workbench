// @ui-tokens
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, DoorOpen, ExternalLink, Loader2, X } from "lucide-react";
import { api } from "../api";
import type { RunEventRecord } from "../types";
import { openFrontdoorChat } from "../lib/mentions";
import { openHref } from "../lib/urlState";
import { MarkdownContent } from "./MarkdownContent";

function parse(json: string): Record<string, unknown> {
  try {
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * The reply to one `@frontdoor` turn: the assistant text after the chat's last user message
 * sent at or before `sentAt` (the run records its event right after starting the turn).
 */
export function frontdoorTurn(events: RunEventRecord[], sentAt: string) {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  // Compare as times: RFC 3339 strings with different fraction lengths do not sort as text.
  const sent = Date.parse(sentAt);
  let start = -1;
  sorted.forEach((e, i) => {
    if (e.event_type === "user_message" && Date.parse(e.created_at) <= sent) start = i;
  });
  if (start < 0) return { found: false, latest: false, reply: "", error: "" };
  let end = sorted.length;
  for (let i = start + 1; i < sorted.length; i++) {
    if (sorted[i].event_type === "user_message") {
      end = i;
      break;
    }
  }
  // Deltas stream the text that a final `assistant` event repeats: keep the last full message
  // when there is one, else the deltas joined.
  let full = "";
  let deltas = "";
  let error = "";
  for (const e of sorted.slice(start + 1, end)) {
    const p = parse(e.payload_json);
    const text = String(p.text ?? "");
    if (e.event_type === "assistant") full = full ? `${full}\n\n${text}` : text;
    else if (e.event_type === "assistant_delta") deltas += text;
    else if (e.event_type === "result" && p.is_error) error = String(p.result ?? p.error ?? "The turn failed");
  }
  return { found: true, latest: end === sorted.length, reply: (full || deltas).trim(), error };
}

/** Inline card for a `frontdoor_request` run event: status, reply, approvals, link to the chat. */
export function FrontdoorRequestCard({ event }: { event: RunEventRecord }) {
  const payload = parse(event.payload_json);
  const chatId = String(payload.chat_id ?? "");
  const text = String(payload.text ?? "");
  const qc = useQueryClient();
  const [acting, setActing] = useState<string | null>(null);
  const [actError, setActError] = useState("");

  const chat = useQuery({
    queryKey: ["frontdoor-request", chatId],
    queryFn: async () => {
      const [run, events] = await Promise.all([api.getRun(chatId), api.getRunEvents(chatId)]);
      return { run, events };
    },
    enabled: Boolean(chatId),
    refetchInterval: (q) => (q.state.data?.run.status === "running" ? 1500 : false),
  });
  const turn = chat.data ? frontdoorTurn(chat.data.events, event.created_at) : null;
  const working = Boolean(turn?.latest && chat.data?.run.status === "running");
  const failed = Boolean(turn?.error) || Boolean(turn?.latest && chat.data?.run.status === "failed" && !turn.reply);

  const confirmations = useQuery({
    queryKey: ["frontdoor-request-confirmations", chatId],
    queryFn: () => api.mcpConfirmations(chatId),
    enabled: Boolean(chatId && turn?.latest),
    refetchInterval: working ? 2000 : 10_000,
  });
  const pending = turn?.latest ? (confirmations.data ?? []) : [];

  const decide = async (token: string, approve: boolean) => {
    setActing(token);
    setActError("");
    try {
      if (approve) await api.mcpApprove(token);
      else await api.mcpDeny(token);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["frontdoor-request-confirmations", chatId] }),
        qc.invalidateQueries({ queryKey: ["frontdoor-request", chatId] }),
      ]);
    } catch (e) {
      setActError(e instanceof Error ? e.message : "Failed");
    } finally {
      setActing(null);
    }
  };

  const status = !chatId
    ? "Not sent"
    : chat.isError
      ? "Chat not found"
      : working
        ? "Working…"
        : failed
          ? "Failed"
          : turn?.found
            ? "Done"
            : "Sent";

  return (
    <div className="rounded-lg border border-accent/25 bg-raised/60 px-3.5 py-2.5">
      <div className="flex items-center gap-1.5 text-caption font-semibold text-accent">
        <DoorOpen className="h-3.5 w-3.5" aria-hidden />
        Sent to frontdoor
        <span className="font-normal text-fg-muted">· not shown to the agent</span>
        <span
          className={`ml-auto inline-flex items-center gap-1 font-medium ${
            failed ? "text-danger" : working ? "text-warning" : "text-fg-muted"
          }`}
        >
          {working && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
          {status}
        </span>
      </div>
      <div className="mt-1 whitespace-pre-wrap font-mono text-caption text-fg">{text}</div>
      {turn?.reply && (
        <div className="mt-2 border-t border-line pt-2">
          <MarkdownContent content={turn.reply} compact onLinkClick={(href) => openHref(href, { push: true })} />
        </div>
      )}
      {turn?.error && !turn.reply && <div className="mt-1.5 text-caption text-danger">{turn.error}</div>}
      {pending.length > 0 && (
        <div className="mt-2 space-y-1.5 border-t border-line pt-2">
          {pending.map((c) => (
            <div key={c.token} className="flex flex-wrap items-center gap-2 text-caption">
              <span className="min-w-0 flex-1 text-fg">{c.summary}</span>
              <button
                type="button"
                disabled={acting !== null}
                onClick={() => void decide(c.token, true)}
                className="inline-flex items-center gap-1 rounded-md bg-accent px-2 py-1 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-50"
              >
                <Check className="h-3 w-3" aria-hidden /> Approve
              </button>
              <button
                type="button"
                disabled={acting !== null}
                onClick={() => void decide(c.token, false)}
                className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-caption text-fg-muted hover:text-fg disabled:opacity-50"
              >
                <X className="h-3 w-3" aria-hidden /> Deny
              </button>
            </div>
          ))}
          {actError && <div className="text-caption text-danger">{actError}</div>}
        </div>
      )}
      {chatId && (
        <button
          type="button"
          onClick={() => openFrontdoorChat(chatId)}
          className="mt-2 inline-flex items-center gap-1 text-caption text-fg-muted hover:text-fg"
        >
          <ExternalLink className="h-3 w-3" aria-hidden /> Open in frontdoor
        </button>
      )}
    </div>
  );
}
