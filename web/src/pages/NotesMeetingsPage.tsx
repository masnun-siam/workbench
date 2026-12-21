// @ui-tokens
import { tidyNoteName } from "../components/notes/noteName";
import { useEffect, useMemo, useRef, useState } from "react";
import { useListNav } from "../lib/shortcuts/useListNav";
import Select from "../components/Select";
import { VoiceTextarea } from "../components/DictationControls";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowLeft,
  Calendar,
  Check,
  Copy,
  FileText,
  FolderInput,
  GitBranch,
  ListTodo,
  Loader2,
  MessageSquare,
  MessageSquarePlus,
  MoreHorizontal,
  RefreshCw,
  Save,
  Search,
  Send,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { setPageContext } from "../lib/pageContext";
import { api, ApiError } from "../api";
import { MarkdownContent } from "../components/MarkdownContent";
import { PropertiesBlock } from "../components/notes/PropertiesBlock";
import { openTaskDraft } from "../lib/taskDraft";
import { closeView, setParams, useUrlParam } from "../lib/urlState";
import { useMediaQuery } from "../lib/useMediaQuery";
import { useConfirm } from "../lib/confirm";
import { useToast } from "../lib/toast";
import { usePaletteActions, type PaletteCommand } from "../lib/paletteActions";
import { openQuickPrompt } from "../lib/quickPromptDraft";
import { openQuickCapture } from "../lib/quickNoteDraft";
import { useAgentLaunch } from "../lib/agentLaunch";
import { formatNumber } from "../lib/format";
import { AppLink } from "../components/ui/AppLink";
import { CollapsiblePane, DetailNotFound, ListDetail } from "../components/ui/ListDetail";
import { PageHeader } from "../components/ui/PageHeader";
import { Tabs } from "../components/ui/Tabs";
import { SegmentedControl } from "../components/ui/SegmentedControl";
import { Menu, type MenuItem } from "../components/ui/Menu";
import { Switch } from "../components/ui/Switch";
import { IconButton } from "../components/ui/IconButton";
import { Time } from "../components/ui/Time";
import { EmptyState, ErrorState, NoResults } from "../components/ui/ListState";
import { ListSkeleton } from "../components/ui/Skeleton";
import { ProjectLabel } from "../components/ui/ProjectScope";
import { Dialog } from "../components/ui/Dialog";
import { PermissionModeChip } from "../components/ui/PermissionModeChip";
import { EngineSelect } from "../components/AgentSelect";
import { agentLabel, useAgents } from "../lib/agents";
import type {
  Engine,
  NoteEntry,
  OpenMarkdownTarget,
  PermissionMode,
  ProjectRecord,
  ResolvedNote,
} from "../types";

interface NotesMeetingsPageProps {
  projects: ProjectRecord[];
  /** Global project (⌘P switcher); the Projects source lists its markdown. */
  selectedProjectId: string;
  /** No longer used: the project is read-only here and changed from the global switcher. */
  defaultEngine: Engine;
  defaultPermissionMode: PermissionMode;
  onRunCreated: (runId: string) => void;
  /** Switch to the Tasks page (the draft is passed through lib/taskDraft). */
  onOpenTasks?: () => void;
  /** External markdown file opened from a run session (branch/worktree aware). */
  openTarget?: OpenMarkdownTarget | null;
  /** Jump back to the originating run session. */
  onReturnToRun?: (runId: string) => void;
  isActive?: boolean;
}

type Source = "meetings" | "obsidian" | "project";
type ViewMode = "review" | "edit" | "diff";

const SOURCE_TABS = [
  { id: "meetings", label: "Meetings" },
  { id: "obsidian", label: "Obsidian" },
  { id: "project", label: "Projects" },
];

const TIP_KEY = "wb.notes.tip.dismissed";
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const isDotPath = (p: string) => p.split("/").some((s) => s.startsWith("."));

function loadTipDismissed(): boolean {
  try {
    return localStorage.getItem(TIP_KEY) === "1";
  } catch {
    return false;
  }
}

function monthOf(f: NoteEntry): string {
  const m = /^(\d{4})-(\d{2})/.exec(f.meeting_date ?? "");
  if (!m) return "Undated";
  return `${MONTHS[Number(m[2]) - 1] ?? m[2]} ${m[1]}`;
}

function groupByMonth(entries: NoteEntry[]): { label: string; items: NoteEntry[] }[] {
  const groups: { label: string; items: NoteEntry[] }[] = [];
  for (const f of entries) {
    const label = monthOf(f);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(f);
    else groups.push({ label, items: [f] });
  }
  return groups;
}

const START_TRUNCATE = { direction: "rtl", textAlign: "left" } as const;

const inputCls =
  "control w-full rounded-lg border border-line bg-raised px-2.5 text-body text-fg placeholder:text-fg-muted";
const secondaryBtn =
  "control inline-flex items-center justify-center gap-1.5 rounded-lg border border-line bg-raised px-3 text-body text-fg hover:bg-line disabled:cursor-not-allowed disabled:opacity-50";
const primaryBtn =
  "control inline-flex items-center justify-center gap-1.5 rounded-lg bg-accent px-3 text-caption font-semibold text-surface hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-50";

function computeOrderedLineDiff(
  beforeText: string,
  afterText: string
): { kind: "same" | "del" | "add"; text: string }[] {
  const a = beforeText.replace(/\r\n/g, "\n").split("\n");
  const b = afterText.replace(/\r\n/g, "\n").split("\n");

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start++;
  }

  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }

  const rows: { kind: "same" | "del" | "add"; text: string }[] = [];
  for (let i = 0; i < start; i++) {
    rows.push({ kind: "same", text: a[i] });
  }

  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);
  const m = midA.length;
  const n = midB.length;

  if (m === 0 && n === 0) {
    return rows;
  }

  if (m * n > 200_000) {
    for (const line of midA) rows.push({ kind: "del", text: line });
    for (const line of midB) rows.push({ kind: "add", text: line });
  } else {
    const dp = new Int32Array((m + 1) * (n + 1));
    const cols = n + 1;
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          dp[i * cols + j] = dp[(i + 1) * cols + (j + 1)] + 1;
        } else {
          const down = dp[(i + 1) * cols + j];
          const right = dp[i * cols + (j + 1)];
          dp[i * cols + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        rows.push({ kind: "same", text: midA[i] });
        i++;
        j++;
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
        rows.push({ kind: "del", text: midA[i] });
        i++;
      } else {
        rows.push({ kind: "add", text: midB[j] });
        j++;
      }
    }
    while (i < m) {
      rows.push({ kind: "del", text: midA[i++] });
    }
    while (j < n) {
      rows.push({ kind: "add", text: midB[j++] });
    }
  }

  for (let i = endA + 1; i < a.length; i++) {
    rows.push({ kind: "same", text: a[i] });
  }
  return rows;
}


export function NotesMeetingsPage({
  projects,
  selectedProjectId,
  defaultEngine,
  defaultPermissionMode,
  onRunCreated,
  onOpenTasks,
  openTarget,
  onReturnToRun,
  isActive = true,
}: NotesMeetingsPageProps) {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const launch = useAgentLaunch();
  const agents = useAgents();
  const isWide = useMediaQuery("(min-width: 1024px)");
  const isXl = useMediaQuery("(min-width: 1280px)");

  // View state lives in the URL (D-35).
  const [sourceParam] = useUrlParam("source");
  const source: Source = sourceParam === "obsidian" || sourceParam === "project" ? sourceParam : "meetings";
  const [path, setPath] = useUrlParam("path");
  const [qParam, setQ] = useUrlParam("q");
  const [folderParam, setFolder] = useUrlParam("folder");
  const folder = folderParam ?? "";
  const q = (qParam ?? "").trim();
  const projectId = selectedProjectId;

  const [queryInput, setQueryInput] = useState(qParam ?? "");
  const lastWritten = useRef(qParam ?? "");
  const [contentSearch, setContentSearch] = useState(false);
  const [indexUnavailable, setIndexUnavailable] = useState(false);
  const [rescanning, setRescanning] = useState(false);

  const [resolvedMeta, setResolvedMeta] = useState<ResolvedNote | null>(null);
  const [sourceRun, setSourceRun] = useState<{ id: string; title: string } | null>(null);
  const [resolvingTarget, setResolvingTarget] = useState(false);
  const [copiedFeedback, setCopiedFeedback] = useState(false);
  const [sendingToSession, setSendingToSession] = useState(false);
  const resolvedMetaRef = useRef<ResolvedNote | null>(null);
  resolvedMetaRef.current = resolvedMeta;
  const pendingTargetRef = useRef(Boolean(openTarget));
  const [viewMode, setViewMode] = useState<ViewMode>("review");

  const [rawContent, setRawContent] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [savingFile, setSavingFile] = useState(false);
  const [snapshotBefore, setSnapshotBefore] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");
  const [moveMessage, setMoveMessage] = useState("");
  const [tipDismissed, setTipDismissed] = useState(loadTipDismissed);

  // Selection inline comment composer
  const viewerRef = useRef<HTMLDivElement | null>(null);
  const [selectionQuote, setSelectionQuote] = useState("");
  const [commentDraft, setCommentDraft] = useState("");
  const [showGeneralComment, setShowGeneralComment] = useState(false);

  // Comment rail: shown with comments, or when the user opens it (wide); a drawer below 1280px.
  const [railWanted, setRailWanted] = useState(false);
  const [railDrawer, setRailDrawer] = useState(false);

  // Dispatch comments state
  const [dispatchEngine, setDispatchEngine] = useState<Engine>(defaultEngine);
  const [extraInstructions, setExtraInstructions] = useState("");
  const [dispatching, setDispatching] = useState(false);

  // Move / Rename state
  const [showMoveModal, setShowMoveModal] = useState(false);
  const [moveFolder, setMoveFolder] = useState("");
  const [moveName, setMoveName] = useState("");
  const [moveError, setMoveError] = useState("");
  const [movingNote, setMovingNote] = useState(false);

  const touchedEngineRef = useRef(false);
  const lastEntryRef = useRef<NoteEntry | null>(null);

  useEffect(() => {
    setPageContext("note", path);
  }, [path]);

  useEffect(() => {
    if (!touchedEngineRef.current) setDispatchEngine(defaultEngine);
  }, [defaultEngine]);

  // Search: the input is local, the URL gets the debounced value (replace); Back restores the input.
  useEffect(() => {
    const next = qParam ?? "";
    if (next !== lastWritten.current) {
      lastWritten.current = next;
      setQueryInput(next);
    }
  }, [qParam]);

  useEffect(() => {
    const t = setTimeout(() => {
      const v = queryInput.trim();
      if (v !== lastWritten.current.trim()) {
        lastWritten.current = v;
        setQ(v || null, { push: false });
      }
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryInput]);

  const clearSearch = () => {
    setQueryInput("");
    lastWritten.current = "";
    setQ(null, { push: false });
  };

  const switchSource = (id: string) => {
    if (id === source) return;
    setQueryInput("");
    lastWritten.current = "";
    setContentSearch(false);
    setIndexUnavailable(false);
    setActionError("");
    setParams({ source: id, q: null, folder: null, path: null });
  };

  // "Search contents" needs the vault index (Obsidian only).
  const rag = useQuery({
    queryKey: ["vault-rag-status"],
    queryFn: () => api.vaultRagStatus(),
    enabled: source === "obsidian",
    staleTime: 60_000,
    retry: false,
  });
  const contentBlockedReason: string | null = indexUnavailable
    ? "Vault index unavailable"
    : rag.data
      ? !rag.data.enabled
        ? "Vault index is off"
        : rag.data.notes === 0
          ? "Vault index is empty"
          : null
      : rag.isError
        ? "Vault index unavailable"
        : null;
  const contentChecked = contentSearch && !contentBlockedReason;
  const contentOn = source === "obsidian" && contentChecked && Boolean(q);

  const listQuery = useQuery({
    queryKey: ["notes-tree", source, source === "project" ? projectId : "", q, folder, contentOn],
    queryFn: () =>
      api.listNotesTree({
        source,
        projectId: source === "project" ? projectId : undefined,
        q: q || undefined,
        folder: folder || undefined,
        scope: contentOn ? "content" : undefined,
      }),
    // The old list stays while a new search loads, but never across sources or projects.
    placeholderData: (prev, prevQuery) =>
      prevQuery && prevQuery.queryKey[1] === source && prevQuery.queryKey[2] === (source === "project" ? projectId : "")
        ? prev
        : undefined,
    retry: (n, err) => !(err instanceof ApiError && err.status === 409) && n < 1,
  });
  const listError = listQuery.error;
  const list409 = listError instanceof ApiError && listError.status === 409;
  useEffect(() => {
    if (list409) setIndexUnavailable(true);
  }, [list409]);

  // Meeting Manager files live in the Meetings tab, not in the Obsidian list.
  const { data: appSettings } = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });
  const meetingRoot = (appSettings?.meeting_manager_folder ?? "").replace(/\/+$/, "");
  const entries = useMemo(
    () =>
      (listQuery.data?.entries ?? []).filter(
        (f) =>
          !isDotPath(f.folder) &&
          !(source === "obsidian" && meetingRoot && (f.path === meetingRoot || f.path.startsWith(`${meetingRoot}/`))),
      ),
    [listQuery.data, source, meetingRoot],
  );
  const searchRef = useRef<HTMLInputElement>(null);
  const { rowProps } = useListNav({
    listKey: "notes",
    items: entries,
    getId: (f) => f.path,
    enabled: isActive,
    onOpen: (id) => {
      setMoveMessage("");
      setActionError("");
      setPath(id);
    },
    searchRef,
  });
  const folderOptions = useMemo(() => {
    const fs = (listQuery.data?.folders ?? []).filter((f) => !isDotPath(f));
    return folder && !fs.includes(folder) ? [folder, ...fs] : fs;
  }, [listQuery.data, folder]);

  const resolvedHere = Boolean(resolvedMeta && path && resolvedMeta.path === path);

  const fileQuery = useQuery({
    queryKey: ["note-file", path],
    queryFn: () => api.readNoteFile(path!),
    enabled: Boolean(path) && !resolvedHere,
    retry: (n, err) => !(err instanceof ApiError && err.status === 404) && n < 1,
  });
  const fileData = fileQuery.data;
  const refetchFileContent = fileQuery.refetch;

  const foundEntry = path ? entries.find((f) => f.path === path) : undefined;
  if (foundEntry) lastEntryRef.current = foundEntry;
  const selectedNote: NoteEntry | null = useMemo(() => {
    if (!path) return null;
    if (foundEntry) return foundEntry;
    if (lastEntryRef.current?.path === path) return lastEntryRef.current;
    if (resolvedMeta && resolvedMeta.path === path) {
      const dir = resolvedMeta.display_path.includes("/")
        ? resolvedMeta.display_path.split("/").slice(0, -1).join("/")
        : "";
      return {
        path,
        rel_path: resolvedMeta.display_path,
        name: resolvedMeta.name,
        folder: dir,
        modified_at: "",
        size_bytes: resolvedMeta.content.length,
        preview: "",
      };
    }
    return {
      path,
      rel_path: path,
      name: path.split("/").pop() || path,
      folder: path.split("/").slice(0, -1).join("/"),
      modified_at: "",
      size_bytes: 0,
      preview: "",
    };
  }, [path, foundEntry, resolvedMeta]);

  const notFound =
    Boolean(path) &&
    !foundEntry &&
    !resolvedHere &&
    fileQuery.error instanceof ApiError &&
    fileQuery.error.status === 404;

  // The open note changed: reset what belonged to the previous one.
  useEffect(() => {
    const meta = resolvedMetaRef.current;
    if (meta && meta.path !== path) {
      setResolvedMeta(null);
      setSourceRun(null);
    }
    if (!(meta && meta.path === path)) {
      setRawContent("");
      setSavedContent("");
    }
    setSnapshotBefore(null);
    setSelectionQuote("");
    setShowGeneralComment(false);
    setViewMode("review");
  }, [path]);

  useEffect(() => {
    if (fileData) {
      setRawContent(fileData.content);
      setSavedContent(fileData.content);
    }
  }, [fileData]);

  const applyResolvedNote = (res: ResolvedNote, push: boolean) => {
    setResolvedMeta(res);
    setRawContent(res.content);
    setSavedContent(res.content);
    setViewMode("review");
    setPath(res.path, { push });
  };

  useEffect(() => {
    if (!openTarget) return;
    let cancelled = false;
    pendingTargetRef.current = true;
    setResolvingTarget(true);
    setActionError("");
    setMoveMessage("");
    setSelectionQuote("");
    setSnapshotBefore(null);
    if (openTarget.runId) {
      setSourceRun({
        id: openTarget.runId,
        title: openTarget.runTitle || `Run ${openTarget.runId.slice(0, 8)}`,
      });
    } else {
      setSourceRun(null);
    }

    api
      .resolveNoteFile({
        path: openTarget.path,
        repoPath: openTarget.repoPath,
        branch: openTarget.branch,
        runId: openTarget.runId,
      })
      .then((res) => {
        if (cancelled) return;
        applyResolvedNote(res, false);
      })
      .catch((e) => {
        if (cancelled) return;
        setActionError(e instanceof Error ? e.message : `Could not open ${openTarget.path}`);
      })
      .finally(() => {
        pendingTargetRef.current = false;
        if (!cancelled) setResolvingTarget(false);
      });

    return () => {
      cancelled = true;
    };
  }, [openTarget?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-select the first note only from 1024px up and only when no path is set (replace history, D-34).
  useEffect(() => {
    if (!isWide || path || resolvingTarget || pendingTargetRef.current) return;
    if (listQuery.isPlaceholderData || entries.length === 0) return;
    setPath(entries[0].path, { push: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isWide, path, entries, resolvingTarget, listQuery.isPlaceholderData]);

  const { data: comments = [], refetch: refetchComments } = useQuery({
    queryKey: ["doc-comments", path],
    queryFn: () => api.listDocComments(path!),
    enabled: Boolean(path) && !notFound,
  });

  const captureViewerSelection = () => {
    if (viewMode !== "review") return;
    const sel = window.getSelection();
    const txt = sel?.toString().trim() || "";
    if (
      txt.length >= 3 &&
      viewerRef.current &&
      sel?.anchorNode &&
      viewerRef.current.contains(sel.anchorNode)
    ) {
      setSelectionQuote(txt.slice(0, 400));
      setShowGeneralComment(false);
    }
  };

  // Only capture a selection once the user has finished making it. While a
  // pointer (mouse/pen/touch) is held down the selection is still in progress,
  // so selectionchange events are ignored and the capture happens on release.
  // Touch selection handles don't fire pointer events, so selectionchange
  // outside a drag is debounced until the selection settles.
  useEffect(() => {
    if (viewMode !== "review") return;
    let pointerDown = false;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;

    const onPointerDown = () => {
      pointerDown = true;
      clearTimeout(settleTimer);
    };
    const onPointerUp = () => {
      if (!pointerDown) return;
      pointerDown = false;
      // Let the browser finalize the selection before reading it.
      clearTimeout(settleTimer);
      settleTimer = setTimeout(captureViewerSelection, 0);
    };
    const onSelectionChange = () => {
      if (pointerDown) return;
      clearTimeout(settleTimer);
      settleTimer = setTimeout(captureViewerSelection, 500);
    };

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("pointerup", onPointerUp);
    document.addEventListener("pointercancel", onPointerUp);
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      clearTimeout(settleTimer);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("pointerup", onPointerUp);
      document.removeEventListener("pointercancel", onPointerUp);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [viewMode]);

  const handleAddComment = async () => {
    if (!selectedNote || !commentDraft.trim()) return;
    setActionError("");
    try {
      await api.createDocComment({
        file_path: selectedNote.path,
        anchor_quote: selectionQuote.trim(),
        body: commentDraft.trim(),
      });
      setSelectionQuote("");
      setCommentDraft("");
      setShowGeneralComment(false);
      await refetchComments();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Failed to add comment");
    }
  };

  const handleSaveFile = async () => {
    if (!selectedNote || savingFile) return;
    setSavingFile(true);
    setActionError("");
    try {
      await api.writeNoteFile(selectedNote.path, rawContent);
      setSavedContent(rawContent);
      await refetchFileContent();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Failed to save note");
    } finally {
      setSavingFile(false);
    }
  };

  const openComments = comments.filter((c) => c.status === "open");
  const copyableComments = openComments.length > 0 ? openComments : comments;
  const noteTitle = selectedNote ? tidyNoteName(selectedNote.title || selectedNote.meeting_title || selectedNote.name) : "";

  const formatFeedbackForSession = () => {
    if (!selectedNote || copyableComments.length === 0) return "";
    const displayPath =
      resolvedMeta?.display_path || selectedNote.rel_path || selectedNote.path;
    const location = resolvedMeta?.branch
      ? `\`${displayPath}\` (branch \`${resolvedMeta.branch}\`)`
      : `\`${displayPath}\``;
    const lines = [`Please update ${location} based on my review feedback below:`];
    copyableComments.forEach((c, idx) => {
      if (c.anchor_quote?.trim()) {
        lines.push(
          `\n${idx + 1}. Regarding "${c.anchor_quote.trim()}":\n   ${c.body.trim()}`
        );
      } else {
        lines.push(`\n${idx + 1}. ${c.body.trim()}`);
      }
    });
    if (extraInstructions.trim()) {
      lines.push(`\nAdditional notes:\n${extraInstructions.trim()}`);
    }
    return lines.join("\n");
  };

  const handleCopyFeedback = async () => {
    const text = formatFeedbackForSession();
    if (!text) return;
    setActionError("");
    try {
      await navigator.clipboard.writeText(text);
      setCopiedFeedback(true);
      window.setTimeout(() => setCopiedFeedback(false), 2000);
    } catch {
      setActionError("Could not copy to clipboard");
    }
  };

  const copyPath = async () => {
    if (!selectedNote) return;
    try {
      await navigator.clipboard.writeText(selectedNote.path);
      toast.info("Copied path");
    } catch {
      toast.error("Could not copy to the clipboard");
    }
  };

  const plural = (n: number) => `${n} open comment${n === 1 ? "" : "s"}`;

  const handleSendToSession = async () => {
    if (!selectedNote || !sourceRun || openComments.length === 0 || sendingToSession) return;
    const run = sourceRun;
    setActionError("");
    await confirm({
      title: `Send ${plural(openComments.length)} to session`,
      target: noteTitle,
      body: `Sends the comments to “${run.title}” so it updates the note. You will switch back to that session.`,
      confirmLabel: "Send",
      onConfirm: async () => {
        setSendingToSession(true);
        try {
          const res = await api.dispatchDocComments({
            file_path: selectedNote.path,
            target_run_id: run.id,
            display_path: resolvedMeta?.display_path || selectedNote.rel_path,
            branch: resolvedMeta?.branch || undefined,
            extra_instructions: extraInstructions.trim() || undefined,
          });
          setSnapshotBefore(res.snapshot_before);
          setExtraInstructions("");
          await refetchComments();
          onReturnToRun?.(run.id);
        } finally {
          setSendingToSession(false);
        }
      },
    });
  };

  const handleDispatchComments = async () => {
    if (!selectedNote || openComments.length === 0 || dispatching) return;
    setActionError("");
    await confirm({
      title: `Send ${plural(openComments.length)} to agent`,
      target: noteTitle,
      body: (
        <span className="inline-flex flex-wrap items-center gap-1.5">
          Starts a new {agentLabel(agents, dispatchEngine)} run in
          <PermissionModeChip mode="auto" />
          mode to apply these comments to the note.
        </span>
      ),
      confirmLabel: "Send",
      onConfirm: async () => {
        setDispatching(true);
        try {
          const res = await api.dispatchDocComments({
            file_path: selectedNote.path,
            engine: dispatchEngine,
            permission_mode: "auto",
            extra_instructions: extraInstructions.trim() || undefined,
          });
          setSnapshotBefore(res.snapshot_before);
          setExtraInstructions("");
          await refetchComments();
          onRunCreated(res.run.id);
        } finally {
          setDispatching(false);
        }
      },
    });
  };

  const handleSwitchVariant = async (variantPath: string) => {
    if (!resolvedMeta) return;
    const v = resolvedMeta.variants.find((item) => item.path === variantPath);
    if (!v) return;
    setResolvingTarget(true);
    setActionError("");
    try {
      const res = await api.resolveNoteFile({
        path: v.path,
        repoPath: resolvedMeta.repo_root || undefined,
        branch: v.branch || undefined,
      });
      applyResolvedNote(res, true);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Failed to switch branch variant");
    } finally {
      setResolvingTarget(false);
    }
  };

  const handleDocLinkClick = (href: string): boolean => {
    const cleaned = href
      .trim()
      .split("#")[0]
      .split("?")[0]
      .replace(/:L?\d+(?:-L?\d+)?$/i, "");
    const isMd =
      cleaned.toLowerCase().endsWith(".md") &&
      (!/^https?:\/\//i.test(cleaned) ||
        /^https?:\/\/github\.com\/[^/]+\/[^/]+\/(blob|raw)\/.+\.md$/i.test(
          cleaned
        ));
    if (!isMd || !selectedNote) return false;

    // Resolve relative to current doc's directory or repo root.
    let targetHref = href.trim();
    if (
      !/^(https?:\/\/|file:\/\/|\/)/i.test(targetHref) &&
      resolvedMeta?.display_path
    ) {
      const baseDir = resolvedMeta.display_path.includes("/")
        ? resolvedMeta.display_path.split("/").slice(0, -1).join("/")
        : "";
      if (baseDir && (targetHref.startsWith("./") || targetHref.startsWith("../"))) {
        targetHref = `${baseDir}/${targetHref}`;
      }
    }
    const repoPath =
      resolvedMeta?.repo_root ||
      (selectedNote.path.startsWith("git://")
        ? undefined
        : selectedNote.path.split("/").slice(0, -1).join("/"));
    setResolvingTarget(true);
    setActionError("");
    api
      .resolveNoteFile({
        path: targetHref,
        repoPath,
        branch: resolvedMeta?.branch || undefined,
        runId: sourceRun?.id,
      })
      .then((res) => applyResolvedNote(res, true))
      .catch((e) =>
        setActionError(e instanceof Error ? e.message : `Could not open ${href}`)
      )
      .finally(() => setResolvingTarget(false));
    return true;
  };

  const extractActions = () => {
    if (!selectedNote) return;
    const repo = selectedNote.path.split("/").slice(0, -1).join("/") || "/";
    const prompt = `Read the meeting note at \`${selectedNote.path}\`. Extract every concrete action item, owner, and deadline. Suggest which ones should become \`tsk\` tasks or GitHub issues, and ask before creating them.`;
    void launch({
      title: "Extract actions",
      mode: defaultPermissionMode,
      skillOrPrompt: prompt,
      repo,
      engine: dispatchEngine,
      start: async (override) => {
        const run = await api.createRun({
          repo_path: repo,
          title: `Extract actions: ${selectedNote.meeting_title || selectedNote.name}`,
          prompt,
          engine: override ? override.engine : dispatchEngine,
          ...(override?.model ? { model: override.model } : {}),
          permission_mode: defaultPermissionMode,
        });
        qc.invalidateQueries({ queryKey: ["runs"] });
        return run;
      },
    });
  };

  // jev reading of the open meeting note (cached by content on the server); nothing shows when jev is off.
  const { data: meetingInsights } = useQuery({
    queryKey: ["meeting-insights", selectedNote?.path, selectedNote?.modified_at],
    queryFn: () => api.meetingInsights(selectedNote!.path),
    enabled: Boolean(selectedNote && source === "meetings" && !notFound),
    staleTime: 10 * 60_000,
    retry: false,
  });
  const insights = meetingInsights?.insights ?? null;

  const handleCreateTaskPrefilled = () => {
    if (!selectedNote) return;
    openTaskDraft({
      title: `Follow up: ${selectedNote.meeting_title || selectedNote.name.replace(/\.md$/, "")}`,
      notes: `Source note: ${selectedNote.path}`,
      projectId: insights?.project?.id,
    });
    onOpenTasks?.();
  };

  const handleCreateTskFromNote = async () => {
    if (!selectedNote) return;
    setActionError("");
    try {
      await api.createTskTask({
        title: `Follow up: ${selectedNote.meeting_title || selectedNote.name.replace(/\.md$/, "")}`,
        notes: `Source note: ${selectedNote.path}\n\n${selectedNote.preview}`,
        desk: true,
      });
      setMoveMessage("Added follow-up task to tsk board.");
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Failed to create tsk task");
    }
  };

  const handleMoveNote = async () => {
    if (!selectedNote || movingNote) return;
    setMovingNote(true);
    setMoveError("");
    try {
      const res = await api.moveNoteFile({
        path: selectedNote.path,
        new_name: moveName.trim() || undefined,
        target_folder: moveFolder.trim() || undefined,
      });
      setPath(res.new_path, { push: false });
      setShowMoveModal(false);
      setMoveMessage(`Moved via ${res.method}: ${res.new_path}`);
      await listQuery.refetch();
    } catch (e) {
      setMoveError(e instanceof Error ? e.message : "Failed to move/rename note");
    } finally {
      setMovingNote(false);
    }
  };

  const rescan = async () => {
    if (rescanning) return;
    setRescanning(true);
    try {
      const r = await listQuery.refetch();
      if (r.data) toast.info(`Rescanned ${formatNumber(r.data.entries.length)} files`);
      else toast.error("Could not rescan");
    } finally {
      setRescanning(false);
    }
  };

  const parsedDoc = useMemo(() => {
    const normalized = rawContent.replace(/\r\n/g, "\n");
    const trimmed = normalized.trimStart();
    if (!trimmed.startsWith("---\n")) {
      return { frontmatter: [] as [string, string][], body: normalized };
    }
    let endIdx = trimmed.indexOf("\n---\n", 4);
    let bodyStart = endIdx + 5;
    if (endIdx === -1 && trimmed.endsWith("\n---")) {
      endIdx = trimmed.length - 4;
      bodyStart = trimmed.length;
    }
    if (endIdx === -1) {
      return { frontmatter: [] as [string, string][], body: normalized };
    }
    const fmRaw = trimmed.slice(4, endIdx);
    const fmPairs: [string, string][] = fmRaw
      .split("\n")
      .map((line) => {
        const i = line.indexOf(":");
        if (i <= 0) return null;
        return [line.slice(0, i).trim(), line.slice(i + 1).trim()] as [string, string];
      })
      .filter((x): x is [string, string] => x !== null);
    return { frontmatter: fmPairs, body: trimmed.slice(bodyStart) };
  }, [rawContent]);

  const simpleDiffLines = useMemo(() => {
    if (snapshotBefore === null) return [];
    return computeOrderedLineDiff(snapshotBefore, rawContent);
  }, [snapshotBefore, rawContent]);

  const isDirty = rawContent !== savedContent;
  const writable = !resolvedMeta || resolvedMeta.writable;

  // Command palette: actions for the note on screen (⌘⇧K, "On this page").
  const paletteCommands: PaletteCommand[] = [];
  if (selectedNote) {
    const name = selectedNote.path.split(/[\\/]/).pop() || selectedNote.path;
    if (writable && viewMode !== "edit") {
      paletteCommands.push({ id: "note-edit", label: "Edit this note", sub: name, icon: Save, keywords: "write change", run: () => setViewMode("edit") });
    }
    if (viewMode !== "review") {
      paletteCommands.push({ id: "note-review", label: "Back to reading view", sub: name, icon: Search, run: () => setViewMode("review") });
    }
    paletteCommands.push(
      { id: "note-ask", label: "Ask an agent about this note", sub: `Attaches ${name} as context`, icon: Sparkles, run: () => openQuickPrompt({ attachContext: true }) },
      { id: "note-quick", label: "Quick note linked to this note", sub: "Capture a follow-up with this note as context", icon: MessageSquarePlus, run: () => openQuickCapture() },
      { id: "note-copy", label: "Copy note path", sub: selectedNote.path, icon: Send, run: copyPath },
    );
  }
  usePaletteActions("page", paletteCommands, isActive);

  /* ------------------------------ list pane ------------------------------ */

  const searchLabel = contentChecked ? "Search contents" : "Search file names";
  const searching = queryInput.trim() !== q || (listQuery.isFetching && Boolean(q));
  const projectName = projects.find((p) => p.id === projectId)?.name;

  const renderRow = (f: NoteEntry) => {
    const active = path === f.path;
    return (
      <li key={f.path} {...rowProps(f.path)}>
        <AppLink
          tab="notes"
          params={{ source, path: f.path, ...(folder ? { folder } : {}), ...(q ? { q } : {}) }}
          aria-current={active ? "page" : undefined}
          onClick={() => {
            setMoveMessage("");
            setActionError("");
          }}
          className={`block min-h-11 rounded-lg border px-3 py-2 md:min-h-8 ${
            active ? "border-accent/40 bg-accent/15" : "border-transparent hover:bg-raised"
          }`}
        >
          <span className="line-clamp-2 block text-body font-medium text-fg">
            {tidyNoteName(f.title || f.meeting_title || f.name)}
          </span>
          {f.meeting_date ? (
            <span className="mt-0.5 flex items-center gap-1.5 font-mono text-caption text-accent">
              <Calendar className="h-3 w-3 shrink-0" aria-hidden />
              {f.meeting_date} {f.meeting_time}
            </span>
          ) : (
            <span className="mt-0.5 flex items-center gap-1.5 text-caption text-fg-muted">
              <FileText className="h-3 w-3 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 truncate" style={START_TRUNCATE} title={f.folder || "root"}>
                <bdi>{f.folder || "root"}</bdi>
              </span>
            </span>
          )}
          {contentOn && f.preview && (
            <span className="mt-1 line-clamp-2 block text-caption text-fg-muted">{f.preview}</span>
          )}
        </AppLink>
      </li>
    );
  };

  let listBody;
  if (listQuery.isLoading || (listQuery.isError && list409)) {
    listBody = <ListSkeleton label="Scanning markdown files…" />;
  } else if (listQuery.isError) {
    listBody = (
      <ErrorState
        message={listError instanceof Error ? listError.message : "Could not load notes"}
        onRetry={() => listQuery.refetch()}
      />
    );
  } else if (entries.length === 0) {
    listBody = q ? (
      <NoResults query={q} onClear={clearSearch} />
    ) : folder ? (
      <EmptyState
        title={`No markdown files in ${folder}`}
        action={
          <button type="button" onClick={() => setFolder(null)} className={secondaryBtn}>
            Show all folders
          </button>
        }
      />
    ) : source === "project" ? (
      <EmptyState title={`No markdown files in ${projectName ?? "this project"}`} />
    ) : (
      <EmptyState
        title="No markdown files found"
        body={`Set the ${source === "meetings" ? "Meetings" : "Obsidian"} folder in Settings.`}
        action={
          <AppLink tab="settings" params={{ section: "notes" }} className={secondaryBtn}>
            Open settings
          </AppLink>
        }
      />
    );
  } else if (source === "meetings") {
    listBody = (
      <div>
        {groupByMonth(entries).map((g) => (
          <section key={g.label}>
            <h3 className="sticky top-0 z-10 bg-surface px-3 py-1 text-caption font-semibold text-fg-muted">
              {g.label}
            </h3>
            <ul className="space-y-1">{g.items.map(renderRow)}</ul>
          </section>
        ))}
      </div>
    );
  } else {
    listBody = <ul className="space-y-1">{entries.map(renderRow)}</ul>;
  }

  const listPane = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-2 border-b border-line p-3">
        <Tabs label="Note source" tabs={SOURCE_TABS} value={source} onChange={switchSource} />
        {source === "project" && <ProjectLabel />}
        <div className="flex gap-1.5">
          <div className="relative min-w-0 flex-1">
            <label htmlFor="notes-search" className="visually-hidden">
              {searchLabel}
            </label>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-muted" aria-hidden />
            <input
              id="notes-search"
              ref={searchRef}
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && queryInput) {
                  e.preventDefault();
                  clearSearch();
                }
              }}
              placeholder={searchLabel}
              autoComplete="off"
              className={`${inputCls} pl-8 pr-16`}
            />
            <div className="absolute right-0.5 top-1/2 flex -translate-y-1/2 items-center">
              {searching && (
                <span role="status" className="px-1">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-fg-muted" aria-hidden />
                  <span className="visually-hidden">Searching</span>
                </span>
              )}
              {queryInput && (
                <IconButton label="Clear search" onClick={clearSearch}>
                  <X className="h-3.5 w-3.5" aria-hidden />
                </IconButton>
              )}
            </div>
          </div>
          <IconButton label="Rescan folder" onClick={rescan} disabled={rescanning}>
            <RefreshCw className={`h-3.5 w-3.5 ${rescanning ? "animate-spin" : ""}`} aria-hidden />
          </IconButton>
        </div>
        {source !== "meetings" && folderOptions.length > 0 && (
          <Select
            aria-label="Filter by folder"
            value={folder}
            onChange={(e) => setFolder(e.target.value || null)}
            className={inputCls}
          >
            <option value="">All folders</option>
            {folderOptions.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </Select>
        )}
        {source === "obsidian" && (
          <Switch
            label="Search contents"
            description={contentBlockedReason ?? undefined}
            disabled={Boolean(contentBlockedReason)}
            checked={contentChecked}
            onChange={setContentSearch}
          />
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {contentOn && listQuery.data?.mode === "keyword" && (
          <p className="px-3 pb-1 text-caption text-fg-muted">Keyword results</p>
        )}
        {listBody}
      </div>
    </div>
  );

  /* ----------------------------- comment rail ----------------------------- */

  const railBody = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b border-line px-4 py-3 text-caption font-semibold text-fg-muted">
        Review comments ({comments.length})
      </div>
      <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
        {comments.map((c) => (
          <div
            key={c.id}
            className={`space-y-1.5 rounded-xl border p-3 text-caption ${
              c.status === "resolved"
                ? "border-line/60 bg-raised/30 opacity-60"
                : c.status === "sent"
                  ? "border-accent/30 bg-accent/10"
                  : "border-warning/30 bg-warning/10"
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="rounded bg-raised px-1.5 py-0.5 text-caption capitalize text-fg">{c.status}</span>
              <div className="flex items-center gap-1">
                {c.status !== "resolved" && (
                  <IconButton
                    label="Resolve comment"
                    onClick={async () => {
                      setActionError("");
                      try {
                        await api.updateDocComment(c.id, { status: "resolved" });
                        await refetchComments();
                      } catch (e) {
                        setActionError(e instanceof Error ? e.message : "Failed to resolve comment");
                      }
                    }}
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden />
                  </IconButton>
                )}
                <IconButton
                  label="Delete comment"
                  tone="danger"
                  onClick={async () => {
                    setActionError("");
                    try {
                      await api.deleteDocComment(c.id);
                      await refetchComments();
                    } catch (e) {
                      setActionError(e instanceof Error ? e.message : "Failed to delete comment");
                    }
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden />
                </IconButton>
              </div>
            </div>
            {c.anchor_quote && (
              <div className="line-clamp-2 break-words border-l-2 border-line pl-2 font-mono text-caption text-fg-muted">
                "{c.anchor_quote}"
              </div>
            )}
            <div className="whitespace-pre-wrap break-words text-fg">{c.body}</div>
          </div>
        ))}
        {comments.length === 0 && (
          <div className="py-8 text-center text-caption text-fg-muted">No comments on this note yet.</div>
        )}
      </div>

      {comments.length > 0 && (
        <div className="space-y-2 border-t border-line p-3">
          {openComments.length > 0 && (
            <div>
              <label htmlFor="notes-extra-instructions" className="block text-caption text-fg-muted">
                Extra instructions (optional)
              </label>
              <input
                id="notes-extra-instructions"
                value={extraInstructions}
                onChange={(e) => setExtraInstructions(e.target.value)}
                className={`mt-1 ${inputCls}`}
              />
            </div>
          )}
          {sourceRun ? (
            <>
              {openComments.length > 0 && (
                <button
                  disabled={sendingToSession}
                  onClick={handleSendToSession}
                  className={`${primaryBtn} w-full`}
                >
                  <Send className="h-3.5 w-3.5" aria-hidden />
                  {`Send ${plural(openComments.length)} to session`}
                </button>
              )}
              <div className="flex gap-2">
                <button disabled={copyableComments.length === 0} onClick={handleCopyFeedback} className={`${secondaryBtn} flex-1`}>
                  {copiedFeedback ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-success" aria-hidden /> Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" aria-hidden /> Copy prompt
                    </>
                  )}
                </button>
                {writable && openComments.length > 0 && (
                  <button
                    disabled={dispatching}
                    onClick={handleDispatchComments}
                    title="Start a separate agent run to apply these comments"
                    className={`${secondaryBtn} shrink-0`}
                  >
                    New agent
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="flex gap-2">
                <EngineSelect
                  aria-label="Agent engine"
                  value={dispatchEngine}
                  onChange={(v) => {
                    touchedEngineRef.current = true;
                    setDispatchEngine(v);
                  }}
                  className={`${inputCls} flex-1`}
                />
                <button
                  disabled={copyableComments.length === 0}
                  onClick={handleCopyFeedback}
                  className={`${secondaryBtn} shrink-0`}
                  title="Copy formatted review feedback to clipboard"
                >
                  {copiedFeedback ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-success" aria-hidden /> Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" aria-hidden /> Copy prompt
                    </>
                  )}
                </button>
              </div>
              {openComments.length > 0 && (
                <>
                  <button
                    disabled={dispatching || !writable}
                    onClick={handleDispatchComments}
                    className={`${primaryBtn} w-full`}
                  >
                    {dispatching ? "Sending…" : `Send ${plural(openComments.length)} to agent`}
                  </button>
                  {!writable && (
                    <p className="text-caption text-fg-muted">
                      This version is read-only, so an agent cannot edit it. Copy the prompt instead.
                    </p>
                  )}
                </>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );

  /* ------------------------------ detail pane ------------------------------ */

  const viewOptions = [
    { value: "review", label: "Review" },
    ...(writable ? [{ value: "edit", label: `Edit${isDirty ? " *" : ""}` }] : []),
    ...(snapshotBefore !== null ? [{ value: "diff", label: "Diff" }] : []),
  ];

  const menuItems: MenuItem[] = [
    ...(source === "meetings"
      ? [
          { label: "Add to tsk desk", icon: <ListTodo className="h-4 w-4" aria-hidden />, onSelect: handleCreateTskFromNote },
          ...(onOpenTasks
            ? [{ label: "Create GitHub issue", icon: <ListTodo className="h-4 w-4" aria-hidden />, onSelect: handleCreateTaskPrefilled }]
            : []),
        ]
      : []),
    ...(writable
      ? [
          {
            label: "Organize…",
            icon: <FolderInput className="h-4 w-4" aria-hidden />,
            onSelect: () => {
              if (!selectedNote) return;
              setMoveName(selectedNote.name);
              setMoveFolder("");
              setMoveError("");
              setShowMoveModal(true);
            },
          },
        ]
      : []),
  ];

  const railShown = comments.length > 0 || railWanted;

  let detail;
  if (resolvingTarget) {
    detail = (
      <div className="flex h-full items-center justify-center gap-2 p-6 text-caption text-fg-muted">
        <Loader2 className="h-4 w-4 animate-spin text-accent" aria-hidden />
        Resolving markdown file across worktrees and branches…
      </div>
    );
  } else if (!path || !selectedNote) {
    detail = (
      <div className="flex h-full items-center justify-center p-6 text-caption text-fg-muted">
        Select a note or meeting from the list.
      </div>
    );
  } else if (notFound) {
    detail = <DetailNotFound what="Note" id={path} onBack={() => closeView("path")} />;
  } else if (fileQuery.isError && !resolvedHere) {
    detail = (
      <ErrorState
        message={fileQuery.error instanceof Error ? fileQuery.error.message : "Could not read the note"}
        onRetry={() => fileQuery.refetch()}
      />
    );
  } else if (fileQuery.isLoading && !resolvedHere) {
    detail = <ListSkeleton rows={6} label="Loading note…" />;
  } else {
    detail = (
      <div className="flex h-full min-h-0 w-full min-w-0">
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {(sourceRun || resolvedMeta) && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-accent/20 bg-accent/10 px-4 py-2 text-caption sm:px-5">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                {sourceRun && onReturnToRun && (
                  <button
                    onClick={() => onReturnToRun(sourceRun.id)}
                    className="control inline-flex shrink-0 items-center gap-1 rounded-md border border-accent/40 bg-accent/20 px-2.5 text-caption font-medium text-fg hover:bg-accent/30"
                  >
                    <ArrowLeft className="h-3 w-3" aria-hidden /> Back to session
                  </button>
                )}
                {sourceRun && (
                  <span className="truncate text-caption text-fg" title={sourceRun.title}>
                    {sourceRun.title}
                  </span>
                )}
              </div>
              {resolvedMeta && (
                <div className="flex flex-wrap items-center gap-2">
                  {resolvedMeta.variants.length > 1 ? (
                    <div className="inline-flex items-center gap-1.5">
                      <GitBranch className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />
                      <Select
                        aria-label="Branch variant"
                        value={resolvedMeta.path}
                        onChange={(e) => handleSwitchVariant(e.target.value)}
                        className="rounded-md border border-accent/30 bg-raised px-2 text-caption text-fg"
                      >
                        {resolvedMeta.variants.map((v) => (
                          <option key={v.path} value={v.path}>
                            {v.label}
                          </option>
                        ))}
                      </Select>
                    </div>
                  ) : resolvedMeta.branch ? (
                    <span className="inline-flex items-center gap-1 rounded-md border border-accent/30 bg-raised/80 px-2 py-0.5 font-mono text-caption text-fg">
                      <GitBranch className="h-3 w-3" aria-hidden />
                      {resolvedMeta.branch}
                      {resolvedMeta.source_kind === "worktree"
                        ? " · worktree"
                        : resolvedMeta.source_kind === "git_ref"
                          ? " · read-only"
                          : ""}
                    </span>
                  ) : null}
                </div>
              )}
            </div>
          )}

          <div className="space-y-2 border-b border-line px-4 py-3 sm:px-5">
            <div className="min-w-0">
              <h2 className="truncate text-body font-semibold text-fg">{noteTitle}</h2>
              <div className="flex min-w-0 items-center gap-1">
                <span
                  className="min-w-0 flex-1 truncate font-mono text-caption text-fg-muted"
                  style={START_TRUNCATE}
                  title={selectedNote.path}
                >
                  <bdi>{selectedNote.path}</bdi>
                </span>
                <IconButton label="Copy path" onClick={copyPath}>
                  <Copy className="h-3.5 w-3.5" aria-hidden />
                </IconButton>
              </div>
              {source === "meetings" && insights && (insights.project || insights.has_action_items) && (
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  {insights.project && (
                    <span
                      className="rounded border border-accent/30 bg-accent/10 px-1.5 py-0.5 text-caption text-accent"
                      title={`jev ${insights.project.confidence.toFixed(2)}`}
                    >
                      {insights.project.name}
                    </span>
                  )}
                  {insights.has_action_items && (
                    <span
                      className="rounded border border-success/30 bg-success/10 px-1.5 py-0.5 text-caption text-success"
                      title={`jev ${(insights.action_items_confidence ?? 0).toFixed(2)}`}
                    >
                      Has action items
                    </span>
                  )}
                </div>
              )}
              {selectedNote.modified_at && (
                <div className="mt-0.5 text-caption text-fg-muted">
                  Modified <Time value={selectedNote.modified_at} />
                </div>
              )}
            </div>

            <div className="flex items-center gap-2">
              <SegmentedControl
                label="View mode"
                options={viewOptions}
                value={viewMode}
                onChange={(v) => {
                  if (v === "diff") refetchFileContent();
                  setViewMode(v as ViewMode);
                }}
              />
              <div className="ml-auto flex items-center gap-1.5">
                {source === "meetings" && (
                  <>
                    <span className="hidden sm:inline-flex">
                      <PermissionModeChip mode={defaultPermissionMode} />
                    </span>
                    <button onClick={extractActions} aria-label="Extract actions" className={primaryBtn}>
                      <Sparkles className="h-3.5 w-3.5" aria-hidden />
                      <span className="hidden sm:inline">Extract actions</span>
                    </button>
                  </>
                )}
                {(!isXl || comments.length === 0) && (
                  <button
                    type="button"
                    aria-label={`Comments (${comments.length})`}
                    aria-expanded={isXl ? railShown : railDrawer}
                    onClick={() => (isXl ? setRailWanted((v) => !v) : setRailDrawer(true))}
                    className={secondaryBtn}
                  >
                    <MessageSquare className="h-3.5 w-3.5" aria-hidden />
                    {comments.length}
                  </button>
                )}
                {menuItems.length > 0 && (
                  <Menu label="More actions" trigger={<MoreHorizontal className="h-4 w-4" aria-hidden />} items={menuItems} />
                )}
              </div>
            </div>
          </div>

          {actionError && (
            <div role="alert" className="flex items-center justify-between gap-2 border-b border-danger/30 bg-danger/10 px-4 py-2 text-caption text-danger">
              <span className="flex min-w-0 items-center gap-2">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span className="truncate">{actionError}</span>
              </span>
              <IconButton label="Dismiss error" onClick={() => setActionError("")}>
                <X className="h-3.5 w-3.5" aria-hidden />
              </IconButton>
            </div>
          )}

          {moveMessage && (
            <div className="break-words border-b border-success/30 bg-success/10 px-4 py-1.5 text-caption text-success sm:px-5">
              {moveMessage}
            </div>
          )}

          {/* Selection Comment Popover Banner */}
          {(selectionQuote || showGeneralComment) && viewMode === "review" && (
            <div className="space-y-2 border-b border-warning/30 bg-warning/10 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
                <span className="break-words font-semibold text-warning">
                  {selectionQuote
                    ? `Comment on: "${selectionQuote.slice(0, 90)}${selectionQuote.length > 90 ? "…" : ""}"`
                    : "New review comment"}
                </span>
                <button
                  onClick={() => {
                    setSelectionQuote("");
                    setShowGeneralComment(false);
                  }}
                  className="hit-target px-2 text-fg-muted hover:text-fg"
                >
                  Dismiss
                </button>
              </div>
              {showGeneralComment && (
                <input
                  aria-label="Anchor quote"
                  value={selectionQuote}
                  onChange={(e) => setSelectionQuote(e.target.value)}
                  placeholder="Optional anchor quote from document..."
                  className={`${inputCls} font-mono`}
                />
              )}
              <div className="flex flex-wrap gap-2 sm:flex-nowrap">
                <input
                  autoFocus
                  aria-label="Review comment"
                  value={commentDraft}
                  onChange={(e) => setCommentDraft(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleAddComment()}
                  placeholder="Write your revision feedback..."
                  className={`${inputCls} min-w-0 flex-1 basis-full sm:basis-auto`}
                />
                <button disabled={!commentDraft.trim()} onClick={handleAddComment} className={`${primaryBtn} shrink-0`}>
                  Add comment
                </button>
              </div>
            </div>
          )}

          {/* Body Area */}
          <div className={`min-h-0 flex-1 overflow-y-auto p-3 sm:p-4 md:p-6 ${viewMode === "edit" ? "flex flex-col" : ""}`}>
            {viewMode === "review" && (
              <div ref={viewerRef} className="max-w-3xl select-text space-y-4 text-body leading-relaxed text-fg">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-raised/50 px-3 py-2 text-caption text-fg-muted">
                  {!tipDismissed && (
                    <span className="min-w-0 flex-1">
                      Tip: Highlight any text below (or tap Add comment) to attach review feedback.
                    </span>
                  )}
                  <span className="ml-auto flex items-center gap-1">
                    <button
                      onClick={() => {
                        setSelectionQuote("");
                        setShowGeneralComment(true);
                      }}
                      className="hit-target inline-flex shrink-0 items-center gap-1 px-1 text-accent hover:underline"
                    >
                      <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden /> Add comment
                    </button>
                    {!tipDismissed && (
                      <IconButton
                        label="Dismiss tip"
                        onClick={() => {
                          setTipDismissed(true);
                          try {
                            localStorage.setItem(TIP_KEY, "1");
                          } catch {
                            /* storage unavailable */
                          }
                        }}
                      >
                        <X className="h-3.5 w-3.5" aria-hidden />
                      </IconButton>
                    )}
                  </span>
                </div>

                <PropertiesBlock entries={parsedDoc.frontmatter} />

                <MarkdownContent content={parsedDoc.body} onLinkClick={handleDocLinkClick} />
              </div>
            )}

            {viewMode === "edit" && (
              <div className="flex min-h-0 flex-1 flex-col gap-3">
                <div className="flex justify-end">
                  <button disabled={!isDirty || savingFile} onClick={handleSaveFile} className={primaryBtn}>
                    <Save className="h-3.5 w-3.5" aria-hidden />
                    {savingFile ? "Saving..." : "Save file"}
                  </button>
                </div>
                <VoiceTextarea
                  value={rawContent}
                  onValueChange={setRawContent}
                  wrapperClassName="flex min-h-0 flex-1 flex-col"
                  className="min-h-[240px] w-full flex-1 resize-none rounded-xl border border-line bg-surface p-4 font-mono text-caption text-fg md:min-h-[320px]"
                />
              </div>
            )}

            {viewMode === "diff" && (
              <div className="overflow-hidden rounded-xl border border-line bg-surface font-mono text-caption">
                {simpleDiffLines.map((row, idx) => (
                  <div
                    key={idx}
                    className={`whitespace-pre-wrap break-words px-3 py-0.5 ${
                      row.kind === "add"
                        ? "bg-success/15 text-success"
                        : row.kind === "del"
                          ? "bg-danger/15 text-danger"
                          : "text-fg-muted"
                    }`}
                  >
                    {row.kind === "add" ? "+ " : row.kind === "del" ? "- " : "  "}
                    {row.text}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Comments rail: hidden at 0 comments, collapsible; a drawer below 1280px */}
        {isXl && railShown && (
          <CollapsiblePane id="notes-comments" label="comments" side="right" width={320}>
            {railBody}
          </CollapsiblePane>
        )}
        {!isXl && (
          <Dialog open={railDrawer} onClose={() => setRailDrawer(false)} label="Review comments" variant="drawer">
            {railBody}
          </Dialog>
        )}
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Notes & Meetings" hideTitle />
      <div className="min-h-0 flex-1">
        <ListDetail
          list={listPane}
          detail={detail}
          hasSelection={Boolean(path) || resolvingTarget}
          onBack={() => closeView("path")}
          listLabel="notes"
          collapsible={{ key: "notes" }}
        />
      </div>

      {/* Organize / Move */}
      <Dialog
        open={showMoveModal && Boolean(selectedNote)}
        onClose={() => setShowMoveModal(false)}
        label="Organize / rename note"
        variant="sheet"
        footer={
          <>
            <button onClick={() => setShowMoveModal(false)} className={secondaryBtn}>
              Cancel
            </button>
            <button disabled={movingNote} onClick={handleMoveNote} className={primaryBtn}>
              {movingNote ? "Moving..." : "Move / rename"}
            </button>
          </>
        }
      >
        <div className="space-y-3 p-4">
          <p className="text-caption text-fg-muted">
            Uses the <code className="text-fg">obsidian</code> CLI for link-safe moves when Obsidian is running, or a filesystem rename otherwise.
          </p>
          <div>
            <label htmlFor="notes-move-folder" className="block text-caption text-fg-muted">
              Target vault folder (relative, optional)
            </label>
            <input
              id="notes-move-folder"
              value={moveFolder}
              onChange={(e) => setMoveFolder(e.target.value)}
              placeholder="e.g. 11-Meetings/Meetings/1to1"
              className={`mt-1 ${inputCls} font-mono`}
            />
          </div>
          <div>
            <label htmlFor="notes-move-name" className="block text-caption text-fg-muted">
              File name (optional)
            </label>
            <input
              id="notes-move-name"
              value={moveName}
              onChange={(e) => setMoveName(e.target.value)}
              className={`mt-1 ${inputCls} font-mono`}
            />
          </div>
          {moveError && (
            <div role="alert" className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-caption text-danger">
              {moveError}
            </div>
          )}
        </div>
      </Dialog>
    </div>
  );
}
