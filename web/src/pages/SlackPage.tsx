import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, Blocks, Edit2, Inbox, MessageSquare, Plus, Send, Sparkles, Trash2, X } from "lucide-react";
import { api } from "../api";
import { SlackRecipientPicker } from "../components/SlackRecipientPicker";
import { VoiceTextarea } from "../components/DictationControls";
import SearchableSelect from "../components/SearchableSelect";
import { BlockKitPreview } from "../components/BlockKitPreview";
import { SlackChannelBrowser } from "../components/SlackChannelBrowser";
import { SlackSchedulesSection } from "../components/SlackSchedulesSection";
import { BLOCK_KIT_SAMPLE, parseBlockKit } from "../lib/blockKit";
import type { Engine, PermissionMode, SlackTemplate } from "../types";

interface SlackPageProps {
  templates: SlackTemplate[];
  onTemplatesChanged: () => void;
  onTriggerSend: (tpl: SlackTemplate | null) => void;
  onDraftReleaseNote: (prUrl: string, engine: Engine, perm: PermissionMode) => Promise<void>;
}

export function SlackPage({
  templates,
  onTemplatesChanged,
  onTriggerSend,
  onDraftReleaseNote,
}: SlackPageProps) {
  const [editing, setEditing] = useState<SlackTemplate | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [category, setCategory] = useState("daily");
  const [recipientId, setRecipientId] = useState("");
  const [recipientLabel, setRecipientLabel] = useState("");
  const [bodyTemplate, setBodyTemplate] = useState("");
  const [aiSkillId, setAiSkillId] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [pageError, setPageError] = useState("");
  const [prUrl, setPrUrl] = useState("");
  const [drafting, setDrafting] = useState(false);

  const closeEditor = () => {
    setEditing(null);
    setCreating(false);
  };
  const editorOpen = Boolean(editing || creating);
  useEffect(() => {
    if (!editorOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeEditor();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editorOpen]);

  const editorKit = useMemo(() => parseBlockKit(bodyTemplate), [bodyTemplate]);
  const { data: skills = [] } = useQuery({
    queryKey: ["skills"],
    queryFn: api.listSkills,
    enabled: editorOpen,
    staleTime: 5 * 60_000,
  });
  const skillOptions = useMemo(
    () => [
      { value: "", label: "None — write the message yourself" },
      ...skills.map((sk) => ({ value: sk.command, label: sk.command, hint: sk.description })),
    ],
    [skills]
  );

  const { data: history = [], refetch: refetchHistory } = useQuery({
    queryKey: ["slack-history"],
    queryFn: api.slackHistory,
  });

  // jev "needs me" (advisory): probability that a message asks the reader to act.
  const [needsMeOnly, setNeedsMeOnly] = useState(false);
  const triageItems = useMemo(
    () => history.filter((h) => h.body.trim()).map((h) => ({ id: h.id, text: h.body, channel: h.recipient_label, user: "" })),
    [history]
  );
  const { data: needsMe } = useQuery({
    queryKey: ["slack-needs-me", triageItems.map((i) => i.id).join(",")],
    queryFn: () => api.slackTriage(triageItems),
    enabled: triageItems.length > 0,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const NEEDS_ME_P = 0.75;
  const visibleHistory = useMemo(() => {
    if (!needsMeOnly || !needsMe) return history;
    return history
      .filter((h) => (needsMe[h.id] ?? 0) >= NEEDS_ME_P)
      .sort((a, b) => (needsMe[b.id] ?? 0) - (needsMe[a.id] ?? 0));
  }, [history, needsMe, needsMeOnly]);

  const openEditor = (tpl: SlackTemplate | null) => {
    setFormError("");
    if (tpl) {
      setEditing(tpl);
      setCreating(false);
      setName(tpl.name);
      setCategory(tpl.category);
      setRecipientId(tpl.recipient_id);
      setRecipientLabel(tpl.recipient_label);
      setBodyTemplate(tpl.body_template);
      setAiSkillId(tpl.ai_skill_id || "");
    } else {
      setEditing(null);
      setCreating(true);
      setName("");
      setCategory("custom");
      setRecipientId("");
      setRecipientLabel("");
      setBodyTemplate("");
      setAiSkillId("");
    }
  };

  const handleSave = async () => {
    if (!name.trim()) {
      setFormError("Template name is required.");
      return;
    }
    if (!bodyTemplate.trim()) {
      setFormError("Body template cannot be empty.");
      return;
    }
    if (editorKit.kind === "invalid") {
      setFormError(`Block Kit JSON is invalid: ${editorKit.error}`);
      return;
    }
    setSaving(true);
    setFormError("");
    setPageError("");
    try {
      const payload = {
        name: name.trim(),
        category: category.trim() || "custom",
        recipient_id: recipientId.trim(),
        recipient_label: recipientLabel.trim(),
        body_template: bodyTemplate,
        ai_skill_id: aiSkillId.trim() || null,
      };
      if (editing) {
        await api.updateSlackTemplate(editing.id, payload);
      } else {
        await api.createSlackTemplate(payload);
      }
      setEditing(null);
      setCreating(false);
      onTemplatesChanged();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Failed to save template");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    setPageError("");
    try {
      await api.deleteSlackTemplate(id);
      onTemplatesChanged();
    } catch (e) {
      setPageError(e instanceof Error ? e.message : "Failed to delete template");
    }
  };

  const handleReleaseDraft = async () => {
    if (!prUrl.trim() || drafting) return;
    setDrafting(true);
    setPageError("");
    try {
      await onDraftReleaseNote(prUrl.trim(), "claude", "auto");
      setPrUrl("");
    } catch (e) {
      setPageError(e instanceof Error ? e.message : "Failed to launch /release-note");
    } finally {
      setDrafting(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-3 sm:space-y-6 sm:p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-zinc-100">
            Slack Quick Actions
          </h1>
          <p className="text-xs text-zinc-400">
            One-click templates & safe preview-before-send backed by{" "}
            <code className="text-zinc-300">slackcli</code>.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => openEditor(null)}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 md:min-h-0 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
          >
            <Plus className="h-3.5 w-3.5" /> New Template
          </button>
          <button
            onClick={() => onTriggerSend(null)}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 md:min-h-0 text-xs font-semibold text-white hover:bg-emerald-500"
          >
            <Send className="h-3.5 w-3.5" /> Custom Message
          </button>
        </div>
      </div>

      {pageError && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          <span className="flex items-center gap-2 min-w-0">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span className="truncate">{pageError}</span>
          </span>
          <button onClick={() => setPageError("")} className="shrink-0 p-2 md:p-0" aria-label="Dismiss">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Release Note AI Helper */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 sm:p-4">
        <div className="flex items-center gap-2 text-xs font-semibold text-indigo-300">
          <Sparkles className="h-3.5 w-3.5 shrink-0" /> Generate & Post Release Note (/release-note)
        </div>
        <p className="mt-1 text-xs text-zinc-400">
          Paste a merged release PR URL to run your <code className="text-zinc-300">/release-note</code> skill with full channel/CC rules.
        </p>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <input
            value={prUrl}
            onChange={(e) => setPrUrl(e.target.value)}
            placeholder="https://github.com/blubird-interactiveltd/.../pull/123"
            className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500"
          />
          <button
            disabled={drafting || !prUrl.trim()}
            onClick={handleReleaseDraft}
            className="min-h-11 shrink-0 rounded-lg bg-indigo-600 px-4 py-2 text-xs md:min-h-0 font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {drafting ? "Launching..." : "Run /release-note"}
          </button>
        </div>
      </div>

      {/* Template Cards */}
      <div className="grid grid-cols-1 gap-3 sm:gap-4 md:grid-cols-2">
        {templates.map((tpl) => (
          <div
            key={tpl.id}
            className="flex min-w-0 flex-col justify-between rounded-xl border border-zinc-800 bg-zinc-900/60 p-4"
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <MessageSquare className="h-4 w-4 shrink-0 text-emerald-400" />
                  <span className="truncate text-sm font-semibold text-zinc-100">
                    {tpl.name}
                  </span>
                </div>
                <span className="max-w-full shrink-0 truncate rounded bg-zinc-800 px-2 py-0.5 font-mono text-[10px] text-zinc-400">
                  {tpl.recipient_label || tpl.recipient_id || "Select on send"}
                </span>
              </div>
              {(tpl.ai_skill_id || parseBlockKit(tpl.body_template).kind === "blocks") && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {tpl.ai_skill_id && (
                    <span className="inline-flex items-center gap-1 rounded border border-indigo-500/30 bg-indigo-500/10 px-1.5 py-0.5 text-[10px] text-indigo-300">
                      <Sparkles className="h-3 w-3" /> AI: {tpl.ai_skill_id}
                    </span>
                  )}
                  {parseBlockKit(tpl.body_template).kind === "blocks" && (
                    <span className="inline-flex items-center gap-1 rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-300">
                      <Blocks className="h-3 w-3" /> Block Kit
                    </span>
                  )}
                </div>
              )}
              <pre className="mt-2.5 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-zinc-800/80 bg-zinc-950/70 p-2.5 font-mono text-[11px] text-zinc-300">
                {tpl.body_template}
              </pre>
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-zinc-800/70">
              <div className="flex items-center gap-1">
                <button
                  onClick={() => openEditor(tpl)}
                  className="inline-flex min-h-10 items-center gap-1 rounded-md px-3 py-1 text-xs text-zinc-400 md:min-h-0 md:px-2 hover:bg-zinc-800 hover:text-zinc-200"
                >
                  <Edit2 className="h-3 w-3" /> Edit
                </button>
                <button
                  onClick={() => handleDelete(tpl.id)}
                  className="inline-flex min-h-10 items-center gap-1 rounded-md px-3 py-1 text-xs text-zinc-500 md:min-h-0 md:px-2 hover:bg-zinc-800 hover:text-rose-400"
                >
                  <Trash2 className="h-3 w-3" /> Delete
                </button>
              </div>
              <button
                onClick={() => onTriggerSend(tpl)}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-emerald-600/90 px-3 py-1.5 md:min-h-0 text-xs font-semibold text-white hover:bg-emerald-500"
              >
                <Send className="h-3 w-3" /> Preview & Send
              </button>
            </div>
          </div>
        ))}
      </div>

      <SlackSchedulesSection templates={templates} />

      <SlackChannelBrowser />

      {/* Send Audit Log */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            Recent Slack Sends
          </h2>
          <div className="flex items-center gap-3">
            <button
              onClick={() => setNeedsMeOnly((v) => !v)}
              disabled={!needsMe}
              aria-pressed={needsMeOnly}
              title={needsMe ? "Show only messages that look like they need a reply or action (jev)" : "Not available (jev off or still loading)"}
              className={`inline-flex min-h-10 items-center gap-1 rounded-md border px-2 text-xs md:min-h-0 md:py-0.5 disabled:opacity-40 ${
                needsMeOnly ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-200" : "border-zinc-800 text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Inbox className="h-3 w-3" /> Needs me
            </button>
            <button
              onClick={() => refetchHistory()}
              className="inline-flex min-h-10 items-center text-xs text-indigo-400 hover:text-indigo-300 md:min-h-0"
            >
              Refresh
            </button>
          </div>
        </div>
        <div className="divide-y divide-zinc-800/70 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/40">
          {visibleHistory.map((h) => (
            <div key={h.id} className="flex flex-col gap-1 px-3 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:px-4">
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      h.status === "sent"
                        ? "bg-emerald-500/15 text-emerald-300"
                        : "bg-rose-500/15 text-rose-300"
                    }`}
                  >
                    {h.status}
                  </span>
                  {(needsMe?.[h.id] ?? 0) >= NEEDS_ME_P && (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-400"
                      title={`Looks like it needs you (jev ${needsMe![h.id].toFixed(2)})`}
                    />
                  )}
                  <span className="shrink-0 font-medium text-zinc-200">
                    {h.recipient_label}
                  </span>
                  {h.thread_ts && <span className="shrink-0 text-[10px] text-sky-400">thread</span>}
                  <span className="min-w-0 flex-1 truncate text-zinc-400">{h.body}</span>
                  {h.permalink && (
                    <a href={h.permalink} target="_blank" rel="noreferrer" className="shrink-0 text-[10px] text-indigo-400 hover:text-indigo-300">
                      open
                    </a>
                  )}
                </div>
                {h.error_text && (
                  <div className="mt-1 truncate font-mono text-[10px] text-rose-400">
                    {h.error_text}
                  </div>
                )}
              </div>
              <span className="shrink-0 font-mono text-[10px] text-zinc-500 sm:text-right">
                {new Date(h.sent_at).toLocaleString()}
              </span>
            </div>
          ))}
          {history.length > 0 && visibleHistory.length === 0 && (
            <div className="p-5 text-center text-xs text-zinc-500">Nothing here looks like it needs you.</div>
          )}
          {history.length === 0 && (
            <div className="p-5 text-center text-xs text-zinc-500">
              No messages sent from Workbench yet.
            </div>
          )}
        </div>
      </div>

      {/* Edit / Create Template Modal */}
      {(editing || creating) && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-0 sm:items-center sm:p-4 animate-fade"
          onClick={() => {
            setEditing(null);
            setCreating(false);
          }}
        >
          <div
            className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-2xl border border-zinc-800 bg-zinc-900 px-4 pt-0 pb-sheet animate-sheet sm:max-h-[90dvh] sm:rounded-xl sm:p-5 sm:pb-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sticky top-0 z-10 -mx-4 flex items-center justify-between bg-zinc-900 px-4 py-3 sm:static sm:mx-0 sm:bg-transparent sm:p-0">
              <h3 className="text-sm font-semibold text-zinc-100">
                {editing ? `Edit Template — ${editing.name}` : "New Slack Template"}
              </h3>
              <button onClick={closeEditor} className="-mr-2 p-2.5 sm:mr-0 sm:p-0" aria-label="Close">
                <X className="h-4 w-4 text-zinc-400" />
              </button>
            </div>
            <div className="mt-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-zinc-400">Name *</label>
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2.5 text-xs text-zinc-100 sm:py-1.5"
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400">Category</label>
                  <input
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2.5 text-xs text-zinc-100 sm:py-1.5"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs text-zinc-400">
                  Default Recipient <span className="text-zinc-600">(optional — pick on send otherwise)</span>
                </label>
                <SlackRecipientPicker
                  recipientId={recipientId}
                  recipientLabel={recipientLabel}
                  onChange={(id, label) => {
                    setRecipientId(id);
                    setRecipientLabel(label);
                  }}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-zinc-400">
                  AI Draft Skill <span className="text-zinc-600">(optional — drafts the message from a PR/issue on send)</span>
                </label>
                <SearchableSelect
                  value={aiSkillId}
                  onChange={setAiSkillId}
                  options={skillOptions}
                  placeholder="None"
                  searchPlaceholder="Search skills…"
                  fallbackLabel={aiSkillId || undefined}
                  maxResults={100}
                />
              </div>
              <div>
                <div className="flex items-center justify-between gap-2">
                  <label className="block text-xs text-zinc-400">
                    Body Template * <span className="text-zinc-600">(Slack mrkdwn, or Block Kit JSON)</span>
                  </label>
                  {!bodyTemplate.trim() && (
                    <button
                      type="button"
                      onClick={() => setBodyTemplate(BLOCK_KIT_SAMPLE)}
                      className="inline-flex items-center gap-1 text-[11px] text-sky-400 hover:text-sky-300"
                    >
                      <Blocks className="h-3 w-3" /> Start from Block Kit
                    </button>
                  )}
                </div>
                <VoiceTextarea
                  rows={editorKit.kind === "text" ? 5 : 10}
                  value={bodyTemplate}
                  onValueChange={setBodyTemplate}
                  wrapperClassName="mt-1"
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 p-2.5 font-mono text-xs text-zinc-100"
                />
                {editorKit.kind === "invalid" && (
                  <p className="mt-1 text-[11px] text-rose-400">
                    Looks like JSON but isn't valid Block Kit: {editorKit.error}. Keep placeholders inside strings, e.g. "{"{{summary}}"}".
                  </p>
                )}
                {editorKit.kind === "blocks" && (
                  <div className="mt-2 space-y-1">
                    <div className="text-[11px] text-sky-300">Block Kit preview ({editorKit.blocks.length} blocks)</div>
                    <BlockKitPreview blocks={editorKit.blocks} />
                  </div>
                )}
                <p className="mt-1 text-[11px] text-zinc-500">
                  Placeholders: <code>{"{{name}}"}</code>; <code>{"{{date}}"}</code> fills itself.
                </p>
              </div>
              {formError && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {formError}
                </div>
              )}
            </div>
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                onClick={closeEditor}
                className="min-h-11 w-full rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs text-zinc-200 sm:min-h-0 sm:w-auto"
              >
                Cancel
              </button>
              <button
                disabled={saving}
                onClick={handleSave}
                className="min-h-11 w-full rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50 sm:min-h-0 sm:w-auto"
              >
                {saving ? "Saving..." : "Save Template"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
