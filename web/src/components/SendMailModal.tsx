// @ui-tokens
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, FilePen, RotateCcw, Send } from "lucide-react";
import { api } from "../api";
import type { MailAccount } from "../types";
import { Dialog } from "./ui/Dialog";
import { Field } from "./ui/Field";
import Select from "./Select";
import { useToast } from "../lib/toast";
import { extractVars, fill, hasPlaceholder, humanize, isValidEmail, parseAddrs } from "../lib/mailTemplate";

/** What the modal sends from: a saved template, or the editor's unsaved values. */
export interface MailTemplateDraft {
  /** Set when the template is saved; goes into the send log. */
  id?: string | null;
  name: string;
  account: string | null;
  to_addrs: string;
  cc_addrs: string;
  bcc_addrs: string;
  subject: string;
  body_template: string;
}

type FieldKey = "to" | "cc" | "bcc" | "subject" | "body";

interface SendMailModalProps {
  open: boolean;
  template: MailTemplateDraft | null;
  onClose: () => void;
  /** After a successful send or draft. */
  onDone: () => void;
}

const inputCls =
  "control w-full rounded-lg border border-line bg-surface px-3 text-caption text-fg outline-none placeholder:text-fg-muted focus:border-accent";

export function accountNames(accounts: MailAccount[] | undefined, current: string): string[] {
  const names = (accounts ?? []).filter((a) => a.enabled !== false).map((a) => a.name);
  return current && !names.includes(current) ? [current, ...names] : names;
}

/**
 * Fill a mail template's variables, check the final email and send it (or save it as a draft).
 * The To/Cc/Bcc/Subject/Body fields follow the variables until the user edits one; an edited field
 * keeps what was typed (with a Reset) so typing is never overwritten.
 */
export function SendMailModal({ open, template, onClose, onDone }: SendMailModalProps) {
  const toast = useToast();
  const [values, setValues] = useState<Record<string, string>>({});
  const [edited, setEdited] = useState<Partial<Record<FieldKey, string>>>({});
  const [account, setAccount] = useState("");
  const [requestId, setRequestId] = useState("");
  const [busy, setBusy] = useState<"send" | "draft" | null>(null);
  const [error, setError] = useState("");

  const { data: accounts, isError: accountsFailed } = useQuery({
    queryKey: ["mail-accounts"],
    queryFn: () => api.mailAccounts(false),
    staleTime: 10 * 60_000,
    retry: false,
    enabled: open,
  });

  const vars = useMemo(
    () =>
      template
        ? extractVars([template.to_addrs, template.cc_addrs, template.bcc_addrs, template.subject, template.body_template])
        : [],
    [template],
  );

  // One request id per open: a double click or a retry after a lost response cannot send twice.
  useEffect(() => {
    if (!open || !template) return;
    setRequestId(crypto.randomUUID());
    setValues(Object.fromEntries(vars.map((v) => [v.name, v.default ?? ""])));
    setEdited({});
    setAccount(template.account ?? "");
    setBusy(null);
    setError("");
  }, [open, template, vars]);

  const derived: Record<FieldKey, string> = useMemo(() => {
    if (!template) return { to: "", cc: "", bcc: "", subject: "", body: "" };
    return {
      to: fill(template.to_addrs, values),
      cc: fill(template.cc_addrs, values),
      bcc: fill(template.bcc_addrs, values),
      subject: fill(template.subject, values),
      body: fill(template.body_template, values),
    };
  }, [template, values]);
  const current = (k: FieldKey) => edited[k] ?? derived[k];

  const to = parseAddrs(current("to"));
  const cc = parseAddrs(current("cc"));
  const bcc = parseAddrs(current("bcc"));
  const subject = current("subject");
  const body = current("body");
  const badAddr = (list: string[]) => list.find((a) => !isValidEmail(a));

  const emptyVars = vars.filter((v) => (values[v.name] ?? "").trim() === "" && v.default === undefined).map((v) => v.name);
  const fieldError = (label: string, list: string[]) => {
    const bad = badAddr(list);
    return bad ? `${label}: "${bad}" is not a valid address` : null;
  };
  const toError = to.length > 0 ? fieldError("To", to) : null;
  const ccError = fieldError("Cc", cc);
  const bccError = fieldError("Bcc", bcc);
  const leftover = [current("to"), current("cc"), current("bcc"), subject, body].some(hasPlaceholder);
  const blockedReason =
    emptyVars.length > 0
      ? `Fill in ${emptyVars.map((n) => humanize(n)).join(", ")}.`
      : to.length === 0
        ? "Add at least one To address."
        : toError || ccError || bccError
          ? "Fix the highlighted addresses."
          : !subject.trim()
            ? "Add a subject."
            : leftover
              ? "A {{placeholder}} is still in the email."
              : null;

  const submit = async (mode: "send" | "draft") => {
    if (!template || busy || blockedReason) return;
    setBusy(mode);
    setError("");
    try {
      await api.sendMail({
        request_id: requestId,
        template_id: template.id ?? null,
        account: account || null,
        to,
        cc,
        bcc,
        subject,
        body,
        mode,
      });
      toast.info(mode === "send" ? `Sent to ${to.join(", ")}` : "Draft saved in Mail");
      onDone();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Sending failed");
    } finally {
      setBusy(null);
    }
  };

  const edit = (k: FieldKey, v: string) => setEdited((cur) => ({ ...cur, [k]: v }));
  const reset = (k: FieldKey) =>
    setEdited((cur) => {
      const next = { ...cur };
      delete next[k];
      return next;
    });
  const resetBtn = (k: FieldKey) =>
    edited[k] !== undefined ? (
      <button
        type="button"
        onClick={() => reset(k)}
        className="hit-target mt-1 inline-flex items-center gap-1 rounded-md px-1 text-caption font-normal text-accent hover:bg-accent/10"
      >
        <RotateCcw aria-hidden className="h-3 w-3" /> Reset to template
      </button>
    ) : null;

  const names = accountNames(accounts?.accounts, account);

  return (
    <Dialog
      open={open && template !== null}
      onClose={onClose}
      label={template ? `Send email — ${template.name || "Untitled"}` : "Send email"}
      footer={
        <>
          {blockedReason && <p className="mr-auto min-w-0 text-caption text-fg-muted">{blockedReason}</p>}
          <button
            onClick={onClose}
            className="control rounded-lg border border-line bg-line px-3 text-caption text-fg hover:bg-line/70"
          >
            Cancel
          </button>
          <button
            disabled={busy !== null || blockedReason !== null}
            onClick={() => submit("draft")}
            className="control inline-flex items-center justify-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-caption text-fg hover:bg-line/60 disabled:opacity-50"
          >
            <FilePen aria-hidden className="h-3.5 w-3.5" />
            {busy === "draft" ? "Saving draft..." : "Save as draft"}
          </button>
          <button
            disabled={busy !== null || blockedReason !== null}
            onClick={() => submit("send")}
            className="control inline-flex items-center justify-center gap-1.5 rounded-lg bg-accent px-4 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-50"
          >
            <Send aria-hidden className="h-3.5 w-3.5" />
            {busy === "send" ? "Sending..." : "Send"}
          </button>
        </>
      }
    >
      <div className="space-y-4 px-4 py-3">
        {error && (
          <div role="alert" className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-caption text-danger">
            <AlertCircle aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0 break-words">{error}</span>
          </div>
        )}

        {vars.length > 0 && (
          <section aria-label="Fill in" className="space-y-3 rounded-lg border border-line bg-raised p-3">
            <h3 className="text-body font-semibold text-fg">Fill in</h3>
            <div className="grid gap-3 sm:grid-cols-2">
              {vars.map((v) => (
                <Field key={v.name} label={humanize(v.name)} required={v.default === undefined}>
                  <input
                    value={values[v.name] ?? ""}
                    onChange={(e) => setValues((cur) => ({ ...cur, [v.name]: e.target.value }))}
                    placeholder={v.default ?? ""}
                    className={inputCls}
                  />
                </Field>
              ))}
            </div>
          </section>
        )}

        <section aria-label="Email" className="space-y-3">
          <Field label="From account" help={accountsFailed ? "Could not read Mail accounts; the default account is used." : undefined}>
            <Select value={account} onChange={(e) => setAccount(e.target.value)} className={inputCls}>
              <option value="">Mail default</option>
              {names.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </Select>
          </Field>
          <div>
            <Field label="To" error={toError} help="Separate addresses with commas.">
              <input value={current("to")} onChange={(e) => edit("to", e.target.value)} className={`${inputCls} font-mono`} />
            </Field>
            {resetBtn("to")}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Field label="Cc" error={ccError}>
                <input value={current("cc")} onChange={(e) => edit("cc", e.target.value)} className={`${inputCls} font-mono`} />
              </Field>
              {resetBtn("cc")}
            </div>
            <div>
              <Field label="Bcc" error={bccError}>
                <input value={current("bcc")} onChange={(e) => edit("bcc", e.target.value)} className={`${inputCls} font-mono`} />
              </Field>
              {resetBtn("bcc")}
            </div>
          </div>
          <div>
            <Field label="Subject">
              <input value={subject} onChange={(e) => edit("subject", e.target.value)} className={inputCls} />
            </Field>
            {resetBtn("subject")}
          </div>
          <div>
            <Field label="Message" help="Plain text.">
              <textarea
                rows={10}
                value={body}
                onChange={(e) => edit("body", e.target.value)}
                className="w-full rounded-lg border border-line bg-surface p-3 font-mono text-caption text-fg outline-none placeholder:text-fg-muted focus:border-accent"
              />
            </Field>
            {resetBtn("body")}
          </div>
        </section>
      </div>
    </Dialog>
  );
}
