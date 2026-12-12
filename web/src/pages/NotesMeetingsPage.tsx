import { useEffect, useMemo, useRef, useState } from "react";
import Select from "../components/Select";
import { VoiceTextarea } from "../components/DictationControls";
import { useQuery } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowLeft,
  Calendar,
  Check,
  ChevronLeft,
  Copy,
  Edit3,
  Eye,
  FileText,
  FolderInput,
  GitBranch,
  GitCompare,
  ListTodo,
  Loader2,
  MessageSquarePlus,
  RefreshCw,
  Save,
  Search,
  Send,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { setPageContext } from "../lib/pageContext";
import { api } from "../api";
import { MarkdownContent } from "../components/MarkdownContent";
import { openTaskDraft } from "../lib/taskDraft";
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
  /** Global project (⌘P switcher); local selectors write back to it. */
  selectedProjectId: string;
  onSelectProjectId: (id: string) => void;
  defaultEngine: Engine;
  defaultPermissionMode: PermissionMode;
  onRunCreated: (runId: string) => void;
  /** Switch to the Tasks page (the draft is passed through lib/taskDraft). */
  onOpenTasks?: () => void;
  /** External markdown file opened from a run session (branch/worktree aware). */
  openTarget?: OpenMarkdownTarget | null;
  /** Jump back to the originating run session. */
  onReturnToRun?: (runId: string) => void;
}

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
  onSelectProjectId,
  defaultEngine,
  defaultPermissionMode,
  onRunCreated,
  onOpenTasks,
  openTarget,
  onReturnToRun,
}: NotesMeetingsPageProps) {
  const [mobilePane, setMobilePane] = useState<"files" | "doc" | "comments">("files");
  const [source, setSource] = useState<"meetings" | "obsidian" | "project">("meetings");
  const projectId = selectedProjectId;
  const [query, setQuery] = useState("");
  const [selectedNote, setSelectedNote] = useState<NoteEntry | null>(null);
  const [resolvedMeta, setResolvedMeta] = useState<ResolvedNote | null>(null);
  const [sourceRun, setSourceRun] = useState<{ id: string; title: string } | null>(null);
  const [resolvingTarget, setResolvingTarget] = useState(false);
  const [copiedFeedback, setCopiedFeedback] = useState(false);
  const [sendingToSession, setSendingToSession] = useState(false);
  const resolvedMetaRef = useRef<ResolvedNote | null>(null);
  resolvedMetaRef.current = resolvedMeta;
  useEffect(() => {
    setPageContext("note", selectedNote?.path);
  }, [selectedNote]);
  const [viewMode, setViewMode] = useState<"review" | "edit" | "diff">("review");

  const [rawContent, setRawContent] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [savingFile, setSavingFile] = useState(false);
  const [snapshotBefore, setSnapshotBefore] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");

  // Selection inline comment composer
  const viewerRef = useRef<HTMLDivElement | null>(null);
  const [selectionQuote, setSelectionQuote] = useState("");
  const [commentDraft, setCommentDraft] = useState("");
  const [showGeneralComment, setShowGeneralComment] = useState(false);

  // Dispatch comments state
  const [dispatchEngine, setDispatchEngine] = useState<Engine>(defaultEngine);
  const [extraInstructions, setExtraInstructions] = useState("");
  const [dispatching, setDispatching] = useState(false);

  // Move / Rename state
  const [showMoveModal, setShowMoveModal] = useState(false);
  const [moveFolder, setMoveFolder] = useState("");
  const [moveName, setMoveName] = useState("");
  const [moveMessage, setMoveMessage] = useState("");
  const [moveError, setMoveError] = useState("");
  const [movingNote, setMovingNote] = useState(false);

  const touchedEngineRef = useRef(false);

  useEffect(() => {
    if (!touchedEngineRef.current) {
      setDispatchEngine(defaultEngine);
    }
  }, [defaultEngine]);

  const {
    data: files = [],
    isLoading: filesLoading,
    refetch: refetchFiles,
  } = useQuery({
    queryKey: ["notes-tree", source, projectId, query],
    queryFn: () =>
      api.listNotesTree({
        source,
        projectId: source === "project" ? projectId : undefined,
        q: query.trim() || undefined,
      }),
  });

  const applyResolvedNote = (res: ResolvedNote) => {
    const folder = res.display_path.includes("/")
      ? res.display_path.split("/").slice(0, -1).join("/")
      : "";
    setResolvedMeta(res);
    setSelectedNote({
      path: res.path,
      rel_path: res.display_path,
      name: res.name,
      folder,
      modified_at: "",
      size_bytes: res.content.length,
      preview: "",
    });
    setRawContent(res.content);
    setSavedContent(res.content);
    setViewMode("review");
    setMobilePane("doc");
  };

  useEffect(() => {
    if (!openTarget) return;
    let cancelled = false;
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
        applyResolvedNote(res);
      })
      .catch((e) => {
        if (cancelled) return;
        setActionError(
          e instanceof Error ? e.message : `Could not open ${openTarget.path}`
        );
      })
      .finally(() => {
        if (!cancelled) setResolvingTarget(false);
      });

    return () => {
      cancelled = true;
    };
  }, [openTarget?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    // Do not clobber a file opened externally from a session (e.g. from a worktree or git branch).
    if (resolvedMetaRef.current) return;
    if (files.length === 0) {
      setSelectedNote(null);
      return;
    }
    const existing = selectedNote
      ? files.find((f) => f.path === selectedNote.path)
      : null;
    if (existing) {
      if (existing !== selectedNote) {
        setSelectedNote(existing);
      }
    } else {
      setSelectedNote(files[0]);
      setSnapshotBefore(null);
    }
  }, [files]);

  const { data: fileData, refetch: refetchFileContent } = useQuery({
    queryKey: ["note-file", selectedNote?.path],
    queryFn: () => api.readNoteFile(selectedNote!.path),
    enabled: Boolean(selectedNote),
  });

  useEffect(() => {
    if (fileData) {
      setRawContent(fileData.content);
      setSavedContent(fileData.content);
    }
  }, [fileData]);

  const { data: comments = [], refetch: refetchComments } = useQuery({
    queryKey: ["doc-comments", selectedNote?.path],
    queryFn: () => api.listDocComments(selectedNote!.path),
    enabled: Boolean(selectedNote),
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

  const handleSendToSession = async () => {
    if (!selectedNote || !sourceRun || openComments.length === 0 || sendingToSession)
      return;
    setSendingToSession(true);
    setActionError("");
    try {
      const res = await api.dispatchDocComments({
        file_path: selectedNote.path,
        target_run_id: sourceRun.id,
        display_path: resolvedMeta?.display_path || selectedNote.rel_path,
        branch: resolvedMeta?.branch || undefined,
        extra_instructions: extraInstructions.trim() || undefined,
      });
      setSnapshotBefore(res.snapshot_before);
      setExtraInstructions("");
      await refetchComments();
      onReturnToRun?.(sourceRun.id);
    } catch (e) {
      setActionError(
        e instanceof Error ? e.message : "Failed to send comments to session"
      );
    } finally {
      setSendingToSession(false);
    }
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
      applyResolvedNote(res);
    } catch (e) {
      setActionError(
        e instanceof Error ? e.message : "Failed to switch branch variant"
      );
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
      .then((res) => applyResolvedNote(res))
      .catch((e) =>
        setActionError(
          e instanceof Error ? e.message : `Could not open ${href}`
        )
      )
      .finally(() => setResolvingTarget(false));
    return true;
  };

  const handleDispatchComments = async () => {
    if (!selectedNote || openComments.length === 0 || dispatching) return;
    setDispatching(true);
    setActionError("");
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
    } catch (e) {
      setActionError(
        e instanceof Error ? e.message : "Failed to dispatch comments"
      );
    } finally {
      setDispatching(false);
    }
  };

  const handleExtractActions = async () => {
    if (!selectedNote) return;
    setActionError("");
    try {
      const run = await api.createRun({
        repo_path: selectedNote.path.split("/").slice(0, -1).join("/") || "/",
        title: `Extract actions: ${selectedNote.meeting_title || selectedNote.name}`,
        prompt: `Read the meeting note at \`${selectedNote.path}\`. Extract every concrete action item, owner, and deadline. Suggest which ones should become \`tsk\` tasks or GitHub issues, and ask before creating them.`,
        engine: dispatchEngine,
        permission_mode: defaultPermissionMode,
      });
      onRunCreated(run.id);
    } catch (e) {
      setActionError(
        e instanceof Error ? e.message : "Failed to extract actions"
      );
    }
  };

  // jev reading of the open meeting note (cached by content on the server); nothing shows when jev is off.
  const { data: meetingInsights } = useQuery({
    queryKey: ["meeting-insights", selectedNote?.path, selectedNote?.modified_at],
    queryFn: () => api.meetingInsights(selectedNote!.path),
    enabled: Boolean(selectedNote && source === "meetings"),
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
      setActionError(
        e instanceof Error ? e.message : "Failed to create tsk task"
      );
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
      const nextName = res.new_path.split("/").pop() || selectedNote.name;
      setSelectedNote({
        ...selectedNote,
        path: res.new_path,
        name: nextName,
      });
      setShowMoveModal(false);
      setMoveMessage(`Moved via ${res.method}: ${res.new_path}`);
      await refetchFiles();
    } catch (e) {
      setMoveError(e instanceof Error ? e.message : "Failed to move/rename note");
    } finally {
      setMovingNote(false);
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

  return (
    <div className="flex h-full flex-col md:flex-row overflow-hidden">
      {/* Mobile Pane Switcher (< md) */}
      <div className="flex shrink-0 items-center gap-1 border-b border-zinc-800 bg-zinc-950/80 px-3 py-2 md:hidden">
        <button
          onClick={() => setMobilePane("files")}
          className={`flex-1 min-h-10 rounded-lg px-2 py-1.5 text-xs font-medium ${
            mobilePane === "files"
              ? "bg-indigo-600 text-white"
              : "bg-zinc-900 text-zinc-400"
          }`}
        >
          Files ({files.length})
        </button>
        <button
          onClick={() => setMobilePane("doc")}
          className={`flex-1 truncate min-h-10 rounded-lg px-2 py-1.5 text-xs font-medium ${
            mobilePane === "doc"
              ? "bg-indigo-600 text-white"
              : "bg-zinc-900 text-zinc-400"
          }`}
        >
          Document
        </button>
        <button
          onClick={() => setMobilePane("comments")}
          className={`flex-1 min-h-10 rounded-lg px-2 py-1.5 text-xs font-medium ${
            mobilePane === "comments"
              ? "bg-indigo-600 text-white"
              : "bg-zinc-900 text-zinc-400"
          }`}
        >
          Comments ({comments.length})
        </button>
      </div>

      {/* Left Note / Meeting List */}
      <div
        className={`${
          mobilePane === "files" ? "flex flex-1 md:flex-initial" : "hidden md:flex"
        } w-full md:w-76 shrink-0 flex-col border-b md:border-b-0 md:border-r border-zinc-800 bg-zinc-950/60 overflow-hidden`}
      >
        <div className="space-y-2 border-b border-zinc-800 p-3">
          <div className="flex gap-1 rounded-lg border border-zinc-800 bg-zinc-900 p-1 text-[11px]">
            {(
              [
                ["meetings", "Meetings"],
                ["obsidian", "Obsidian"],
                ["project", "Projects"],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                onClick={() => {
                  setSource(k);
                  setResolvedMeta(null);
                  setSourceRun(null);
                  setSelectedNote(null);
                  setActionError("");
                }}
                className={`flex-1 rounded-md py-2 md:py-1 font-medium ${
                  source === k
                    ? "bg-indigo-600 text-white"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          {source === "project" && (
            <Select
              value={projectId}
              onChange={(e) => {
                onSelectProjectId(e.target.value);
              }}
              className="w-full min-h-10 md:min-h-0 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          )}

          <div className="flex gap-1.5">
            <div className="relative min-w-0 flex-1">
              <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-zinc-500" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search notes..."
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 min-h-10 md:min-h-0 pl-8 pr-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-indigo-500"
              />
            </div>
            <button
              onClick={() => refetchFiles()}
              className="shrink-0 rounded-lg border border-zinc-800 bg-zinc-900 p-2.5 md:p-1.5 text-zinc-400 hover:text-zinc-200"
              title="Rescan folder"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {filesLoading ? (
            <div className="p-4 text-center text-xs text-zinc-500">
              Scanning markdown files...
            </div>
          ) : files.length === 0 ? (
            <div className="p-4 text-center text-xs text-zinc-500">
              No markdown files found. Check Obsidian / Meeting paths in Settings.
            </div>
          ) : (
            files.map((f) => {
              const active = selectedNote?.path === f.path;
              return (
                <button
                  key={f.path}
                  onClick={() => {
                    setResolvedMeta(null);
                    setSourceRun(null);
                    setSelectedNote(f);
                    setSnapshotBefore(null);
                    setSelectionQuote("");
                    setMoveMessage("");
                    setActionError("");
                    setMobilePane("doc");
                  }}
                  className={`w-full min-h-11 md:min-h-0 rounded-lg border px-3 py-2 text-left transition-colors ${
                    active
                      ? "border-indigo-500/40 bg-indigo-500/15"
                      : "border-transparent hover:bg-zinc-900"
                  }`}
                >
                  {f.meeting_date ? (
                    <div className="flex items-center gap-1.5 text-[10px] font-mono text-indigo-300">
                      <Calendar className="h-3 w-3 shrink-0" />
                      {f.meeting_date} {f.meeting_time}
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5 text-[10px] font-mono text-zinc-500">
                      <FileText className="h-3 w-3 shrink-0" />
                      <span className="truncate">{f.folder || "root"}</span>
                    </div>
                  )}
                  <div className="mt-0.5 line-clamp-2 text-xs font-medium text-zinc-100">
                    {f.meeting_title || f.name}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Center Markdown Reviewer / Editor */}
      <div
        className={`${
          mobilePane === "doc" ? "flex" : "hidden md:flex"
        } flex-1 min-w-0 flex-col overflow-hidden`}
      >
        {resolvingTarget ? (
          <div className="flex h-full items-center justify-center gap-2 p-6 text-xs text-zinc-400">
            <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
            Resolving markdown file across worktrees and branches...
          </div>
        ) : selectedNote ? (
          <>
            {(sourceRun || resolvedMeta) && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-500/20 bg-indigo-500/10 px-4 sm:px-5 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  {sourceRun && onReturnToRun && (
                    <button
                      onClick={() => onReturnToRun(sourceRun.id)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/20 px-2.5 py-1 text-[11px] font-medium text-indigo-200 hover:bg-indigo-500/30"
                    >
                      <ArrowLeft className="h-3 w-3" /> Back to session
                    </button>
                  )}
                  {sourceRun && (
                    <span className="truncate text-[11px] text-zinc-300" title={sourceRun.title}>
                      {sourceRun.title}
                    </span>
                  )}
                </div>
                {resolvedMeta && (
                  <div className="flex flex-wrap items-center gap-2">
                    {resolvedMeta.variants.length > 1 ? (
                      <div className="inline-flex items-center gap-1.5">
                        <GitBranch className="h-3.5 w-3.5 text-indigo-300 shrink-0" />
                        <Select
                          value={resolvedMeta.path}
                          onChange={(e) => handleSwitchVariant(e.target.value)}
                          className="rounded-md border border-indigo-500/30 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-100"
                        >
                          {resolvedMeta.variants.map((v) => (
                            <option key={v.path} value={v.path}>
                              {v.label}
                            </option>
                          ))}
                        </Select>
                      </div>
                    ) : resolvedMeta.branch ? (
                      <span className="inline-flex items-center gap-1 rounded-md border border-indigo-500/30 bg-zinc-900/80 px-2 py-0.5 font-mono text-[11px] text-indigo-200">
                        <GitBranch className="h-3 w-3" />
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
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-4 sm:px-5 py-3">
              <button
                onClick={() => setMobilePane("files")}
                className="md:hidden inline-flex min-h-10 items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 text-xs text-zinc-300"
              >
                <ChevronLeft className="h-4 w-4" /> Back
              </button>
              <div className="min-w-0 flex-1 basis-32">
                <h2 className="truncate text-sm font-semibold text-zinc-100">
                  {selectedNote.meeting_title || selectedNote.name}
                </h2>
                <div className="truncate font-mono text-[10px] text-zinc-500">
                  {selectedNote.path}
                </div>
                {source === "meetings" && insights && (insights.project || insights.has_action_items) && (
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    {insights.project && (
                      <span
                        className="rounded border border-indigo-500/30 bg-indigo-500/10 px-1.5 py-0.5 text-[10px] text-indigo-300"
                        title={`jev ${insights.project.confidence.toFixed(2)}`}
                      >
                        {insights.project.name}
                      </span>
                    )}
                    {insights.has_action_items && (
                      <span
                        className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-300"
                        title={`jev ${(insights.action_items_confidence ?? 0).toFixed(2)}`}
                      >
                        Has action items
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="flex w-full md:w-auto items-center gap-1.5 overflow-x-auto scrollbar-none md:flex-wrap md:overflow-visible [&>*]:shrink-0">
                <div className="flex rounded-lg border border-zinc-800 bg-zinc-900 p-0.5 text-xs">
                  <button
                    onClick={() => setViewMode("review")}
                    className={`inline-flex min-h-9 md:min-h-0 items-center gap-1 rounded-md px-2.5 py-1 ${
                      viewMode === "review"
                        ? "bg-zinc-800 text-zinc-100"
                        : "text-zinc-400"
                    }`}
                  >
                    <Eye className="h-3 w-3" /> Review
                  </button>
                  {(!resolvedMeta || resolvedMeta.writable) && (
                    <button
                      onClick={() => setViewMode("edit")}
                      className={`inline-flex min-h-9 md:min-h-0 items-center gap-1 rounded-md px-2.5 py-1 ${
                        viewMode === "edit"
                          ? "bg-zinc-800 text-zinc-100"
                          : "text-zinc-400"
                      }`}
                    >
                      <Edit3 className="h-3 w-3" /> Edit {isDirty ? "*" : ""}
                    </button>
                  )}
                  {snapshotBefore !== null && (
                    <button
                      onClick={() => {
                        refetchFileContent();
                        setViewMode("diff");
                      }}
                      className={`inline-flex min-h-9 md:min-h-0 items-center gap-1 rounded-md px-2.5 py-1 ${
                        viewMode === "diff"
                          ? "bg-zinc-800 text-zinc-100"
                          : "text-zinc-400"
                      }`}
                    >
                      <GitCompare className="h-3 w-3" /> Diff
                    </button>
                  )}
                </div>

                {source === "meetings" && (
                  <>
                    <button
                      onClick={handleExtractActions}
                      className="inline-flex min-h-10 md:min-h-0 items-center gap-1 whitespace-nowrap rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-zinc-700"
                    >
                      <Sparkles className="h-3 w-3 text-indigo-400" /> Extract Actions
                    </button>
                    <button
                      onClick={handleCreateTskFromNote}
                      className="inline-flex min-h-10 md:min-h-0 items-center gap-1 whitespace-nowrap rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-zinc-700"
                    >
                      <ListTodo className="h-3 w-3 text-emerald-400" /> + tsk
                    </button>
                    {onOpenTasks && (
                      <button
                        onClick={handleCreateTaskPrefilled}
                        className="inline-flex min-h-10 md:min-h-0 items-center gap-1 whitespace-nowrap rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-zinc-700"
                        title="Open the task form prefilled with this meeting"
                      >
                        <ListTodo className="h-3 w-3 text-indigo-400" /> Create task
                      </button>
                    )}
                  </>
                )}

                {(!resolvedMeta || resolvedMeta.writable) && (
                  <button
                    onClick={() => {
                      setMoveName(selectedNote.name);
                      setMoveFolder("");
                      setMoveError("");
                      setShowMoveModal(true);
                    }}
                    className="inline-flex min-h-10 md:min-h-0 items-center gap-1 whitespace-nowrap rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-zinc-700"
                    title="Move or rename (uses Obsidian CLI when open)"
                  >
                    <FolderInput className="h-3 w-3" /> Organize
                  </button>
                )}
              </div>
            </div>

            {actionError && (
              <div className="flex items-center justify-between gap-2 border-b border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs text-rose-300">
                <span className="flex items-center gap-2 min-w-0">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{actionError}</span>
                </span>
                <button onClick={() => setActionError("")} className="shrink-0">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {moveMessage && (
              <div className="border-b border-emerald-500/30 bg-emerald-500/10 px-4 sm:px-5 py-1.5 text-xs text-emerald-300 break-words">
                {moveMessage}
              </div>
            )}

            {/* Selection Comment Popover Banner */}
            {(selectionQuote || showGeneralComment) && viewMode === "review" && (
              <div className="border-b border-amber-500/30 bg-amber-500/10 p-3.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-amber-300 break-words">
                    {selectionQuote
                      ? `Comment on: "${selectionQuote.slice(0, 90)}${selectionQuote.length > 90 ? "…" : ""}"`
                      : "New Review Comment"}
                  </span>
                  <button
                    onClick={() => {
                      setSelectionQuote("");
                      setShowGeneralComment(false);
                    }}
                    className="text-zinc-400 hover:text-zinc-200"
                  >
                    Dismiss
                  </button>
                </div>
                {showGeneralComment && (
                  <input
                    value={selectionQuote}
                    onChange={(e) => setSelectionQuote(e.target.value)}
                    placeholder="Optional anchor quote from document..."
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 font-mono text-[11px] text-zinc-200 placeholder-zinc-600 outline-none focus:border-amber-500"
                  />
                )}
                <div className="flex flex-wrap sm:flex-nowrap gap-2">
                  <input
                    autoFocus
                    value={commentDraft}
                    onChange={(e) => setCommentDraft(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handleAddComment()}
                    placeholder="Write your revision feedback..."
                    className="min-w-0 flex-1 basis-full sm:basis-auto rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-100 outline-none focus:border-amber-500"
                  />
                  <button
                    disabled={!commentDraft.trim()}
                    onClick={handleAddComment}
                    className="shrink-0 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
                  >
                    Add Comment
                  </button>
                </div>
              </div>
            )}

            {/* Body Area */}
            <div className={`flex-1 min-h-0 overflow-y-auto p-3 sm:p-4 md:p-6 ${viewMode === "edit" ? "flex flex-col" : ""}`}>
              {viewMode === "review" && (
                <div
                  ref={viewerRef}
                  className="max-w-3xl text-sm leading-relaxed text-zinc-200 select-text space-y-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-900/50 px-3 py-2 text-[11px] text-zinc-400">
                    <span>
                      Tip: Highlight any text below (or tap Add Comment) to attach review feedback.
                    </span>
                    <button
                      onClick={() => {
                        setSelectionQuote("");
                        setShowGeneralComment(true);
                      }}
                      className="inline-flex shrink-0 min-h-10 md:min-h-0 items-center gap-1 text-indigo-300 hover:text-indigo-200"
                    >
                      <MessageSquarePlus className="h-3.5 w-3.5" /> Add Comment
                    </button>
                  </div>

                  {parsedDoc.frontmatter.length > 0 && (
                    <div className="flex flex-wrap gap-2 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3">
                      {parsedDoc.frontmatter.map(([k, v]) => (
                        <div
                          key={k}
                          className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 text-[11px]"
                        >
                          <span className="shrink-0 font-semibold text-zinc-400">{k}:</span>
                          <span className="font-mono text-zinc-200 break-all">{v}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  <MarkdownContent
                    content={parsedDoc.body}
                    onLinkClick={handleDocLinkClick}
                  />
                </div>
              )}

              {viewMode === "edit" && (
                <div className="flex min-h-0 flex-1 flex-col gap-3">
                  <div className="flex justify-end">
                    <button
                      disabled={!isDirty || savingFile}
                      onClick={handleSaveFile}
                      className="inline-flex min-h-10 md:min-h-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                    >
                      <Save className="h-3.5 w-3.5" />
                      {savingFile ? "Saving..." : "Save File"}
                    </button>
                  </div>
                  <VoiceTextarea
                    value={rawContent}
                    onValueChange={setRawContent}
                    wrapperClassName="flex min-h-0 flex-1 flex-col"
                    className="min-h-[240px] md:min-h-[320px] flex-1 w-full resize-none rounded-xl border border-zinc-800 bg-zinc-950 p-4 font-mono text-xs text-zinc-100 outline-none focus:border-indigo-500"
                  />
                </div>
              )}

              {viewMode === "diff" && (
                <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 font-mono text-xs">
                  {simpleDiffLines.map((row, idx) => (
                    <div
                      key={idx}
                      className={`px-3 py-0.5 whitespace-pre-wrap break-words ${
                        row.kind === "add"
                          ? "bg-emerald-500/15 text-emerald-200"
                          : row.kind === "del"
                            ? "bg-rose-500/15 text-rose-200"
                            : "text-zinc-400"
                      }`}
                    >
                      {row.kind === "add" ? "+ " : row.kind === "del" ? "- " : "  "}
                      {row.text}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="flex h-full items-center justify-center p-6 text-xs text-zinc-500">
            Select a note or meeting from the list.
          </div>
        )}
      </div>

      {/* Right Inline Comments & Agent Dispatch Rail */}
      {selectedNote && (
        <div
          className={`${
            mobilePane === "comments" ? "flex flex-1 md:flex-initial" : "hidden md:flex"
          } w-full md:w-80 shrink-0 flex-col border-t md:border-t-0 md:border-l border-zinc-800 bg-zinc-950/60 overflow-hidden`}
        >
          <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
            <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Review Comments ({comments.length})
            </span>
            <button
              onClick={() => {
                setSelectionQuote("");
                setShowGeneralComment(true);
                setViewMode("review");
                setMobilePane("doc");
              }}
              className="min-h-10 px-2 text-[11px] text-indigo-300 hover:text-indigo-200 md:hidden"
            >
              + New
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
            {comments.map((c) => (
              <div
                key={c.id}
                className={`rounded-xl border p-3 text-xs space-y-1.5 ${
                  c.status === "resolved"
                    ? "border-zinc-800/60 bg-zinc-900/30 opacity-60"
                    : c.status === "sent"
                      ? "border-indigo-500/30 bg-indigo-500/10"
                      : "border-amber-500/30 bg-amber-500/10"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] uppercase text-zinc-300">
                    {c.status}
                  </span>
                  <div className="flex items-center gap-1">
                    {c.status !== "resolved" && (
                      <button
                        onClick={async () => {
                          setActionError("");
                          try {
                            await api.updateDocComment(c.id, { status: "resolved" });
                            await refetchComments();
                          } catch (e) {
                            setActionError(
                              e instanceof Error ? e.message : "Failed to resolve comment"
                            );
                          }
                        }}
                        className="rounded p-2.5 md:p-1 text-zinc-400 hover:text-emerald-400"
                        title="Resolve"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      onClick={async () => {
                        setActionError("");
                        try {
                          await api.deleteDocComment(c.id);
                          await refetchComments();
                        } catch (e) {
                          setActionError(
                            e instanceof Error ? e.message : "Failed to delete comment"
                          );
                        }
                      }}
                      className="rounded p-2.5 md:p-1 text-zinc-400 hover:text-rose-400"
                      title="Delete"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                {c.anchor_quote && (
                  <div className="border-l-2 border-zinc-700 pl-2 font-mono text-[10px] text-zinc-400 line-clamp-2 break-words">
                    "{c.anchor_quote}"
                  </div>
                )}
                <div className="whitespace-pre-wrap text-zinc-100 break-words">{c.body}</div>
              </div>
            ))}
            {comments.length === 0 && (
              <div className="py-8 text-center text-xs text-zinc-500">
                No comments on this note yet.
              </div>
            )}
          </div>

          <div className="border-t border-zinc-800 p-3 space-y-2">
            <input
              value={extraInstructions}
              onChange={(e) => setExtraInstructions(e.target.value)}
              placeholder="Optional extra instructions..."
              className="w-full min-h-10 md:min-h-0 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-500"
            />
            {sourceRun ? (
              <>
                <button
                  disabled={openComments.length === 0 || sendingToSession}
                  onClick={handleSendToSession}
                  className="inline-flex w-full min-h-11 md:min-h-0 items-center justify-center gap-1.5 rounded-lg bg-indigo-600 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  {sendingToSession
                    ? "Sending to session..."
                    : `Send ${openComments.length} Open Comment${openComments.length === 1 ? "" : "s"} to Session`}
                </button>
                <div className="flex gap-2">
                  <button
                    disabled={copyableComments.length === 0}
                    onClick={handleCopyFeedback}
                    className="inline-flex flex-1 min-h-10 md:min-h-0 items-center justify-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
                  >
                    {copiedFeedback ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-400" /> Copied!
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" /> Copy Feedback
                      </>
                    )}
                  </button>
                  {(!resolvedMeta || resolvedMeta.writable) && (
                    <button
                      disabled={openComments.length === 0 || dispatching}
                      onClick={handleDispatchComments}
                      title="Start a separate agent run to apply these comments"
                      className="inline-flex shrink-0 min-h-10 md:min-h-0 items-center justify-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-50"
                    >
                      New Agent
                    </button>
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="flex gap-2">
                  <Select
                    value={dispatchEngine}
                    onChange={(e) => {
                      touchedEngineRef.current = true;
                      setDispatchEngine(e.target.value as Engine);
                    }}
                    className="flex-1 min-h-10 md:min-h-0 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200"
                  >
                    <option value="claude">Claude Code</option>
                    <option value="agy">Antigravity</option>
                  </Select>
                  <button
                    disabled={copyableComments.length === 0}
                    onClick={handleCopyFeedback}
                    className="inline-flex shrink-0 min-h-10 md:min-h-0 items-center justify-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
                    title="Copy formatted review feedback to clipboard"
                  >
                    {copiedFeedback ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-400" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" /> Copy
                      </>
                    )}
                  </button>
                </div>
                <button
                  disabled={
                    openComments.length === 0 ||
                    dispatching ||
                    Boolean(resolvedMeta && !resolvedMeta.writable)
                  }
                  onClick={handleDispatchComments}
                  className="w-full min-h-11 md:min-h-0 rounded-lg bg-indigo-600 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  {dispatching
                    ? "Dispatching..."
                    : `Send ${openComments.length} Open Comment${openComments.length === 1 ? "" : "s"} to Agent`}
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Organize / Move Modal */}
      {showMoveModal && selectedNote && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4 animate-fade"
          onClick={() => setShowMoveModal(false)}
        >
          <div
            className="max-h-[92dvh] sm:max-h-[90dvh] w-full sm:max-w-md overflow-y-auto rounded-t-2xl sm:rounded-xl border border-zinc-800 bg-zinc-900 p-4 sm:p-5 pb-sheet sm:pb-5 space-y-3 animate-sheet"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-sm font-semibold text-zinc-100">
              Organize / Rename Note
            </h3>
            <p className="text-xs text-zinc-400">
              Uses <code className="text-zinc-300">obsidian</code> CLI for link-safe moves when Obsidian is running, or filesystem rename otherwise.
            </p>
            <div>
              <label className="block text-xs text-zinc-400">
                Target Vault Folder (relative, optional)
              </label>
              <input
                value={moveFolder}
                onChange={(e) => setMoveFolder(e.target.value)}
                placeholder="e.g. 11-Meetings/Meetings/1to1"
                className="mt-1 w-full min-h-10 md:min-h-0 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 font-mono text-xs text-zinc-100"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400">
                File Name (optional)
              </label>
              <input
                value={moveName}
                onChange={(e) => setMoveName(e.target.value)}
                className="mt-1 w-full min-h-10 md:min-h-0 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 font-mono text-xs text-zinc-100"
              />
            </div>
            {moveError && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {moveError}
              </div>
            )}
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2 [&>button]:min-h-10 sm:[&>button]:min-h-0">
              <button
                onClick={() => setShowMoveModal(false)}
                className="rounded-lg border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300"
              >
                Cancel
              </button>
              <button
                disabled={movingNote}
                onClick={handleMoveNote}
                className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                {movingNote ? "Moving..." : "Move / Rename"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
