import { useEffect, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Bell,
  BellOff,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  GitPullRequest,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Send,
  X,
} from "lucide-react";
import { api } from "../api";
import { openFrontdoorChat } from "../lib/mentions";
import { Dialog } from "./ui/Dialog";
import { IconButton } from "./ui/IconButton";
import { Switch } from "./ui/Switch";
import {
  loadNotificationPrefs,
  notificationPermission,
  playAlertChime,
  requestNotificationPermission,
  saveNotificationPrefs,
  type NotificationPrefs,
} from "../lib/notifications";
import { HostBadge } from "./HostBadge";
import type { AttentionItem, AttentionSnapshot, RunRecord } from "../types";

interface AttentionDrawerProps {
  open: boolean;
  onClose: () => void;
  snapshot: AttentionSnapshot;
  onSnapshotChange: (snap: AttentionSnapshot) => void;
  onOpenRun: (runId: string) => void;
  onOpenPr: (projectId: string, prNumber: number) => void;
  onOpenTasks: (taskId?: string) => void;
  onOpenRunsTab: () => void;
  onOpenSlack: () => void;
  onToast: (msg: string) => void;
  /** Runs, to show the machine of an item that belongs to one. */
  runs?: RunRecord[];
}

function relativeTime(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "just now";
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function kindLabel(kind: AttentionItem["kind"]): string {
  switch (kind) {
    case "run_waiting":
      return "Waiting for input";
    case "run_failed":
      return "Run failed";
    case "run_unhealthy":
      return "Run stalled";
    case "coordinator_stall":
      return "Coordinator needs you";
    case "pr_failing_ci":
      return "CI failing";
    case "pr_needs_review":
      return "PR review";
    case "tsk_blocked":
      return "Blocked task";
    case "tsk_reminder":
      return "Task reminder";
    case "slack_sweep":
      return "Slack emergency";
    case "slack_saved":
      return "Slack Later";
    case "mcp_confirmation":
      return "Approval needed";
    case "hermes_budget":
      return "Budget";
    case "notification":
      return "Front door needs you";
  }
}

export function AttentionDrawer({
  open,
  onClose,
  snapshot,
  onSnapshotChange,
  onOpenRun,
  onOpenPr,
  onOpenTasks,
  onOpenRunsTab,
  onOpenSlack,
  onToast,
  runs,
}: AttentionDrawerProps) {
  const [prefs, setPrefs] = useState<NotificationPrefs>(loadNotificationPrefs);
  const [perm, setPerm] = useState(notificationPermission);
  const [refreshing, setRefreshing] = useState(false);
  const [showSnoozed, setShowSnoozed] = useState(false);
  const [snoozedItems, setSnoozedItems] = useState<AttentionItem[] | null>(null);
  const [replyOpenKey, setReplyOpenKey] = useState<string | null>(null);
  const [replyText, setReplyText] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);

  useEffect(() => {
    if (open) setPerm(notificationPermission());
  }, [open]);

  useEffect(() => {
    if (!open || !showSnoozed) {
      setSnoozedItems(null);
      return;
    }
    api
      .getAttention(true)
      .then((s) => setSnoozedItems(s.items))
      .catch(() => {});
  }, [open, showSnoozed, snapshot.updated_at]);

  const displayedItems = showSnoozed && snoozedItems ? snoozedItems : snapshot.items;

  const updatePrefs = (patch: Partial<NotificationPrefs>) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    saveNotificationPrefs(next);
  };

  const handleEnableDesktop = async () => {
    const p = await requestNotificationPermission();
    setPerm(p);
    if (p === "granted") {
      updatePrefs({ desktopEnabled: true });
      onToast("Desktop notifications enabled");
    } else if (p === "denied") {
      onToast("Browser blocked notifications — allow them in site settings");
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      const next = await api.refreshAttention();
      onSnapshotChange(next);
    } catch {
      onToast("Failed to refresh attention inbox");
    } finally {
      setRefreshing(false);
    }
  };

  const handleDismiss = async (key: string) => {
    setBusyKey(key);
    try {
      const res = await api.dismissAttention(key);
      onSnapshotChange(res.snapshot);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSnooze = async (key: string, minutes: number, label: string) => {
    setBusyKey(key);
    try {
      const res = await api.snoozeAttention(key, minutes);
      onSnapshotChange(res.snapshot);
      onToast(`Snoozed ${label}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleRestore = async (key: string) => {
    setBusyKey(key);
    try {
      const res = await api.restoreAttention(key);
      onSnapshotChange(res.snapshot);
      onToast("Restored to inbox");
    } finally {
      setBusyKey(null);
    }
  };

  const handleInlineReply = async (item: AttentionItem) => {
    if (!item.run_id || !replyText.trim()) return;
    setBusyKey(item.key);
    try {
      await api.replyRun(item.run_id, replyText.trim());
      setReplyText("");
      setReplyOpenKey(null);
      onToast("Reply sent to run");
      const next = await api.refreshAttention();
      onSnapshotChange(next);
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Failed to send reply");
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfirmation = async (item: AttentionItem, decision: "approve" | "deny") => {
    if (!item.token) return;
    setBusyKey(item.key);
    try {
      if (decision === "approve") await api.mcpApprove(item.token);
      else await api.mcpDeny(item.token);
      onToast(decision === "approve" ? "Approved" : "Denied");
      onSnapshotChange(await api.refreshAttention());
    } catch (e) {
      onToast(e instanceof Error ? e.message : `Failed to ${decision}`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleRerunCi = async (item: AttentionItem) => {
    if (!item.project_id || !item.pr_number) return;
    setBusyKey(item.key);
    try {
      await api.rerunFailedChecks(item.project_id, item.pr_number);
      onToast(`Re-running failed checks on PR #${item.pr_number}`);
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Failed to rerun CI");
    } finally {
      setBusyKey(null);
    }
  };

  const handleJump = (item: AttentionItem) => {
    if (item.chat_id) {
      openFrontdoorChat(item.chat_id);
      onClose();
    } else if (item.run_id) {
      onOpenRun(item.run_id);
      onClose();
    } else if (item.kind === "coordinator_stall") {
      onOpenRunsTab();
      onClose();
    } else if (item.project_id && item.pr_number) {
      onOpenPr(item.project_id, item.pr_number);
      onClose();
    } else if (item.task_id) {
      onOpenTasks(item.task_id);
      onClose();
    } else if (item.kind === "slack_sweep" || item.kind === "slack_saved") {
      onOpenSlack();
      onClose();
    }
  };

  return (
    <Dialog open={open} onClose={onClose} label="Needs attention" hideHeader variant="drawer">
      <div className="flex h-full min-h-0 flex-col">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
          <div className="flex items-center gap-2">
            <Bell className="h-4 w-4 text-indigo-400" />
            <h2 className="text-body font-semibold text-zinc-100">Needs attention</h2>
            {snapshot.total_count > 0 && (
              <span className="rounded-full bg-indigo-500/20 px-2 py-0.5 text-caption font-medium text-indigo-300">
                {snapshot.total_count}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1">
            <IconButton label="Refresh now" onClick={handleRefresh} disabled={refreshing}>
              <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} aria-hidden />
            </IconButton>
            <IconButton label="Close" onClick={onClose}>
              <X className="h-4 w-4" aria-hidden />
            </IconButton>
          </div>
        </div>

        {/* Notification controls bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 bg-zinc-900/40 px-4 py-2 text-caption">
          <div className="flex items-center gap-2">
            {perm === "granted" ? (
              <button
                onClick={() => updatePrefs({ desktopEnabled: !prefs.desktopEnabled })}
                className={`control inline-flex items-center gap-1 rounded-md px-2 border text-caption transition ${
                  prefs.desktopEnabled
                    ? "border-indigo-500/40 bg-indigo-500/15 text-indigo-300"
                    : "border-zinc-700 bg-zinc-900 text-zinc-400"
                }`}
              >
                {prefs.desktopEnabled ? <Bell className="h-3 w-3" /> : <BellOff className="h-3 w-3" />}
                Desktop {prefs.desktopEnabled ? "On" : "Off"}
              </button>
            ) : perm !== "unsupported" ? (
              <button
                onClick={handleEnableDesktop}
                className="control inline-flex items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2 text-caption text-indigo-300 hover:bg-indigo-500/25"
              >
                <Bell className="h-3 w-3" />
                Enable desktop alerts
              </button>
            ) : null}

            {/* A switch with on/off text (G-24). */}
            <Switch
              label="Sound"
              description={prefs.soundEnabled ? "On" : "Off"}
              checked={prefs.soundEnabled}
              onChange={(next) => {
                updatePrefs({ soundEnabled: next });
                if (next) playAlertChime("info");
              }}
            />
            <Switch
              label="Toasts"
              description={prefs.toastEnabled ? "On" : "Off"}
              checked={prefs.toastEnabled}
              onChange={(next) => updatePrefs({ toastEnabled: next })}
            />
          </div>

          {snapshot.snoozed_count > 0 && (
            <button
              onClick={() => setShowSnoozed((v) => !v)}
              className="text-caption text-zinc-400 hover:text-zinc-200 underline underline-offset-2"
            >
              {showSnoozed ? "Hide snoozed" : `Show snoozed (${snapshot.snoozed_count})`}
            </button>
          )}
        </div>

        {/* Items list */}
        <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
          {displayedItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-center">
              <CheckCircle2 className="h-9 w-9 text-emerald-500/70 mb-2" />
              <p className="text-body font-medium text-zinc-200">All clear</p>
              <p className="mt-1 text-caption text-zinc-500 max-w-[260px]">
                No runs waiting for input, stalled coordinators, failing PRs, or blocked tasks.
              </p>
            </div>
          ) : (
            displayedItems.map((item) => {
              const isSnoozed = Boolean(item.snoozed_until);
              const isBusy = busyKey === item.key;
              const isReplyOpen = replyOpenKey === item.key;

              return (
                <div
                  key={item.key}
                  className={`rounded-lg border p-3 transition ${
                    isSnoozed
                      ? "border-zinc-800/60 bg-zinc-900/30 opacity-65"
                      : item.severity === "urgent"
                        ? "border-amber-500/40 bg-amber-950/15"
                        : item.severity === "warning"
                          ? "border-rose-500/30 bg-rose-950/10"
                          : "border-zinc-800 bg-zinc-900/50"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      onClick={() => handleJump(item)}
                      className="flex-1 text-left group"
                    >
                      <div className="flex items-center gap-1.5 text-caption">
                        {item.severity === "urgent" ? (
                          <AlertCircle className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                        ) : item.kind.startsWith("pr_") ? (
                          <GitPullRequest className="h-3.5 w-3.5 text-sky-400 shrink-0" />
                        ) : (
                          <AlertTriangle className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                        )}
                        <span className="font-medium text-zinc-300">{kindLabel(item.kind)}</span>
                        {item.run_id && (() => {
                          const r = runs?.find((x) => x.id === item.run_id);
                          return <HostBadge hostName={r?.host_name} hostState={r?.host_state} className="shrink-0" />;
                        })()}
                        {item.project_name && (
                          <span className="truncate rounded bg-zinc-800 px-1.5 py-0.5 text-caption text-zinc-400">
                            {item.project_name}
                          </span>
                        )}
                        <span className="ml-auto text-caption text-zinc-500 shrink-0">
                          {relativeTime(item.timestamp)}
                        </span>
                      </div>
                      <p className="mt-1 text-caption font-medium text-zinc-100 group-hover:text-indigo-300 line-clamp-1">
                        {item.title}
                      </p>
                      <p className="mt-0.5 text-caption text-zinc-400 line-clamp-2">
                        {item.subtitle}
                      </p>
                    </button>
                  </div>

                  {/* Inline quick-reply box for waiting runs */}
                  {item.kind === "run_waiting" && item.run_id && isReplyOpen && (
                    <div className="mt-2.5 flex gap-1.5">
                      <input
                        type="text"
                        value={replyText}
                        onChange={(e) => setReplyText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault();
                            void handleInlineReply(item);
                          }
                        }}
                        placeholder="Type reply to agent…"
                        autoFocus
                        className="control flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 text-caption text-zinc-100 placeholder-zinc-500 focus:border-indigo-500"
                      />
                      <button
                        onClick={() => void handleInlineReply(item)}
                        disabled={isBusy || !replyText.trim()}
                        className="control inline-flex items-center gap-1 rounded-md bg-accent px-2.5 text-caption font-medium text-surface hover:bg-accent/90 disabled:opacity-50"
                      >
                        <Send className="h-3 w-3" />
                      </button>
                    </div>
                  )}

                  {/* Action row */}
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-caption">
                    {item.kind === "run_waiting" && item.run_id && (
                      <button
                        onClick={() => {
                          setReplyOpenKey(isReplyOpen ? null : item.key);
                          setReplyText("");
                        }}
                        className="control inline-flex items-center gap-1 rounded bg-indigo-500/20 px-2 font-medium text-indigo-300 hover:bg-indigo-500/30"
                      >
                        <MessageSquare className="h-3 w-3" />
                        {isReplyOpen ? "Cancel" : "Quick reply"}
                      </button>
                    )}

                    {item.kind === "mcp_confirmation" && item.token && (
                      <>
                        <button
                          onClick={() => void handleConfirmation(item, "approve")}
                          disabled={isBusy}
                          className="control inline-flex items-center gap-1 rounded bg-emerald-500/20 px-2 font-medium text-emerald-300 hover:bg-emerald-500/30 disabled:opacity-50"
                        >
                          <Check className="h-3 w-3" aria-hidden />
                          Approve
                        </button>
                        <button
                          onClick={() => void handleConfirmation(item, "deny")}
                          disabled={isBusy}
                          className="control inline-flex items-center gap-1 rounded bg-rose-500/15 px-2 font-medium text-rose-300 hover:bg-rose-500/25 disabled:opacity-50"
                        >
                          <X className="h-3 w-3" aria-hidden />
                          Deny
                        </button>
                      </>
                    )}

                    {item.kind === "pr_failing_ci" && item.project_id && item.pr_number && (
                      <button
                        onClick={() => void handleRerunCi(item)}
                        disabled={isBusy}
                        className="control inline-flex items-center gap-1 rounded bg-sky-500/15 px-2 font-medium text-sky-300 hover:bg-sky-500/25 disabled:opacity-50"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Rerun CI
                      </button>
                    )}

                    {item.pr_url && (
                      <a
                        href={item.pr_url}
                        target="_blank"
                        rel="noreferrer"
                        data-external
                        className="control inline-flex items-center gap-1 rounded bg-zinc-800 px-2 text-zinc-300 hover:bg-zinc-700"
                      >
                        <ExternalLink className="h-3 w-3" />
                        {item.kind === "slack_saved" ? "Slack" : "GitHub"}
                      </a>
                    )}

                    <div className="ml-auto flex items-center gap-1">
                      {isSnoozed ? (
                        <button
                          onClick={() => void handleRestore(item.key)}
                          disabled={isBusy}
                          className="control rounded px-1.5 text-indigo-300 hover:bg-zinc-800"
                        >
                          Unsnooze
                        </button>
                      ) : (
                        <>
                          <button
                            onClick={() => void handleSnooze(item.key, 60, "1 hour")}
                            disabled={isBusy}
                            className="control inline-flex items-center gap-0.5 rounded px-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                          >
                            <Clock className="h-3 w-3" aria-hidden />
                            Snooze 1h
                          </button>
                          <button
                            onClick={() => void handleSnooze(item.key, 60 * 16, "until tomorrow")}
                            disabled={isBusy}
                            title="Snooze until tomorrow"
                            className="control rounded px-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                          >
                            Snooze 16h
                          </button>
                          <button
                            onClick={() => void handleDismiss(item.key)}
                            disabled={isBusy}
                            title="Dismiss"
                            className="control rounded px-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                          >
                            Dismiss
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </Dialog>
  );
}
