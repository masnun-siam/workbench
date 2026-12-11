import { useEffect, useState } from "react";
import { AlertCircle, AlertTriangle, CheckCircle2, Send, X } from "lucide-react";
import { api } from "../api";
import type { SlackPrecheckFlag, SlackTemplate } from "../types";
import { SlackRecipientPicker } from "./SlackRecipientPicker";

interface SendSlackModalProps {
  open: boolean;
  template: SlackTemplate | null;
  onClose: () => void;
  onSent: () => void;
}

export function SendSlackModal({
  open,
  template,
  onClose,
  onSent,
}: SendSlackModalProps) {
  const [recipientId, setRecipientId] = useState("");
  const [recipientLabel, setRecipientLabel] = useState("");
  const [body, setBody] = useState("");
  const [requestId, setRequestId] = useState("");
  const [sending, setSending] = useState(false);
  const [checking, setChecking] = useState(false);
  /** jev pre-send warnings for `warnedBody`; a second click sends anyway */
  const [warnings, setWarnings] = useState<SlackPrecheckFlag[]>([]);
  const [warnedBody, setWarnedBody] = useState<string | null>(null);
  const [sentResult, setSentResult] = useState<{ status: string; error?: string | null } | null>(null);

  useEffect(() => {
    if (open) {
      setRequestId(crypto.randomUUID());
      setRecipientId(template?.recipient_id || "");
      setRecipientLabel(template?.recipient_label || "");
      const today = new Date().toLocaleDateString("en-GB", {
        day: "numeric",
        month: "long",
        year: "numeric",
      });
      setBody((template?.body_template || "").replaceAll("{{date}}", today));
      setSentResult(null);
      setSending(false);
      setChecking(false);
      setWarnings([]);
      setWarnedBody(null);
    }
  }, [open, template]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleSend = async () => {
    if (!recipientId.trim() || !body.trim() || sending || checking || sentResult?.status === "sent") {
      return;
    }
    // jev pre-send check (advisory): warn once per body, then "Send anyway". Any failure sends as before.
    if (warnedBody !== body) {
      setChecking(true);
      try {
        const res = await api.slackPrecheck({ channel: recipientLabel.trim() || recipientId.trim(), text: body });
        if (res.available && res.flags.length > 0) {
          setWarnings(res.flags);
          setWarnedBody(body);
          return;
        }
      } catch {
        /* send as today */
      } finally {
        setChecking(false);
      }
    }
    setWarnings([]);
    const activeRequestId =
      sentResult?.status === "failed" ? crypto.randomUUID() : requestId;
    if (activeRequestId !== requestId) {
      setRequestId(activeRequestId);
    }
    setSending(true);
    try {
      const res = await api.sendSlack({
        request_id: activeRequestId,
        template_id: template?.id || null,
        recipient_id: recipientId.trim(),
        recipient_label: recipientLabel.trim() || recipientId.trim(),
        body,
      });
      setSentResult({ status: res.status, error: res.error_text });
      onSent();
    } catch (e) {
      setSentResult({
        status: "failed",
        error: e instanceof Error ? e.message : "Failed to send",
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[92dvh] sm:max-h-[90dvh] w-full max-w-xl animate-sheet flex-col overflow-hidden rounded-t-2xl sm:rounded-xl border border-zinc-800 bg-zinc-900 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-800/60 bg-zinc-900 px-4 pt-4 pb-3 sm:border-0 sm:px-5 sm:pt-5 sm:pb-0">
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold text-zinc-100">
              {template ? `Preview & Send — ${template.name}` : "Compose Slack Message"}
            </h3>
            <p className="text-xs text-zinc-400">
              Sent once via <code className="text-zinc-300">slackcli</code> (no auto-retry).
            </p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="shrink-0 rounded-lg p-2.5 sm:p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pt-3 pb-3 sm:px-5 sm:pt-4 sm:pb-0">
          <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-3">
            <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-zinc-400">
              <span>Recipient</span>
              {recipientId && (
                <span className="min-w-0 break-all font-mono text-emerald-300 sm:truncate">
                  {recipientLabel || recipientId} ({recipientId})
                </span>
              )}
            </div>
            <div className="mt-2">
              <SlackRecipientPicker
                recipientId={recipientId}
                recipientLabel={recipientLabel}
                onChange={(id, label) => {
                  setRecipientId(id);
                  setRecipientLabel(label);
                }}
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-400">
              Message Preview (Slack mrkdwn)
            </label>
            <textarea
              rows={7}
              value={body}
              onChange={(e) => {
                setBody(e.target.value);
                setWarnings([]);
                setWarnedBody(null);
              }}
              className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs text-zinc-100 outline-none focus:border-indigo-500"
            />
          </div>

          {body.includes("<!here>") && (
            <div className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              This message includes @here and will notify the entire channel.
            </div>
          )}

          {warnings.length > 0 && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              <div className="flex items-center gap-2 font-medium">
                <AlertTriangle className="h-4 w-4 shrink-0" /> Check before sending
              </div>
              <ul className="mt-1.5 space-y-0.5 pl-6">
                {warnings.map((w) => (
                  <li key={w.id} className="list-disc" title={`jev ${w.p.toFixed(2)}`}>
                    {w.label}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {sentResult && (
            <div
              className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
                sentResult.status === "sent"
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                  : "border-rose-500/30 bg-rose-500/10 text-rose-300"
              }`}
            >
              {sentResult.status === "sent" ? (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              ) : (
                <AlertCircle className="h-4 w-4 shrink-0" />
              )}
              <span>
                {sentResult.status === "sent"
                  ? "Message posted to Slack."
                  : `Failed: ${sentResult.error || "Unknown error"}`}
              </span>
            </div>
          )}
        </div>

        <div className="flex shrink-0 flex-col-reverse gap-2 border-t border-zinc-800/60 bg-zinc-900 px-4 pt-3 pb-sheet sm:mt-5 sm:flex-row sm:justify-end sm:border-0 sm:px-5 sm:pt-0 sm:pb-5">
          <button
            onClick={onClose}
            className="min-h-11 w-full rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs text-zinc-200 hover:bg-zinc-700 sm:min-h-0 sm:w-auto"
          >
            Close
          </button>
          <button
            disabled={
              sending ||
              checking ||
              !recipientId.trim() ||
              !body.trim() ||
              sentResult?.status === "sent"
            }
            onClick={handleSend}
            className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 sm:min-h-0 sm:w-auto py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" />
            {checking
              ? "Checking..."
              : sending
              ? "Sending..."
              : sentResult?.status === "sent"
                ? "Sent"
                : warnings.length > 0 && warnedBody === body
                  ? "Send anyway"
                  : sentResult?.status === "failed"
                    ? "Retry Send"
                    : "Confirm & Send"}
          </button>
        </div>
      </div>
    </div>
  );
}
