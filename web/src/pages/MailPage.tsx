// @ui-tokens
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, ArrowDown, ArrowUp, Mail, Plus, RefreshCw, Send, Trash2 } from "lucide-react";
import { api } from "../api";
import { SendMailModal, accountNames, type MailTemplateDraft } from "../components/SendMailModal";
import Select from "../components/Select";
import { AppLink } from "../components/ui/AppLink";
import { Field } from "../components/ui/Field";
import { IconButton } from "../components/ui/IconButton";
import { DetailNotFound, ListDetail } from "../components/ui/ListDetail";
import { EmptyState, ErrorState } from "../components/ui/ListState";
import { PageHeader } from "../components/ui/PageHeader";
import { useConfirm } from "../lib/confirm";
import { formatFullTime, formatTime } from "../lib/format";
import { useToast } from "../lib/toast";
import { closeView, navigate, useUrlParam } from "../lib/urlState";
import type { MailSendLog, MailTemplate, MailTemplateInput } from "../types";

const NEW = "new";
const UNCATEGORISED = "Uncategorised";
const inputCls =
  "control w-full rounded-lg border border-line bg-surface px-3 text-caption text-fg outline-none placeholder:text-fg-muted focus:border-accent";

const toInput = (t: MailTemplate): MailTemplateInput => ({
  name: t.name,
  category: t.category,
  account: t.account,
  to_addrs: t.to_addrs,
  cc_addrs: t.cc_addrs,
  bcc_addrs: t.bcc_addrs,
  subject: t.subject,
  body_template: t.body_template,
  sort_order: t.sort_order,
});

/** Templates grouped by category, groups in the order their first template appears. */
export function groupByCategory(templates: MailTemplate[]): { category: string; items: MailTemplate[] }[] {
  const groups: { category: string; items: MailTemplate[] }[] = [];
  for (const t of templates) {
    const category = t.category.trim() || UNCATEGORISED;
    const g = groups.find((x) => x.category === category);
    if (g) g.items.push(t);
    else groups.push({ category, items: [t] });
  }
  return groups;
}

export function MailPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const [selected] = useUrlParam("template");
  const [sendDraft, setSendDraft] = useState<MailTemplateDraft | null>(null);
  const [reorderError, setReorderError] = useState("");

  const templatesQ = useQuery({ queryKey: ["mail-templates"], queryFn: api.listMailTemplates });
  const sendsQ = useQuery({ queryKey: ["mail-sends"], queryFn: () => api.mailSends(50) });
  const templates = useMemo(() => templatesQ.data ?? [], [templatesQ.data]);
  const groups = useMemo(() => groupByCategory(templates), [templates]);
  const found = selected && selected !== NEW ? templates.find((t) => t.id === selected) : undefined;
  const notFound = Boolean(selected && selected !== NEW && templatesQ.isSuccess && !found);

  const refreshTemplates = () => qc.invalidateQueries({ queryKey: ["mail-templates"] });

  /** Swaps a template with its neighbour in the list, then renumbers whatever changed. */
  const move = async (t: MailTemplate, dir: -1 | 1) => {
    const order = groups.flatMap((g) => g.items);
    const group = groups.find((g) => g.items.some((x) => x.id === t.id))!;
    const gi = group.items.findIndex((x) => x.id === t.id);
    const other = group.items[gi + dir];
    if (!other) return;
    const next = [...order];
    const a = next.findIndex((x) => x.id === t.id);
    const b = next.findIndex((x) => x.id === other.id);
    [next[a], next[b]] = [next[b], next[a]];
    setReorderError("");
    try {
      await Promise.all(
        next.flatMap((x, i) => ((i + 1) * 10 !== x.sort_order ? [api.updateMailTemplate(x.id, { ...toInput(x), sort_order: (i + 1) * 10 })] : [])),
      );
    } catch (e) {
      setReorderError(e instanceof Error ? e.message : "Could not reorder");
    }
    refreshTemplates();
  };

  const list = (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-2">
      {!selected && <PageHeader title="Mail" hideTitle />}
      <AppLink
        tab="mail"
        params={{ template: NEW }}
        className="control flex w-full items-center justify-center gap-1.5 rounded-lg bg-accent px-3 text-caption font-semibold text-surface hover:bg-accent/90"
      >
        <Plus aria-hidden className="h-3.5 w-3.5" /> New template
      </AppLink>
      {reorderError && <p role="alert" className="px-1 text-caption text-danger">{reorderError}</p>}

      {templatesQ.isError ? (
        <ErrorState message="Could not load templates." onRetry={() => templatesQ.refetch()} />
      ) : templatesQ.isSuccess && templates.length === 0 ? (
        <EmptyState title="No email templates yet" body="Create one with {{variables}}, then fill it in and send it from Apple Mail." />
      ) : (
        groups.map((g) => (
          <section key={g.category} aria-label={g.category} className="space-y-1">
            <h2 className="flex items-center gap-1.5 px-2 py-1 text-caption font-semibold text-fg-muted">
              <Mail className="h-3.5 w-3.5" aria-hidden /> {g.category}
            </h2>
            {g.items.map((t, i) => (
              <div key={t.id} className="flex items-center gap-0.5">
                <AppLink
                  tab="mail"
                  params={{ template: t.id }}
                  aria-current={found?.id === t.id ? "page" : undefined}
                  className={`hit-target flex min-w-0 flex-1 items-center rounded-lg px-2.5 py-1.5 text-left text-body ${
                    found?.id === t.id ? "bg-accent/15 text-accent" : "text-fg hover:bg-line"
                  }`}
                >
                  <span className="truncate">{t.name}</span>
                </AppLink>
                <IconButton label={`Move ${t.name} up`} disabled={i === 0} onClick={() => move(t, -1)}>
                  <ArrowUp className="h-3.5 w-3.5" aria-hidden />
                </IconButton>
                <IconButton label={`Move ${t.name} down`} disabled={i === g.items.length - 1} onClick={() => move(t, 1)}>
                  <ArrowDown className="h-3.5 w-3.5" aria-hidden />
                </IconButton>
              </div>
            ))}
          </section>
        ))
      )}

      <RecentSends sends={sendsQ.data} failed={sendsQ.isError} templates={templates} onRefresh={() => sendsQ.refetch()} />
    </div>
  );

  const detail = notFound ? (
    <>
      <PageHeader title="Mail" hideTitle />
      <DetailNotFound what="Template" id={selected ?? ""} onBack={() => closeView("template")} />
    </>
  ) : selected === NEW || found ? (
    <TemplateEditor
      key={found?.id ?? NEW}
      template={found ?? null}
      onSaved={(t) => {
        refreshTemplates();
        toast.info("Template saved");
        if (selected !== t.id) navigate("mail", { template: t.id });
      }}
      onDeleted={() => {
        refreshTemplates();
        closeView("template");
      }}
      onSend={setSendDraft}
    />
  ) : (
    <>
      <PageHeader title="Mail" hideTitle />
      <EmptyState
        title="Pick a template"
        body="Choose one on the left to edit or send it, or create a new one. Variables like {{client_name}} become fields when you send."
      />
    </>
  );

  return (
    <>
      <ListDetail
        list={list}
        detail={detail}
        hasSelection={Boolean(selected)}
        onBack={() => closeView("template")}
        listLabel="templates"
        collapsible={{ key: "mail" }}
        listWidth={340}
      />
      <SendMailModal
        open={sendDraft !== null}
        template={sendDraft}
        onClose={() => setSendDraft(null)}
        onDone={() => qc.invalidateQueries({ queryKey: ["mail-sends"] })}
      />
    </>
  );
}

function TemplateEditor({
  template,
  onSaved,
  onDeleted,
  onSend,
}: {
  template: MailTemplate | null;
  onSaved: (t: MailTemplate) => void;
  onDeleted: () => void;
  onSend: (draft: MailTemplateDraft) => void;
}) {
  const confirm = useConfirm();
  const qc = useQueryClient();
  const [form, setForm] = useState<MailTemplateInput>(() =>
    template
      ? toInput(template)
      : { name: "", category: "", account: null, to_addrs: "", cc_addrs: "", bcc_addrs: "", subject: "", body_template: "" },
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const set = <K extends keyof MailTemplateInput>(k: K, v: MailTemplateInput[K]) => setForm((f) => ({ ...f, [k]: v }));

  const accountsQ = useQuery({
    queryKey: ["mail-accounts"],
    queryFn: () => api.mailAccounts(false),
    staleTime: 10 * 60_000,
    retry: false,
  });
  const [refreshing, setRefreshing] = useState(false);
  const refreshAccounts = async () => {
    setRefreshing(true);
    try {
      qc.setQueryData(["mail-accounts"], await api.mailAccounts(true));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read Mail accounts");
    } finally {
      setRefreshing(false);
    }
  };
  const { data: templates } = useQuery({ queryKey: ["mail-templates"], queryFn: api.listMailTemplates });
  const categories = useMemo(
    () => [...new Set((templates ?? []).map((t) => t.category.trim()).filter(Boolean))],
    [templates],
  );
  const names = accountNames(accountsQ.data?.accounts, form.account ?? "");

  const dirty = template ? JSON.stringify({ ...toInput(template), sort_order: 0 }) !== JSON.stringify({ ...form, sort_order: 0 }) : true;
  const missing = !form.name.trim() ? "Name is required." : !form.subject.trim() ? "Subject is required." : !form.body_template.trim() ? "Body is required." : null;

  // Leave with unsaved edits? The browser asks; in-app navigation is the user's call.
  useEffect(() => {
    if (!dirty || !template) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty, template]);

  const save = async () => {
    if (missing || saving) return;
    setSaving(true);
    setError("");
    try {
      const saved = template ? await api.updateMailTemplate(template.id, form) : await api.createMailTemplate(form);
      onSaved(saved);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the template");
    } finally {
      setSaving(false);
    }
  };

  const remove = () =>
    template
      ? confirm({
          title: "Delete template",
          target: template.name,
          body: "The template is removed. Emails already sent stay in Mail.",
          confirmLabel: "Delete template",
          danger: true,
          onConfirm: async () => {
            await api.deleteMailTemplate(template.id);
            onDeleted();
          },
        })
      : undefined;

  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3 sm:p-4 lg:p-6">
      <PageHeader
        title={template ? template.name || "Template" : "New template"}
        subtitle={
          <>
            Use <code className="text-fg">{"{{name}}"}</code> or <code className="text-fg">{"{{name|default}}"}</code> in any field;{" "}
            <code className="text-fg">{"{{date}}"}</code> fills in today.
          </>
        }
        actions={
          <button
            disabled={Boolean(missing)}
            onClick={() => onSend({ ...form, id: template?.id ?? null })}
            title={missing ?? undefined}
            className="control inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-50"
          >
            <Send aria-hidden className="h-3.5 w-3.5" /> Send
          </button>
        }
      />

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-caption text-danger">
          <AlertCircle aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" required>
          <input value={form.name} onChange={(e) => set("name", e.target.value)} className={inputCls} />
        </Field>
        <Field label="Category">
          <input
            value={form.category}
            onChange={(e) => set("category", e.target.value)}
            list="mail-categories"
            placeholder="e.g. client, internal"
            className={inputCls}
          />
        </Field>
        <datalist id="mail-categories">
          {categories.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      </div>

      <div className="flex items-end gap-2">
        <Field
          label="Default account"
          className="min-w-0 flex-1"
          help={accountsQ.data?.available === false ? `Apple Mail is unavailable on this hub (${accountsQ.data.reason ?? "macOS only"}).` : accountsQ.isError ? "Could not read Mail accounts. Refresh to retry; the default account is used until then." : undefined}
        >
          <Select value={form.account ?? ""} onChange={(e) => set("account", e.target.value || null)} className={inputCls}>
            <option value="">Mail default</option>
            {names.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
        </Field>
        <IconButton label="Refresh accounts from Mail" onClick={refreshAccounts} disabled={refreshing}>
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} aria-hidden />
        </IconButton>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="To" help="Comma-separated.">
          <input value={form.to_addrs} onChange={(e) => set("to_addrs", e.target.value)} className={`${inputCls} font-mono`} />
        </Field>
        <Field label="Cc">
          <input value={form.cc_addrs} onChange={(e) => set("cc_addrs", e.target.value)} className={`${inputCls} font-mono`} />
        </Field>
        <Field label="Bcc">
          <input value={form.bcc_addrs} onChange={(e) => set("bcc_addrs", e.target.value)} className={`${inputCls} font-mono`} />
        </Field>
      </div>

      <Field label="Subject" required>
        <input value={form.subject} onChange={(e) => set("subject", e.target.value)} className={inputCls} />
      </Field>
      <Field label="Body" required help="Plain text.">
        <textarea
          rows={14}
          value={form.body_template}
          onChange={(e) => set("body_template", e.target.value)}
          className="w-full rounded-lg border border-line bg-surface p-3 font-mono text-caption text-fg outline-none placeholder:text-fg-muted focus:border-accent"
        />
      </Field>

      <div className="flex flex-wrap items-center gap-2">
        <button
          disabled={Boolean(missing) || saving || !dirty}
          onClick={save}
          title={missing ?? undefined}
          className="control rounded-lg bg-accent px-4 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-50"
        >
          {saving ? "Saving..." : template ? "Save" : "Create template"}
        </button>
        {template && (
          <button
            onClick={remove}
            className="control inline-flex items-center gap-1.5 rounded-lg border border-line px-3 text-caption text-danger hover:bg-danger/10"
          >
            <Trash2 aria-hidden className="h-3.5 w-3.5" /> Delete
          </button>
        )}
        {missing && <span className="text-caption text-fg-muted">{missing}</span>}
        {!missing && template && dirty && <span className="text-caption text-fg-muted">Unsaved changes.</span>}
      </div>
    </div>
  );
}

const STATUS_CLS: Record<MailSendLog["status"], string> = {
  sent: "bg-success/15 text-success",
  drafted: "bg-accent/15 text-accent",
  failed: "bg-danger/15 text-danger",
};

function RecentSends({
  sends,
  failed,
  templates,
  onRefresh,
}: {
  sends: MailSendLog[] | undefined;
  failed: boolean;
  templates: MailTemplate[];
  onRefresh: () => void;
}) {
  const nameOf = (id?: string | null) => templates.find((t) => t.id === id)?.name;
  return (
    <section aria-label="Recent sends" className="space-y-1">
      <div className="flex items-center justify-between gap-2 px-2">
        <h2 className="text-caption font-semibold text-fg-muted">Recent sends</h2>
        <button
          onClick={onRefresh}
          className="control inline-flex items-center rounded-md px-2 text-caption text-accent hover:bg-accent/10"
        >
          Refresh
        </button>
      </div>
      {failed && <p className="px-2 text-caption text-danger">Could not load the send log.</p>}
      {sends && sends.length === 0 && <p className="px-2 text-caption text-fg-muted">Nothing sent yet.</p>}
      {sends && sends.length > 0 && (
        <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-raised">
          {sends.map((s) => (
            <li key={s.id} className="space-y-0.5 px-3 py-2 text-caption" title={s.error ?? undefined}>
              <div className="flex items-center gap-2">
                <span className={`rounded px-1.5 py-0.5 font-medium ${STATUS_CLS[s.status] ?? "bg-line text-fg-muted"}`}>{s.status}</span>
                <span className="min-w-0 flex-1 truncate font-medium text-fg" title={s.subject}>
                  {s.subject}
                </span>
                <time dateTime={s.created_at} title={formatFullTime(s.created_at)} className="shrink-0 text-fg-muted">
                  {formatTime(s.created_at)}
                </time>
              </div>
              <div className="truncate text-fg-muted" title={s.to_addrs}>
                To {s.to_addrs}
                {s.account ? ` · ${s.account}` : ""}
                {nameOf(s.template_id) ? ` · ${nameOf(s.template_id)}` : ""}
              </div>
              {s.status === "failed" && s.error && <div className="break-words text-danger">{s.error}</div>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
