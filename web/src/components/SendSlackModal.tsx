// @ui-tokens
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, AlertTriangle, CheckCircle2, Loader2, MessagesSquare, RefreshCw, Send, Sparkles } from "lucide-react";
import { api } from "../api";
import type { SlackPrecheckFlag, SlackTemplate } from "../types";
import { SlackRecipientPicker } from "./SlackRecipientPicker";
import { VoiceTextarea } from "./DictationControls";
import { BlockKitPreview } from "./BlockKitPreview";
import { SlackMrkdwnPreview } from "./SlackMrkdwnPreview";
import { Dialog } from "./ui/Dialog";
import { Field } from "./ui/Field";
import { parseBlockKit } from "../lib/blockKit";
import { fillDate, placeholdersIn } from "../lib/slackText";

/** Prefill for replying in a Slack thread (e.g. from the Slack Sweep pane). */
export interface SlackReplyPrefill {
  recipientId: string;
  recipientLabel: string;
  body: string;
  /** Thread to reply in; dropped if the recipient is changed. */
  threadTs: string;
}

interface SendSlackModalProps {
  open: boolean;
  template: SlackTemplate | null;
  onClose: () => void;
  onSent: () => void;
  reply?: SlackReplyPrefill | null;
  /** Shown with `reply`: asks the front door for a fresh draft. */
  onRegenerate?: () => void;
  regenerating?: boolean;
}

export function SendSlackModal({
  open,
  template,
  onClose,
  onSent,
  reply = null,
  onRegenerate,
  regenerating = false,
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
  const [aiContext, setAiContext] = useState("");
  const [aiDrafting, setAiDrafting] = useState(false);
  const [aiError, setAiError] = useState("");
  const [allowPlaceholders, setAllowPlaceholders] = useState(false);
  const kit = useMemo(() => parseBlockKit(body), [body]);
  const missing = useMemo(() => placeholdersIn(body), [body]);
  const { data: directory } = useQuery({
    queryKey: ["slack-directory"],
    queryFn: api.slackDirectory,
    staleTime: 10 * 60_000,
    retry: false,
    enabled: open,
  });
  const people = useMemo(() => (directory?.items ?? []).filter((i) => i.kind === "person"), [directory]);

  useEffect(() => {
    if (open) {
      setRequestId(crypto.randomUUID());
      setRecipientId(reply?.recipientId || template?.recipient_id || "");
      setRecipientLabel(reply?.recipientLabel || template?.recipient_label || "");
      setBody(reply ? reply.body : fillDate(template?.body_template || ""));
      setAllowPlaceholders(false);
      setSentResult(null);
      setSending(false);
      setChecking(false);
      setWarnings([]);
      setWarnedBody(null);
      setAiContext("");
      setAiError("");
      setAiDrafting(false);
    }
  }, [open, template, reply]);
  const threadTs = reply && recipientId.trim() === reply.recipientId ? reply.threadTs : null;

  const handleAiDraft = async () => {
    if (!template || aiDrafting) return;
    setAiDrafting(true);
    setAiError("");
    try {
      const res = await api.draftSlackTemplate(template.id, aiContext.trim());
      setBody(res.body);
      setWarnings([]);
      setWarnedBody(null);
    } catch (e) {
      setAiError(e instanceof Error ? e.message : "AI draft failed");
    } finally {
      setAiDrafting(false);
    }
  };

  const handleSend = async () => {
    if (kit.kind === "invalid") return;
    if (!recipientId.trim() || !body.trim() || sending || checking || sentResult?.status === "sent") {
      return;
    }
    if (missing.length > 0 && !allowPlaceholders) return;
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
        thread_ts: threadTs,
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

  const blockedReason = !recipientId.trim()
    ? "Choose a recipient to send."
    : !body.trim()
      ? "Write a message to send."
      : kit.kind === "invalid"
        ? "Fix the Block Kit JSON to send."
        : missing.length > 0 && !allowPlaceholders
          ? `Fill in ${missing.map((n) => `{{${n}}}`).join(", ")} or tick "Send with placeholders anyway".`
          : aiDrafting
            ? "Wait for the draft to finish."
            : null;
  const sendDisabled = sending || checking || sentResult?.status === "sent" || blockedReason !== null;
  const to = recipientLabel.trim() || recipientId.trim();

  return (
    <Dialog
      open={open}
      onClose={onClose}
      label={reply ? "Reply in Slack thread" : template ? `Preview and send — ${template.name}` : "Compose Slack message"}
      footer={
        <>
          {blockedReason && sentResult?.status !== "sent" && (
            <p className="mr-auto min-w-0 text-caption text-fg-muted">{blockedReason}</p>
          )}
          <button
            onClick={onClose}
            className="control rounded-lg border border-line bg-line px-3 text-caption text-fg hover:bg-line/70"
          >
            Close
          </button>
          <button
            disabled={sendDisabled}
            onClick={handleSend}
            className="control inline-flex items-center justify-center gap-1.5 rounded-lg bg-success px-4 text-caption font-semibold text-surface hover:bg-success/90 disabled:opacity-50"
          >
            <Send aria-hidden className="h-3.5 w-3.5" />
            {checking
              ? "Checking..."
              : sending
                ? "Sending..."
                : sentResult?.status === "sent"
                  ? "Sent"
                  : warnings.length > 0 && warnedBody === body
                    ? "Send anyway"
                    : sentResult?.status === "failed"
                      ? "Retry send"
                      : to
                        ? `Confirm & send to ${to}`
                        : "Confirm & send"}
          </button>
        </>
      }
    >
      <div className="space-y-3 p-4">
        <p className="text-caption text-fg-muted">
          Sent once via <code className="text-fg">slackcli</code> (no auto-retry).
        </p>
        {reply && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent/25 bg-accent/5 px-3 py-2 text-caption">
            <span className="flex min-w-0 items-center gap-1.5 text-fg">
              <MessagesSquare aria-hidden className="h-3.5 w-3.5 shrink-0 text-accent" />
              {threadTs ? "Replies in the original thread." : "Recipient changed: posts as a new message."}
            </span>
            {onRegenerate && (
              <button
                onClick={onRegenerate}
                disabled={regenerating}
                className="control inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-caption text-fg hover:bg-line/60 disabled:opacity-50"
                title="Open a front-door chat that reads the live thread and drafts a fresh reply"
              >
                {regenerating ? <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw aria-hidden className="h-3.5 w-3.5" />}
                Regenerate in chat
              </button>
            )}
          </div>
        )}
        <div className="rounded-lg border border-line bg-surface p-3">
          <div className="flex flex-wrap items-center justify-between gap-1 text-caption text-fg-muted">
            <span>Recipient</span>
            {recipientId && (
              <span className="min-w-0 break-all font-mono text-success sm:truncate">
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

        {template?.ai_skill_id && (
          <div className="rounded-lg border border-accent/25 bg-accent/5 p-3">
            <div className="flex items-center gap-1.5 text-caption font-medium text-accent">
              <Sparkles aria-hidden className="h-3.5 w-3.5" /> Draft with {template.ai_skill_id}
            </div>
            <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-end">
              <Field label="PR / issue URL or notes" className="min-w-0 flex-1">
                <input
                  value={aiContext}
                  onChange={(e) => setAiContext(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleAiDraft()}
                  placeholder="PR / issue URL or notes for the skill"
                  className="control w-full rounded-lg border border-line bg-surface px-3 font-mono text-caption text-fg outline-none placeholder:text-fg-muted focus:border-accent"
                />
              </Field>
              <button
                onClick={handleAiDraft}
                disabled={aiDrafting}
                className="control inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-accent px-3 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-50"
              >
                {aiDrafting ? <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" /> : <Sparkles aria-hidden className="h-3.5 w-3.5" />}
                {aiDrafting ? "Drafting… (can take a minute)" : "Draft"}
              </button>
            </div>
            <p className="mt-1.5 text-caption text-fg-muted">
              Runs the skill in draft mode: it reads, but cannot post. You review below before sending.
            </p>
            {aiError && <p className="mt-1 text-caption text-danger">{aiError}</p>}
          </div>
        )}

        <Field
          label={kit.kind === "blocks" ? "Message (Block Kit JSON)" : "Message"}
          help={kit.kind === "blocks" ? undefined : "Slack mrkdwn: *bold*, _italic_, <@U123> mentions."}
        >
          <VoiceTextarea
            rows={7}
            value={body}
            placeholder="Write the message to send"
            onValueChange={(next) => {
              setBody(next);
              setWarnings([]);
              setWarnedBody(null);
            }}
            wrapperClassName="mt-1"
            className="w-full rounded-lg border border-line bg-surface p-3 font-mono text-caption text-fg outline-none placeholder:text-fg-muted focus:border-accent"
          />
        </Field>

        {kit.kind === "text" && body.trim() && (
          <div>
            <div className="mb-1 text-caption font-medium text-fg">Preview</div>
            <div className="rounded-lg border border-line bg-surface p-3">
              <SlackMrkdwnPreview text={body} people={people} />
            </div>
          </div>
        )}
        {kit.kind === "blocks" && <BlockKitPreview blocks={kit.blocks} />}
        {kit.kind === "invalid" && (
          <div role="alert" className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-caption text-danger">
            Block Kit JSON is invalid: {kit.error}
          </div>
        )}
        {missing.length > 0 && (
          <div className="space-y-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-caption text-warning">
            <div className="flex items-center gap-2">
              <AlertTriangle aria-hidden className="h-4 w-4 shrink-0" />
              <span>Unfilled placeholders: {missing.map((n) => `{{${n}}}`).join(", ")}</span>
            </div>
            <label className="hit-target flex items-center gap-2 text-fg">
              <input
                type="checkbox"
                checked={allowPlaceholders}
                onChange={(e) => setAllowPlaceholders(e.target.checked)}
              />
              Send with placeholders anyway
            </label>
          </div>
        )}

        {body.includes("<!here>") && (
          <div className="flex items-center gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-caption text-warning">
            <AlertTriangle aria-hidden className="h-4 w-4 shrink-0" />
            This message includes @here and will notify the entire channel.
          </div>
        )}

        {warnings.length > 0 && (
          <div className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-caption text-warning">
            <div className="flex items-center gap-2 font-medium">
              <AlertTriangle aria-hidden className="h-4 w-4 shrink-0" /> Check before sending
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
            role="status"
            className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-caption ${
              sentResult.status === "sent"
                ? "border-success/30 bg-success/10 text-success"
                : "border-danger/30 bg-danger/10 text-danger"
            }`}
          >
            {sentResult.status === "sent" ? (
              <CheckCircle2 aria-hidden className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle aria-hidden className="h-4 w-4 shrink-0" />
            )}
            <span>
              {sentResult.status === "sent" ? "Message posted to Slack." : `Failed: ${sentResult.error || "Unknown error"}`}
            </span>
          </div>
        )}
      </div>
    </Dialog>
  );
}
