// @ui-tokens
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, AlertTriangle, CheckCircle2, Clock, FilePen, Loader2, MessagesSquare, RefreshCw, Send, Sparkles } from "lucide-react";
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
import { formatFullTime } from "../lib/format";

/** Prefill for replying in a Slack thread (e.g. from the Slack Sweep pane). */
export interface SlackReplyPrefill {
  recipientId: string;
  recipientLabel: string;
  body: string;
  /** Thread to reply in; dropped if the recipient is changed. */
  threadTs: string;
}

/** now: post it; draft: unsent draft in the Slack composer; later: Workbench posts it at a set time. */
export type SlackDelivery = "now" | "draft" | "later";

/** `datetime-local` value for `d` in local time. */
export function toLocalInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Tomorrow 09:00 local. */
export function tomorrowNine(now = new Date()): Date {
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d;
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
  const qc = useQueryClient();
  const [delivery, setDelivery] = useState<SlackDelivery>("now");
  const [postAt, setPostAt] = useState("");
  const kit = useMemo(() => parseBlockKit(body), [body]);
  const missing = useMemo(() => placeholdersIn(body), [body]);
  const { data: directory } = useQuery({
    queryKey: ["slack-directory"],
    queryFn: api.slackDirectory,
    staleTime: 10 * 60_000,
    retry: false,
    enabled: open,
  });
  const people = useMemo(() => (directory?.items ?? []).filter((i) => i.kind === "person" || i.kind === "group"), [directory]);

  useEffect(() => {
    if (open) {
      setRequestId(crypto.randomUUID());
      setRecipientId(reply?.recipientId || template?.recipient_id || "");
      setRecipientLabel(reply?.recipientLabel || template?.recipient_label || "");
      setBody(reply ? reply.body : fillDate(template?.body_template || ""));
      setAllowPlaceholders(false);
      // A reply prefilled by the sweep was written by an agent: land it as a draft by default.
      setDelivery(reply ? "draft" : "now");
      setPostAt(toLocalInput(new Date(Date.now() + 60 * 60_000)));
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
    const target = {
      recipient_id: recipientId.trim(),
      recipient_label: recipientLabel.trim() || recipientId.trim(),
      body,
      thread_ts: threadTs,
    };
    try {
      if (delivery === "draft") {
        const res = await api.draftSlack({ ...target, template_id: template?.id || null });
        setSentResult({ status: res.status });
        onSent();
        return;
      }
      if (delivery === "later") {
        await api.scheduleSlack({ ...target, post_at: new Date(postAt).toISOString() });
        setSentResult({ status: "scheduled" });
        qc.invalidateQueries({ queryKey: ["slack-scheduled"] });
        onSent();
        return;
      }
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
        error: e instanceof Error ? e.message : delivery === "draft" ? "Failed to create the draft" : "Failed to send",
      });
    } finally {
      setSending(false);
    }
  };

  const laterTime = postAt ? new Date(postAt) : null;
  const done = sentResult !== null && sentResult.status !== "failed";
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
            : delivery === "draft" && kit.kind === "blocks"
              ? "Slack drafts take plain text only: send Block Kit now or later."
              : delivery === "later" && (!laterTime || Number.isNaN(laterTime.getTime()) || laterTime.getTime() <= Date.now())
                ? "Pick a send time in the future."
                : null;
  const sendDisabled = sending || checking || done || blockedReason !== null;
  const to = recipientLabel.trim() || recipientId.trim();

  return (
    <Dialog
      open={open}
      onClose={onClose}
      label={reply ? "Reply in Slack thread" : template ? `Preview and send — ${template.name}` : "Compose Slack message"}
      footer={
        <>
          {blockedReason && !done && (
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
            {delivery === "draft" ? (
              <FilePen aria-hidden className="h-3.5 w-3.5" />
            ) : delivery === "later" ? (
              <Clock aria-hidden className="h-3.5 w-3.5" />
            ) : (
              <Send aria-hidden className="h-3.5 w-3.5" />
            )}
            {checking
              ? "Checking..."
              : sending
                ? delivery === "draft" ? "Creating draft..." : delivery === "later" ? "Scheduling..." : "Sending..."
                : sentResult?.status === "sent"
                  ? "Sent"
                  : sentResult?.status === "drafted"
                    ? "Draft created"
                    : sentResult?.status === "scheduled"
                      ? "Scheduled"
                      : warnings.length > 0 && warnedBody === body
                        ? delivery === "now" ? "Send anyway" : "Continue anyway"
                        : sentResult?.status === "failed"
                          ? "Retry"
                          : delivery === "draft"
                            ? "Create Slack draft"
                            : delivery === "later"
                              ? "Schedule send"
                              : to
                                ? `Confirm & send to ${to}`
                                : "Confirm & send"}
          </button>
        </>
      }
    >
      <div className="space-y-3 p-4">
        <div role="radiogroup" aria-label="Delivery" className="flex flex-wrap gap-1.5">
          {(
            [
              ["now", "Send now", "Posts once via slackcli (no auto-retry)."],
              ["draft", "Slack draft", "Puts it in your Slack composer, unsent, to review and send from Slack."],
              ["later", "Send later", "Workbench posts it at the time you pick; it must be running then."],
            ] as const
          ).map(([value, label, title]) => (
            <button
              key={value}
              role="radio"
              aria-checked={delivery === value}
              title={title}
              disabled={done}
              onClick={() => setDelivery(value)}
              className={`control rounded-lg border px-3 text-caption ${
                delivery === value
                  ? "border-accent bg-accent/10 font-medium text-accent"
                  : "border-line bg-surface text-fg hover:bg-line/60"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="text-caption text-fg-muted">
          {delivery === "now" && <>Sent once via <code className="text-fg">slackcli</code> (no auto-retry).</>}
          {delivery === "draft" && "Lands in your Slack composer, unsent. Review and send it from Slack."}
          {delivery === "later" && "Workbench posts it at this time. It must be running then; more than 6 hours late counts as missed."}
        </p>
        {delivery === "later" && (
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Send at">
              <input
                type="datetime-local"
                value={postAt}
                onChange={(e) => setPostAt(e.target.value)}
                className="control rounded-lg border border-line bg-surface px-3 text-caption text-fg outline-none focus:border-accent"
              />
            </Field>
            {(
              [
                ["In 1 hour", () => new Date(Date.now() + 60 * 60_000)],
                ["In 3 hours", () => new Date(Date.now() + 3 * 60 * 60_000)],
                ["Tomorrow 9:00", () => tomorrowNine()],
              ] as const
            ).map(([label, at]) => (
              <button
                key={label}
                onClick={() => setPostAt(toLocalInput(at()))}
                className="control rounded-lg border border-line bg-surface px-2.5 text-caption text-fg hover:bg-line/60"
              >
                {label}
              </button>
            ))}
          </div>
        )}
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
              done
                ? "border-success/30 bg-success/10 text-success"
                : "border-danger/30 bg-danger/10 text-danger"
            }`}
          >
            {done ? (
              <CheckCircle2 aria-hidden className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle aria-hidden className="h-4 w-4 shrink-0" />
            )}
            <span>
              {sentResult.status === "sent"
                ? "Message posted to Slack."
                : sentResult.status === "drafted"
                  ? "Draft is in your Slack composer. Open Slack to review and send it."
                  : sentResult.status === "scheduled"
                    ? `Scheduled for ${laterTime ? formatFullTime(laterTime.toISOString()) : postAt}. Cancel it under Slack → Send later.`
                    : `Failed: ${sentResult.error || "Unknown error"}`}
            </span>
          </div>
        )}
      </div>
    </Dialog>
  );
}
