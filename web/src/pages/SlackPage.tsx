// @ui-tokens
import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Blocks, ChevronDown, ChevronRight, Clock, Edit2, Inbox, MessageSquare, Plus, Send, Sparkles, Trash2, X } from "lucide-react";
import { api } from "../api";
import { SlackRecipientPicker } from "../components/SlackRecipientPicker";
import { VoiceTextarea } from "../components/DictationControls";
import SearchableSelect from "../components/SearchableSelect";
import { BlockKitPreview } from "../components/BlockKitPreview";
import { SlackChannelBrowser } from "../components/SlackChannelBrowser";
import { SlackSchedulesSection } from "../components/SlackSchedulesSection";
import { SlackSendLaterSection } from "../components/SlackSendLaterSection";
import { SlackSweepPane } from "../components/SlackSweepPane";
import { SlackLaterSection } from "../components/SlackLaterSection";
import { Dialog } from "../components/ui/Dialog";
import { Field } from "../components/ui/Field";
import { EmptyState, ErrorState } from "../components/ui/ListState";
import { PageHeader } from "../components/ui/PageHeader";
import { PermissionModeChip } from "../components/ui/PermissionModeChip";
import { Time } from "../components/ui/Time";
import { BLOCK_KIT_SAMPLE, parseBlockKit } from "../lib/blockKit";
import { useAgentLaunch } from "../lib/agentLaunch";
import { useConfirm } from "../lib/confirm";
import { slackToPlain } from "../lib/slackText";
import {
  WEEKDAY_OPTIONS,
  formatFollowUpLabel,
  hasAnyRules,
  isTemplateFollowUp,
  isTemplateVisible,
  summarizeRules,
} from "../lib/slackTemplates";
import type {
  Engine,
  PermissionMode,
  SlackSendLog,
  SlackTemplate,
  SlackTemplateRules,
  SlackTemplateTimeWindow,
} from "../types";

interface SlackPageProps {
  templates: SlackTemplate[];
  onTemplatesChanged: () => void;
  onTriggerSend: (tpl: SlackTemplate | null) => void;
  onDraftReleaseNote: (prUrl: string, engine: Engine, perm: PermissionMode) => Promise<void>;
}

export function SlackPage({ templates, onTemplatesChanged, onTriggerSend }: SlackPageProps) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const launchAgent = useAgentLaunch();
  const nameRef = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState<SlackTemplate | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [category, setCategory] = useState("daily");
  const [recipientId, setRecipientId] = useState("");
  const [recipientLabel, setRecipientLabel] = useState("");
  const [bodyTemplate, setBodyTemplate] = useState("");
  const [aiSkillId, setAiSkillId] = useState("");
  const [timeWindows, setTimeWindows] = useState<SlackTemplateTimeWindow[]>([]);
  const [daysOfWeek, setDaysOfWeek] = useState<string[]>([]);
  const [maxPerDay, setMaxPerDay] = useState("");
  const [requiresTemplateIds, setRequiresTemplateIds] = useState<string[]>([]);
  const [hideAfterTemplateIds, setHideAfterTemplateIds] = useState<string[]>([]);
  const [followUpTemplateId, setFollowUpTemplateId] = useState("");
  const [followUpOnly, setFollowUpOnly] = useState(false);
  const [rulesExpanded, setRulesExpanded] = useState(false);
  const [showAllTemplates, setShowAllTemplates] = useState(false);
  const [dismissingFollowUpId, setDismissingFollowUpId] = useState<string | null>(null);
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

  const {
    data: history = [],
    refetch: refetchHistory,
    isError: historyFailed,
  } = useQuery({
    queryKey: ["slack-history"],
    queryFn: api.slackHistory,
  });
  const { data: directory } = useQuery({
    queryKey: ["slack-directory"],
    queryFn: api.slackDirectory,
    staleTime: 10 * 60_000,
    retry: false,
  });
  const people = useMemo(() => (directory?.items ?? []).filter((i) => i.kind === "person" || i.kind === "group"), [directory]);

  // Edit / delete a message sent through Workbench.
  const [editingSent, setEditingSent] = useState<SlackSendLog | null>(null);
  const [editBody, setEditBody] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState("");
  const canChange = (h: SlackSendLog) => h.status === "sent" && !h.deleted_at && !!h.channel_id && !!h.ts;
  const startEdit = (h: SlackSendLog) => {
    setEditingSent(h);
    setEditBody(h.body);
    setEditError("");
  };
  const saveEdit = async () => {
    if (!editingSent || !editBody.trim() || editBusy) return;
    setEditBusy(true);
    setEditError("");
    try {
      await api.editSlackSent(editingSent.id, editBody);
      setEditingSent(null);
      refetchHistory();
    } catch (e) {
      setEditError(e instanceof Error ? e.message : "Edit failed");
    } finally {
      setEditBusy(false);
    }
  };
  const deleteSent = (h: SlackSendLog) =>
    confirm({
      title: "Delete Slack message",
      target: h.recipient_label,
      body: "Deletes the message from Slack for everyone. This cannot be undone.",
      confirmLabel: "Delete message",
      danger: true,
      onConfirm: async () => {
        await api.deleteSlackSent(h.id);
        refetchHistory();
      },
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

  const templateNameById = useMemo(
    () => new Map(templates.map((t) => [t.id, t.name])),
    [templates]
  );
  const visibleTemplates = useMemo(
    () => templates.filter(isTemplateVisible),
    [templates]
  );
  const hiddenTemplatesCount = templates.length - visibleTemplates.length;
  const displayedTemplates = showAllTemplates ? templates : visibleTemplates;
  const otherTemplates = useMemo(
    () => templates.filter((t) => !editing || t.id !== editing.id),
    [templates, editing]
  );

  const handleDismissFollowUp = async (tplId: string) => {
    setDismissingFollowUpId(tplId);
    setPageError("");
    try {
      await api.dismissSlackFollowup(tplId);
      onTemplatesChanged();
    } catch (e) {
      setPageError(e instanceof Error ? e.message : "Failed to dismiss follow-up");
    } finally {
      setDismissingFollowUpId(null);
    }
  };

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
      const r = tpl.rules;
      setTimeWindows(r?.time_windows ? r.time_windows.map((w) => ({ ...w })) : []);
      setDaysOfWeek(r?.days_of_week ? [...r.days_of_week] : []);
      setMaxPerDay(r?.max_per_day != null ? String(r.max_per_day) : "");
      setRequiresTemplateIds(r?.requires_template_ids ? [...r.requires_template_ids] : []);
      setHideAfterTemplateIds(r?.hide_after_template_ids ? [...r.hide_after_template_ids] : []);
      setFollowUpTemplateId(r?.follow_up_template_id || "");
      setFollowUpOnly(Boolean(r?.follow_up_only));
      setRulesExpanded(hasAnyRules(r));
    } else {
      setEditing(null);
      setCreating(true);
      setName("");
      setCategory("custom");
      setRecipientId("");
      setRecipientLabel("");
      setBodyTemplate("");
      setAiSkillId("");
      setTimeWindows([]);
      setDaysOfWeek([]);
      setMaxPerDay("");
      setRequiresTemplateIds([]);
      setHideAfterTemplateIds([]);
      setFollowUpTemplateId("");
      setFollowUpOnly(false);
      setRulesExpanded(false);
    }
  };

  const toggleItem = (list: string[], value: string, setter: (next: string[]) => void) => {
    setter(list.includes(value) ? list.filter((x) => x !== value) : [...list, value]);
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
    const parsedMax = maxPerDay.trim() === "" ? null : Number.parseInt(maxPerDay.trim(), 10);
    if (parsedMax !== null && (!Number.isInteger(parsedMax) || parsedMax < 1)) {
      setFormError("Max sends per day must be a whole number of at least 1.");
      return;
    }
    const cleanedWindows = timeWindows
      .map((w) => ({ start: w.start.trim(), end: w.end.trim() }))
      .filter((w) => w.start || w.end);
    for (const w of cleanedWindows) {
      if (!w.start || !w.end || w.start >= w.end) {
        setFormError("Each time window needs a start time earlier than its end time.");
        return;
      }
    }
    const candidateRules: SlackTemplateRules = {
      time_windows: cleanedWindows,
      days_of_week: daysOfWeek,
      max_per_day: parsedMax,
      requires_template_ids: requiresTemplateIds,
      hide_after_template_ids: hideAfterTemplateIds,
      follow_up_template_id: followUpTemplateId.trim() || null,
      follow_up_only: followUpOnly,
    };
    const rulesPayload = hasAnyRules(candidateRules) ? candidateRules : null;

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
        rules: rulesPayload,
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

  const handleDelete = (tpl: SlackTemplate) => {
    setPageError("");
    return confirm({
      title: "Delete template",
      target: tpl.name,
      body: "The template is removed. Messages already sent stay in Slack.",
      confirmLabel: "Delete template",
      danger: true,
      onConfirm: async () => {
        await api.deleteSlackTemplate(tpl.id);
        onTemplatesChanged();
      },
    });
  };

  const handleReleaseDraft = async () => {
    if (!prUrl.trim() || drafting) return;
    setDrafting(true);
    setPageError("");
    try {
      const url = prUrl.trim();
      const run = await launchAgent({
        title: "/release-note",
        mode: "auto",
        skillOrPrompt: "/release-note",
        args: url,
        engine: "claude",
        start: async (override) => {
          const created = await api.createRun({
            skill_id: "workflow:release-note",
            prompt: url,
            engine: override ? override.engine : "claude",
            ...(override?.model ? { model: override.model } : {}),
            permission_mode: "auto",
            title: `Release note: ${url}`,
          });
          qc.invalidateQueries({ queryKey: ["runs"] });
          return created;
        },
      });
      if (run) setPrUrl("");
    } catch (e) {
      setPageError(e instanceof Error ? e.message : "Failed to launch /release-note");
    } finally {
      setDrafting(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-3 sm:space-y-6 sm:p-4 md:p-6">
      <PageHeader
        title="Slack"
        subtitle={
          <>
            One-click templates and safe preview-before-send, backed by <code className="text-fg">slackcli</code>.
          </>
        }
        actions={
          <>
            <button
              onClick={() => openEditor(null)}
              className="control inline-flex items-center gap-1.5 rounded-lg border border-line bg-line px-3 text-caption font-medium text-fg hover:bg-line/70"
            >
              <Plus aria-hidden className="h-3.5 w-3.5" /> New template
            </button>
            <button
              onClick={() => onTriggerSend(null)}
              className="control inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 text-caption font-semibold text-surface hover:bg-accent/90"
            >
              <Send aria-hidden className="h-3.5 w-3.5" /> Custom message
            </button>
          </>
        }
      />

      {pageError && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-caption text-danger">
          <span className="flex items-center gap-2 min-w-0">
            <AlertCircle aria-hidden className="h-4 w-4 shrink-0" />
            <span className="truncate">{pageError}</span>
          </span>
          <button onClick={() => setPageError("")} className="hit-target inline-flex shrink-0 items-center justify-center" aria-label="Dismiss">
            <X aria-hidden className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <SlackSweepPane />

      <SlackLaterSection />

      {/* Release note helper */}
      <div className="rounded-xl border border-line bg-raised p-3 sm:p-4">
        <h2 className="flex items-center gap-2 text-body font-semibold text-fg">
          <Sparkles aria-hidden className="h-4 w-4 shrink-0 text-accent" /> Generate and post a release note
        </h2>
        <p className="mt-1 text-caption text-fg-muted">
          Paste a merged release PR URL to run your <code className="text-fg">/release-note</code> skill with full channel/CC rules.
        </p>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
          <Field label="Release PR URL" className="min-w-0 flex-1">
            <input
              value={prUrl}
              onChange={(e) => setPrUrl(e.target.value)}
              placeholder="https://github.com/org/repo/pull/123"
              className="control w-full rounded-lg border border-line bg-surface px-3 font-mono text-caption text-fg outline-none placeholder:text-fg-muted focus:border-accent"
            />
          </Field>
          <div className="flex shrink-0 items-center gap-2">
            <PermissionModeChip mode="auto" />
            <button
              disabled={drafting || !prUrl.trim()}
              onClick={handleReleaseDraft}
              className="control shrink-0 rounded-lg bg-accent px-4 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-50"
            >
              {drafting ? "Launching..." : "Run /release-note"}
            </button>
          </div>
        </div>
      </div>

      {/* Template Cards */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-body font-semibold text-fg">
            Templates
            {hiddenTemplatesCount > 0 && !showAllTemplates && (
              <span className="ml-1.5 font-normal text-caption text-fg-muted">
                ({visibleTemplates.length} suggested · {hiddenTemplatesCount} hidden)
              </span>
            )}
          </h2>
          {hiddenTemplatesCount > 0 && (
            <button
              type="button"
              onClick={() => setShowAllTemplates((v) => !v)}
              className="control rounded-lg border border-line bg-raised px-2.5 text-caption font-medium text-fg hover:bg-line"
            >
              {showAllTemplates ? "Show suggested only" : `Show all (${templates.length})`}
            </button>
          )}
        </div>

        {displayedTemplates.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-raised px-4 py-4 text-caption text-fg-muted">
            <span>
              {templates.length === 0
                ? "No Slack templates yet. Create one to get started."
                : "No templates suggested right now."}
            </span>
            {templates.length > 0 && (
              <button
                type="button"
                onClick={() => setShowAllTemplates(true)}
                className="control rounded-lg border border-line px-3 text-caption font-medium text-fg hover:bg-line"
              >
                Show all ({templates.length})
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:gap-4 md:grid-cols-2">
            {displayedTemplates.map((tpl) => {
              const followUp = isTemplateFollowUp(tpl);
              const followUpLabel = formatFollowUpLabel(tpl);
              const hidden = !isTemplateVisible(tpl);
              const ruleTags = summarizeRules(tpl.rules, templateNameById);
              return (
                <div
                  key={tpl.id}
                  className={`flex min-w-0 flex-col justify-between rounded-xl border p-4 ${
                    followUp
                      ? "border-accent/50 bg-accent/5"
                      : hidden
                        ? "border-line bg-raised opacity-75"
                        : "border-line bg-raised"
                  }`}
                >
                  <div className="min-w-0">
                    {followUpLabel && (
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1 rounded border border-accent/30 bg-accent/10 px-2 py-0.5 text-caption font-medium text-accent">
                          <Clock aria-hidden className="h-3 w-3 shrink-0" />
                          {followUpLabel}
                        </span>
                        <button
                          type="button"
                          disabled={dismissingFollowUpId === tpl.id}
                          onClick={() => handleDismissFollowUp(tpl.id)}
                          className="control rounded-md px-2 text-caption text-fg-muted hover:bg-line hover:text-fg disabled:opacity-50"
                        >
                          Dismiss
                        </button>
                      </div>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <MessageSquare aria-hidden className="h-4 w-4 shrink-0 text-success" />
                        <span className="truncate text-body font-semibold text-fg">
                          {tpl.name}
                        </span>
                      </div>
                      <span className="max-w-full shrink-0 truncate rounded bg-line px-2 py-0.5 font-mono text-caption text-fg-muted">
                        {tpl.recipient_label || tpl.recipient_id || "Select on send"}
                      </span>
                    </div>
                    {(tpl.ai_skill_id ||
                      parseBlockKit(tpl.body_template).kind === "blocks" ||
                      (hidden && tpl.suggestion?.reason) ||
                      ruleTags.length > 0) && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {hidden && tpl.suggestion?.reason && (
                          <span className="inline-flex items-center rounded border border-line bg-surface px-1.5 py-0.5 text-caption text-fg-muted">
                            {tpl.suggestion.reason}
                          </span>
                        )}
                        {tpl.ai_skill_id && (
                          <span className="inline-flex items-center gap-1 rounded border border-accent/30 bg-accent/10 px-1.5 py-0.5 text-caption text-accent">
                            <Sparkles aria-hidden className="h-3 w-3" /> AI: {tpl.ai_skill_id}
                          </span>
                        )}
                        {parseBlockKit(tpl.body_template).kind === "blocks" && (
                          <span className="inline-flex items-center gap-1 rounded border border-accent/30 bg-accent/10 px-1.5 py-0.5 text-caption text-accent">
                            <Blocks aria-hidden className="h-3 w-3" /> Block Kit
                          </span>
                        )}
                        {ruleTags.map((tag) => (
                          <span
                            key={tag}
                            className="inline-flex items-center rounded border border-line bg-surface px-1.5 py-0.5 text-caption text-fg-muted"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                    <pre className="mt-2.5 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line bg-surface p-2.5 font-mono text-caption text-fg">
                      {tpl.body_template}
                    </pre>
                  </div>

                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-line">
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => openEditor(tpl)}
                        className="control inline-flex items-center gap-1 rounded-md px-2 text-caption text-fg-muted hover:bg-line hover:text-fg"
                      >
                        <Edit2 aria-hidden className="h-3 w-3" /> Edit
                      </button>
                      <button
                        onClick={() => handleDelete(tpl)}
                        aria-label={`Delete template ${tpl.name}`}
                        className="control inline-flex items-center gap-1 rounded-md px-2 text-caption text-fg-muted hover:bg-line hover:text-danger"
                      >
                        <Trash2 aria-hidden className="h-3 w-3" /> Delete
                      </button>
                    </div>
                    <button
                      onClick={() => onTriggerSend(tpl)}
                      className="control inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 text-caption font-semibold text-surface hover:bg-accent/90"
                    >
                      <Send aria-hidden className="h-3 w-3" /> Preview and send
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <SlackSendLaterSection />

      <SlackSchedulesSection templates={templates} />

      <SlackChannelBrowser />

      {/* Send Audit Log */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-body font-semibold text-fg">Recent Slack sends</h2>
          <div className="flex items-center gap-3">
            <button
              onClick={() => setNeedsMeOnly((v) => !v)}
              disabled={!needsMe}
              aria-pressed={needsMeOnly}
              title={needsMe ? "Show only messages that look like they need a reply or action (jev)" : undefined}
              className={`control inline-flex items-center gap-1 rounded-md border px-2 text-caption disabled:opacity-60 ${
                needsMeOnly ? "border-accent/50 bg-accent/15 text-accent" : "border-line text-fg-muted hover:text-fg"
              }`}
            >
              <Inbox aria-hidden className="h-3 w-3" /> Needs me
            </button>
            <button
              onClick={() => refetchHistory()}
              className="control inline-flex items-center rounded-md px-2 text-caption text-accent hover:bg-accent/10"
            >
              Refresh
            </button>
          </div>
        </div>
        {!needsMe && history.length > 0 && (
          <p className="text-caption text-fg-muted">"Needs me" is unavailable: jev is off or still loading.</p>
        )}
        <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-raised">
          {visibleHistory.map((h) => {
            const plain = slackToPlain(h.body, people);
            return (
              <div
                key={h.id}
                className="flex flex-col gap-1 px-3 py-2.5 text-caption sm:grid sm:grid-cols-[4.5rem_10rem_minmax(0,1fr)_auto_7rem] sm:items-center sm:gap-3 sm:px-4"
              >
                <span
                  className={`w-fit rounded px-1.5 py-0.5 text-caption font-medium ${
                    h.deleted_at
                      ? "bg-line text-fg-muted"
                      : h.status === "sent"
                        ? "bg-success/15 text-success"
                        : h.status === "drafted"
                          ? "bg-accent/15 text-accent"
                          : "bg-danger/15 text-danger"
                  }`}
                  title={h.status === "drafted" ? "Unsent draft in your Slack composer" : undefined}
                >
                  {h.deleted_at ? "deleted" : h.status}
                </span>
                <span className="flex min-w-0 items-center gap-1.5 font-medium text-fg">
                  {(needsMe?.[h.id] ?? 0) >= NEEDS_ME_P && (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
                      title={`Looks like it needs you (jev ${needsMe![h.id].toFixed(2)})`}
                    />
                  )}
                  <span className="truncate" title={h.recipient_label}>
                    {h.recipient_label}
                  </span>
                  {h.thread_ts && <span className="shrink-0 text-caption text-accent">thread</span>}
                  {h.edited_at && !h.deleted_at && <span className="shrink-0 text-caption text-fg-muted">edited</span>}
                </span>
                <span className="min-w-0 truncate text-fg-muted" title={plain}>
                  {plain}
                </span>
                <span className="flex items-center gap-0.5">
                  {canChange(h) && (
                    <>
                      <button
                        onClick={() => startEdit(h)}
                        aria-label={`Edit message to ${h.recipient_label}`}
                        className="hit-target inline-flex items-center justify-center rounded-md px-1 text-caption text-accent hover:bg-accent/10"
                      >
                        edit
                      </button>
                      <button
                        onClick={() => deleteSent(h)}
                        aria-label={`Delete message to ${h.recipient_label}`}
                        className="hit-target inline-flex items-center justify-center rounded-md px-1 text-caption text-danger hover:bg-danger/10"
                      >
                        delete
                      </button>
                    </>
                  )}
                  {h.permalink && !h.deleted_at && (
                    <a
                      href={h.permalink}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`Open message to ${h.recipient_label} in Slack`}
                      className="hit-target inline-flex items-center justify-center rounded-md px-1 text-caption text-accent hover:bg-accent/10"
                    >
                      open
                    </a>
                  )}
                </span>
                <span className="font-mono text-caption text-fg-muted sm:text-right">
                  <Time value={h.sent_at} />
                </span>
                {h.error_text && (
                  <div className="truncate font-mono text-caption text-danger sm:col-span-5" title={h.error_text}>
                    {h.error_text}
                  </div>
                )}
              </div>
            );
          })}
          {historyFailed && history.length === 0 && (
            <ErrorState message="Couldn't load recent sends. Try again." onRetry={() => refetchHistory()} />
          )}
          {history.length > 0 && visibleHistory.length === 0 && (
            <EmptyState title="Nothing here looks like it needs you." />
          )}
          {!historyFailed && history.length === 0 && <EmptyState title="No messages sent from Workbench yet." />}
        </div>
      </div>

      <Dialog
        open={editingSent !== null}
        onClose={() => setEditingSent(null)}
        label={`Edit message to ${editingSent?.recipient_label ?? ""}`}
        footer={
          <>
            {editError && <p className="mr-auto min-w-0 text-caption text-danger">{editError}</p>}
            <button
              onClick={() => setEditingSent(null)}
              className="control rounded-lg border border-line bg-line px-3 text-caption text-fg hover:bg-line/70"
            >
              Cancel
            </button>
            <button
              onClick={saveEdit}
              disabled={editBusy || !editBody.trim() || editBody === editingSent?.body}
              className="control rounded-lg bg-accent px-4 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-50"
            >
              {editBusy ? "Saving..." : "Save in Slack"}
            </button>
          </>
        }
      >
        <div className="space-y-2 p-4">
          <p className="text-caption text-fg-muted">Replaces the text of the message in Slack. Slack shows it as edited.</p>
          <VoiceTextarea
            rows={7}
            value={editBody}
            onValueChange={setEditBody}
            className="w-full rounded-lg border border-line bg-surface p-3 font-mono text-caption text-fg outline-none focus:border-accent"
          />
        </div>
      </Dialog>

      {/* Edit / Create template */}
      <Dialog
        open={editorOpen}
        onClose={closeEditor}
        variant="sheet"
        label={editing ? `Edit template — ${editing.name}` : "New Slack template"}
        initialFocusRef={nameRef}
        footer={
          <>
            <button
              onClick={closeEditor}
              className="control rounded-lg border border-line bg-line px-3 text-caption text-fg"
            >
              Cancel
            </button>
            <button
              disabled={saving}
              onClick={handleSave}
              className="control rounded-lg bg-accent px-4 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save template"}
            </button>
          </>
        }
      >
        <div className="space-y-3 p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Name" required>
              <input
                ref={nameRef}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="control w-full rounded-lg border border-line bg-surface px-3 text-caption text-fg"
              />
            </Field>
            <Field label="Category">
              <input
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="control w-full rounded-lg border border-line bg-surface px-3 text-caption text-fg"
              />
            </Field>
          </div>
          <div>
            <div className="mb-1 text-caption font-medium text-fg">
              Default recipient <span className="font-normal text-fg-muted">(optional — pick on send otherwise)</span>
            </div>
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
            <div className="mb-1 text-caption font-medium text-fg">
              AI draft skill{" "}
              <span className="font-normal text-fg-muted">(optional — drafts the message from a PR/issue on send)</span>
            </div>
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
            <Field label="Body template" required help="Slack mrkdwn, or Block Kit JSON.">
              <VoiceTextarea
                rows={editorKit.kind === "text" ? 5 : 10}
                value={bodyTemplate}
                onValueChange={setBodyTemplate}
                wrapperClassName="mt-1"
                className="w-full rounded-lg border border-line bg-surface p-2.5 font-mono text-caption text-fg"
              />
            </Field>
            {!bodyTemplate.trim() && (
              <button
                type="button"
                onClick={() => setBodyTemplate(BLOCK_KIT_SAMPLE)}
                className="control mt-1 inline-flex items-center gap-1 rounded-md px-1 text-caption text-accent hover:bg-accent/10"
              >
                <Blocks aria-hidden className="h-3 w-3" /> Start from Block Kit
              </button>
            )}
            {editorKit.kind === "invalid" && (
              <p className="mt-1 text-caption text-danger">
                Looks like JSON but isn't valid Block Kit: {editorKit.error}. Keep placeholders inside strings, e.g. "{"{{summary}}"}".
              </p>
            )}
            {editorKit.kind === "blocks" && (
              <div className="mt-2 space-y-1">
                <div className="text-caption text-accent">Block Kit preview ({editorKit.blocks.length} blocks)</div>
                <BlockKitPreview blocks={editorKit.blocks} />
              </div>
            )}
            <p className="mt-1 text-caption text-fg-muted">
              Placeholders: <code>{"{{name}}"}</code>; <code>{"{{date}}"}</code> fills itself.
            </p>
          </div>

          {/* Smart visibility rules */}
          <div className="rounded-lg border border-line bg-surface">
            <button
              type="button"
              onClick={() => setRulesExpanded((v) => !v)}
              aria-expanded={rulesExpanded}
              className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-caption font-medium text-fg hover:bg-line/40"
            >
              <span className="inline-flex items-center gap-1.5">
                {rulesExpanded ? (
                  <ChevronDown aria-hidden className="h-3.5 w-3.5 text-fg-muted" />
                ) : (
                  <ChevronRight aria-hidden className="h-3.5 w-3.5 text-fg-muted" />
                )}
                Smart visibility rules
                <span className="font-normal text-fg-muted">(optional — leave blank to always show)</span>
              </span>
            </button>
            {rulesExpanded && (
              <div className="space-y-3 border-t border-line p-3">
                <label className="flex items-center gap-2 text-caption text-fg">
                  <input
                    type="checkbox"
                    checked={followUpOnly}
                    onChange={(e) => setFollowUpOnly(e.target.checked)}
                    className="h-4 w-4 accent-accent"
                  />
                  <span>
                    Follow-up only{" "}
                    <span className="text-fg-muted">(stays hidden unless triggered by another template)</span>
                  </span>
                </label>

                {!followUpOnly && (
                  <>
                    {/* Time windows */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-caption font-medium text-fg">Time windows (local time)</span>
                        <button
                          type="button"
                          onClick={() => setTimeWindows((prev) => [...prev, { start: "09:00", end: "12:00" }])}
                          className="control inline-flex items-center gap-1 rounded-md border border-line px-2 text-caption text-fg hover:bg-line"
                        >
                          <Plus aria-hidden className="h-3 w-3" /> Add window
                        </button>
                      </div>
                      {timeWindows.length === 0 ? (
                        <p className="text-caption text-fg-muted">Any time of day.</p>
                      ) : (
                        <div className="space-y-1.5">
                          {timeWindows.map((w, idx) => (
                            <div key={idx} className="flex items-center gap-2">
                              <input
                                type="time"
                                aria-label={`Window ${idx + 1} start`}
                                value={w.start}
                                onChange={(e) =>
                                  setTimeWindows((prev) =>
                                    prev.map((item, i) => (i === idx ? { ...item, start: e.target.value } : item))
                                  )
                                }
                                className="control rounded-lg border border-line bg-raised px-2 font-mono text-caption text-fg"
                              />
                              <span className="text-caption text-fg-muted">to</span>
                              <input
                                type="time"
                                aria-label={`Window ${idx + 1} end`}
                                value={w.end}
                                onChange={(e) =>
                                  setTimeWindows((prev) =>
                                    prev.map((item, i) => (i === idx ? { ...item, end: e.target.value } : item))
                                  )
                                }
                                className="control rounded-lg border border-line bg-raised px-2 font-mono text-caption text-fg"
                              />
                              <button
                                type="button"
                                aria-label={`Remove window ${idx + 1}`}
                                onClick={() => setTimeWindows((prev) => prev.filter((_, i) => i !== idx))}
                                className="hit-target inline-flex items-center justify-center rounded-md text-fg-muted hover:bg-line hover:text-danger"
                              >
                                <X aria-hidden className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Days of week */}
                    <div className="space-y-1.5">
                      <span className="text-caption font-medium text-fg">
                        Days of week <span className="font-normal text-fg-muted">(blank = every day)</span>
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {WEEKDAY_OPTIONS.map((d) => {
                          const active = daysOfWeek.includes(d.key);
                          return (
                            <button
                              key={d.key}
                              type="button"
                              aria-pressed={active}
                              onClick={() => toggleItem(daysOfWeek, d.key, setDaysOfWeek)}
                              className={`control rounded-md border px-2.5 text-caption font-medium ${
                                active
                                  ? "border-accent/50 bg-accent/15 text-accent"
                                  : "border-line bg-raised text-fg-muted hover:text-fg"
                              }`}
                            >
                              {d.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Max per day */}
                    <Field label="Max sends per day" help="Leave blank for unlimited.">
                      <input
                        type="number"
                        min={1}
                        step={1}
                        value={maxPerDay}
                        onChange={(e) => setMaxPerDay(e.target.value)}
                        placeholder="Unlimited"
                        className="control w-32 rounded-lg border border-line bg-raised px-3 text-caption text-fg"
                      />
                    </Field>

                    {/* Requires sent today */}
                    {otherTemplates.length > 0 && (
                      <div className="space-y-1.5">
                        <span className="text-caption font-medium text-fg">
                          Requires sent today{" "}
                          <span className="font-normal text-fg-muted">(only show after these are sent)</span>
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {otherTemplates.map((t) => {
                            const active = requiresTemplateIds.includes(t.id);
                            return (
                              <button
                                key={t.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() => toggleItem(requiresTemplateIds, t.id, setRequiresTemplateIds)}
                                className={`control rounded-md border px-2.5 text-caption ${
                                  active
                                    ? "border-accent/50 bg-accent/15 text-accent"
                                    : "border-line bg-raised text-fg-muted hover:text-fg"
                                }`}
                              >
                                {t.name}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Hide after sent today */}
                    {otherTemplates.length > 0 && (
                      <div className="space-y-1.5">
                        <span className="text-caption font-medium text-fg">
                          Hide after sent today{" "}
                          <span className="font-normal text-fg-muted">(suppress once any of these is sent)</span>
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {otherTemplates.map((t) => {
                            const active = hideAfterTemplateIds.includes(t.id);
                            return (
                              <button
                                key={t.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() => toggleItem(hideAfterTemplateIds, t.id, setHideAfterTemplateIds)}
                                className={`control rounded-md border px-2.5 text-caption ${
                                  active
                                    ? "border-accent/50 bg-accent/15 text-accent"
                                    : "border-line bg-raised text-fg-muted hover:text-fg"
                                }`}
                              >
                                {t.name}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </>
                )}

                {/* Follow-up template */}
                {otherTemplates.length > 0 && (
                  <Field
                    label="Follow-up template"
                    help="Pinned at the top after sending this template (e.g. Back to Desk)."
                  >
                    <select
                      value={followUpTemplateId}
                      onChange={(e) => setFollowUpTemplateId(e.target.value)}
                      className="control w-full rounded-lg border border-line bg-raised px-3 text-caption text-fg"
                    >
                      <option value="">None</option>
                      {otherTemplates.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
              </div>
            )}
          </div>
          {formError && (
            <div role="alert" className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-caption text-danger">
              {formError}
            </div>
          )}
        </div>
      </Dialog>
    </div>
  );
}
