import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Bot,
  Check,
  CheckSquare,
  Copy,
  FileOutput,
  FolderGit2,
  GitMerge,
  Pin,
  Plus,
  RotateCcw,
  Search,
  StickyNote,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../api";
import type {
  ProjectRecord,
  QuickNote,
  QuickNoteColor,
  QuickNoteView,
} from "../types";
import {
  countCheckboxes,
  formatRelativeTime,
  NOTE_COLOR_STYLES,
  sendToFrontdoorAI,
} from "../lib/quickNoteDraft";
import { openTaskDraft } from "../lib/taskDraft";
import { QuickNoteEditor, type EditorMode } from "../components/quick-notes/QuickNoteEditor";

const MODE_STORAGE_KEY = "wb.quick_notes.editor_mode";
const COLORS: QuickNoteColor[] = ["none", "indigo", "amber", "emerald", "rose"];

function loadEditorMode(): EditorMode {
  try {
    const v = localStorage.getItem(MODE_STORAGE_KEY);
    if (v === "edit" || v === "split" || v === "preview") return v;
  } catch {
    // ignore
  }
  return "split";
}

function isEditableTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el) return false;
  return (
    el.tagName === "INPUT" ||
    el.tagName === "TEXTAREA" ||
    el.tagName === "SELECT" ||
    el.isContentEditable
  );
}

interface QuickNotesPageProps {
  projects: ProjectRecord[];
  selectedNoteId?: string | null;
  onSelectNoteId?: (id: string | null) => void;
  onDeepLink: (href: string) => boolean;
  onOpenTasks: () => void;
  isActive: boolean;
}

export function QuickNotesPage({
  projects,
  selectedNoteId,
  onSelectNoteId,
  onDeepLink,
  onOpenTasks,
  isActive,
}: QuickNotesPageProps) {
  const qc = useQueryClient();
  const [view, setView] = useState<QuickNoteView>("all");
  const [search, setSearch] = useState("");
  const [tagFilter, setTagFilter] = useState<string>("");
  const [projectFilter, setProjectFilter] = useState<string>("");
  const [activeId, setActiveId] = useState<string | null>(selectedNoteId ?? null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);

  // Editor state for active note
  const [editTitle, setEditTitle] = useState("");
  const [editBody, setEditBody] = useState("");
  const [editManualTags, setEditManualTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [editorMode, setEditorMode] = useState<EditorMode>(loadEditorMode);
  const [exporting, setExporting] = useState(false);

  // Multi-select bulk triage
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [lastClickedIdx, setLastClickedIdx] = useState<number | null>(null);
  const [bulkTagInput, setBulkTagInput] = useState("");
  const [showBulkTag, setShowBulkTag] = useState(false);

  // Toast with optional Undo action
  const [toast, setToast] = useState<{
    message: string;
    undoLabel?: string;
    onUndo?: () => Promise<void>;
  } | null>(null);
  const toastTimer = useRef<number | null>(null);

  const searchRef = useRef<HTMLInputElement | null>(null);
  const saveTimer = useRef<number | null>(null);
  const hydratedNoteId = useRef<string | null>(null);
  const dirtyRef = useRef(false);

  const showToast = (
    message: string,
    undo?: { label: string; action: () => Promise<void> }
  ) => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ message, undoLabel: undo?.label, onUndo: undo?.action });
    toastTimer.current = window.setTimeout(() => setToast(null), undo ? 6000 : 3200);
  };

  // Parent → page: deep links and browser back/forward.
  useEffect(() => {
    if (selectedNoteId === undefined || selectedNoteId === activeId) return;
    setActiveId(selectedNoteId);
    setMobileDetailOpen(Boolean(selectedNoteId));
  }, [selectedNoteId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Page → parent: report every selection change so it lands in the URL/history.
  useEffect(() => {
    if (activeId !== (selectedNoteId ?? null)) onSelectNoteId?.(activeId);
  }, [activeId]); // eslint-disable-line react-hooks/exhaustive-deps

  const { data: meta } = useQuery({
    queryKey: ["quick-notes-meta"],
    queryFn: api.getQuickNotesMeta,
  });

  const { data: notes = [], isLoading } = useQuery({
    queryKey: ["quick-notes", view, search, tagFilter, projectFilter],
    queryFn: () =>
      api.listQuickNotes({
        view,
        q: search.trim() || undefined,
        tag: tagFilter || undefined,
        project_id: projectFilter || undefined,
      }),
  });

  // Fetch active note directly if not in current filtered list (e.g. deep link)
  const activeInList = useMemo(
    () => notes.find((n) => n.id === activeId) ?? null,
    [notes, activeId]
  );

  const { data: fetchedActive } = useQuery({
    queryKey: ["quick-note", activeId],
    queryFn: () => api.getQuickNote(activeId!),
    enabled: Boolean(activeId && !activeInList),
  });

  const activeNote: QuickNote | null = activeInList ?? fetchedActive ?? null;

  // Auto-select first note on desktop when nothing is selected
  useEffect(() => {
    if (!activeId && notes.length > 0) {
      setActiveId(notes[0].id);
    }
  }, [notes, activeId]);

  // Hydrate editor fields when switching notes
  useEffect(() => {
    if (!activeNote) {
      hydratedNoteId.current = null;
      dirtyRef.current = false;
      return;
    }
    if (hydratedNoteId.current !== activeNote.id) {
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
      hydratedNoteId.current = activeNote.id;
      dirtyRef.current = false;
      setEditTitle(activeNote.title);
      setEditBody(activeNote.body);
      setEditManualTags(activeNote.manual_tags);
      setSaveState("idle");
    }
  }, [activeNote]);

  const invalidateAll = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["quick-notes"] }),
      qc.invalidateQueries({ queryKey: ["quick-notes-meta"] }),
      activeId ? qc.invalidateQueries({ queryKey: ["quick-note", activeId] }) : Promise.resolve(),
    ]);
  };

  // Debounced 300ms autosave
  const scheduleAutosave = (
    noteId: string,
    nextTitle: string,
    nextBody: string,
    nextManualTags: string[]
  ) => {
    dirtyRef.current = true;
    setSaveState("saving");
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(async () => {
      try {
        await api.updateQuickNote(noteId, {
          title: nextTitle,
          body: nextBody,
          manual_tags: nextManualTags,
        });
        dirtyRef.current = false;
        setSaveState("saved");
        await invalidateAll();
      } catch {
        setSaveState("error");
      }
    }, 300);
  };

  const handleModeChange = (m: EditorMode) => {
    setEditorMode(m);
    try {
      localStorage.setItem(MODE_STORAGE_KEY, m);
    } catch {
      // ignore
    }
  };

  const handleCreateBlank = async () => {
    try {
      const created = await api.createQuickNote({
        title: "Untitled note",
        body: "",
        tags: tagFilter ? [tagFilter] : [],
      });
      if (view === "archived" || view === "trash") setView("all");
      await invalidateAll();
      setActiveId(created.id);
      onSelectNoteId?.(created.id);
      setMobileDetailOpen(true);
      if (editorMode === "preview") handleModeChange("edit");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not create note");
    }
  };

  const handleToggleCheckbox = async (index: number) => {
    if (!activeNote) return;
    try {
      const updated = await api.toggleQuickNoteCheckbox(activeNote.id, index);
      setEditBody(updated.body);
      await invalidateAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not toggle checkbox");
    }
  };

  const handleTrashNote = async (note: QuickNote) => {
    await api.trashQuickNote(note.id);
    await invalidateAll();
    if (activeId === note.id) {
      const next = notes.find((n) => n.id !== note.id);
      setActiveId(next?.id ?? null);
      if (!next) setMobileDetailOpen(false);
    }
    showToast(`Moved "${note.title}" to Trash`, {
      label: "Undo",
      action: async () => {
        await api.restoreQuickNote(note.id);
        await invalidateAll();
        setActiveId(note.id);
      },
    });
  };

  const handleRestoreNote = async (note: QuickNote) => {
    await api.restoreQuickNote(note.id);
    await invalidateAll();
    showToast(`Restored "${note.title}"`);
  };

  const handlePurgeNote = async (note: QuickNote) => {
    if (!window.confirm(`Permanently delete "${note.title}"? Attached orphan images will also be removed.`)) {
      return;
    }
    await api.purgeQuickNote(note.id);
    await invalidateAll();
    if (activeId === note.id) {
      const next = notes.find((n) => n.id !== note.id);
      setActiveId(next?.id ?? null);
    }
    showToast("Note permanently deleted");
  };

  const handleEmptyTrash = async () => {
    const count = meta?.counts.trash ?? 0;
    if (count === 0) return;
    if (!window.confirm(`Permanently delete all ${count} notes in Trash? This cannot be undone.`)) {
      return;
    }
    const res = await api.emptyQuickNotesTrash();
    await invalidateAll();
    setActiveId(null);
    showToast(`Emptied Trash (${res.purged} purged)`);
  };

  const handlePromoteToTask = async (note: QuickNote) => {
    openTaskDraft({
      title: note.title,
      notes: note.body,
      projectId: note.context?.project_id,
    });
    await api.recordQuickNotePromotion(note.id, {
      kind: "task",
      label: `Task: ${note.title.slice(0, 40)}`,
      link: "/?tab=tasks",
    });
    await invalidateAll();
    onOpenTasks();
  };

  const handleExportObsidian = async (note: QuickNote) => {
    setExporting(true);
    try {
      const res = await api.exportQuickNoteObsidian(note.id);
      await invalidateAll();
      const imgMsg =
        res.copied_assets > 0 ? ` (+${res.copied_assets} image${res.copied_assets === 1 ? "" : "s"})` : "";
      showToast(`Exported to Obsidian: ${res.relative_path}${imgMsg}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Obsidian export failed");
    } finally {
      setExporting(false);
    }
  };

  const handleSendToFrontdoor = (note: QuickNote) => {
    const ctxLine = note.context?.label ? `Context: ${note.context.label}\n` : "";
    const tagsLine = note.tags.length ? `Tags: ${note.tags.map((t) => `#${t}`).join(" ")}\n` : "";
    const prompt = `Here is a quick note from my scratchpad:\n\n# ${note.title}\n${ctxLine}${tagsLine}\n${note.body}`;
    sendToFrontdoorAI(prompt);
  };

  const handleCopyMarkdown = async (note: QuickNote) => {
    const md = `# ${note.title}\n\n${note.body}`;
    try {
      await navigator.clipboard.writeText(md);
      showToast("Copied Markdown to clipboard");
    } catch {
      showToast("Clipboard permission denied");
    }
  };

  // Multi-select helpers
  const toggleSelect = (id: string, index: number, shiftKey: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (shiftKey && lastClickedIdx !== null) {
        const [lo, hi] = [Math.min(lastClickedIdx, index), Math.max(lastClickedIdx, index)];
        for (let i = lo; i <= hi; i++) {
          if (notes[i]) next.add(notes[i].id);
        }
      } else if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
    setLastClickedIdx(index);
  };

  const runBulk = async (
    action: "archive" | "unarchive" | "trash" | "restore" | "pin" | "unpin" | "add_tag" | "purge",
    tag?: string
  ) => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    if (action === "purge" && !window.confirm(`Permanently delete ${ids.length} selected notes?`)) {
      return;
    }
    const res = await api.bulkQuickNotes(ids, action, tag);
    setSelectedIds(new Set());
    setShowBulkTag(false);
    setBulkTagInput("");
    await invalidateAll();
    showToast(`Updated ${res.affected} note${res.affected === 1 ? "" : "s"}`);
  };

  const handleMergeSelected = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length < 2) return;
    const merged = await api.mergeQuickNotes(ids);
    setSelectedIds(new Set());
    await invalidateAll();
    setActiveId(merged.id);
    showToast(`Merged ${ids.length} notes into "${merged.title}" (originals moved to Trash)`);
  };

  // Keyboard navigation when page is active and not typing in an input
  useEffect(() => {
    if (!isActive) return;
    const onKey = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "/") {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === "n") {
        e.preventDefault();
        void handleCreateBlank();
      } else if (e.key === "j" || e.key === "ArrowDown") {
        if (notes.length === 0) return;
        e.preventDefault();
        const idx = notes.findIndex((n) => n.id === activeId);
        const next = notes[Math.min(notes.length - 1, idx + 1)] ?? notes[0];
        setActiveId(next.id);
      } else if (e.key === "k" || e.key === "ArrowUp") {
        if (notes.length === 0) return;
        e.preventDefault();
        const idx = notes.findIndex((n) => n.id === activeId);
        const prev = notes[Math.max(0, idx - 1)] ?? notes[0];
        setActiveId(prev.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isActive, notes, activeId]); // eslint-disable-line react-hooks/exhaustive-deps

  const addManualTag = () => {
    if (!activeNote) return;
    const clean = tagInput.trim().replace(/^#+/, "").toLowerCase();
    setTagInput("");
    if (!clean || editManualTags.includes(clean)) return;
    const next = [...editManualTags, clean];
    setEditManualTags(next);
    scheduleAutosave(activeNote.id, editTitle, editBody, next);
  };

  const removeManualTag = (tag: string) => {
    if (!activeNote) return;
    const next = editManualTags.filter((t) => t !== tag);
    setEditManualTags(next);
    scheduleAutosave(activeNote.id, editTitle, editBody, next);
  };

  const availableTags = (meta?.tags ?? []).map((t) => t.tag);
  const views: { id: QuickNoteView; label: string; count: number }[] = [
    { id: "all", label: "All", count: meta?.counts.all ?? 0 },
    { id: "pinned", label: "Pinned", count: meta?.counts.pinned ?? 0 },
    { id: "archived", label: "Archived", count: meta?.counts.archived ?? 0 },
    { id: "trash", label: "Trash", count: meta?.counts.trash ?? 0 },
  ];

  return (
    <div className="relative flex h-full w-full overflow-hidden bg-zinc-950">
      {/* Left List Pane */}
      <div
        className={`flex h-full w-full flex-col border-r border-zinc-800 bg-zinc-950 md:w-80 lg:w-96 md:shrink-0 ${
          mobileDetailOpen ? "hidden md:flex" : "flex"
        }`}
      >
        {/* Header + New Note */}
        <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-3.5 py-3">
          <div className="flex items-center gap-2">
            <StickyNote className="h-4 w-4 text-indigo-400" />
            <h1 className="text-sm font-semibold text-zinc-100">Quick Notes</h1>
          </div>
          <button
            type="button"
            onClick={() => void handleCreateBlank()}
            className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
          >
            <Plus className="h-3.5 w-3.5" /> New
          </button>
        </div>

        {/* Search + View Pills + Filters */}
        <div className="space-y-2 border-b border-zinc-800 p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              ref={searchRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search notes, #tags… (/)"
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900 py-1.5 pr-7 pl-8 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-indigo-500"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="absolute top-1/2 right-2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="grid grid-cols-4 gap-1 rounded-lg bg-zinc-900 p-0.5">
            {views.map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => {
                  setView(v.id);
                  setSelectedIds(new Set());
                }}
                className={`rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors ${
                  view === v.id
                    ? "bg-zinc-800 text-zinc-100"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {v.label}
                {v.count > 0 && (
                  <span className="ml-1 text-[10px] text-zinc-500">{v.count}</span>
                )}
              </button>
            ))}
          </div>

          {/* Tag & Project Filters */}
          <div className="flex items-center gap-1.5">
            <select
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
              className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 outline-none focus:border-indigo-500"
            >
              <option value="">All tags</option>
              {(meta?.tags ?? []).map((t) => (
                <option key={t.tag} value={t.tag}>
                  #{t.tag} ({t.count})
                </option>
              ))}
            </select>
            <select
              value={projectFilter}
              onChange={(e) => setProjectFilter(e.target.value)}
              className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 outline-none focus:border-indigo-500"
            >
              <option value="">All projects</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Bulk Action Bar */}
        {selectedIds.size > 0 && (
          <div className="space-y-1.5 border-b border-indigo-500/30 bg-indigo-500/10 px-3 py-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-indigo-200">{selectedIds.size} selected</span>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="text-[11px] text-zinc-400 hover:text-zinc-100"
              >
                Clear
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {view !== "trash" ? (
                <>
                  <button
                    type="button"
                    onClick={() => void runBulk(view === "archived" ? "unarchive" : "archive")}
                    className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-800"
                  >
                    <Archive className="h-3 w-3" /> {view === "archived" ? "Unarchive" : "Archive"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowBulkTag((v) => !v)}
                    className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-800"
                  >
                    <Tag className="h-3 w-3" /> Tag
                  </button>
                  {selectedIds.size >= 2 && (
                    <button
                      type="button"
                      onClick={() => void handleMergeSelected()}
                      className="inline-flex items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/20 px-2 py-1 text-[11px] text-indigo-200 hover:bg-indigo-500/30"
                    >
                      <GitMerge className="h-3 w-3" /> Merge
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void runBulk("trash")}
                    className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-300 hover:bg-rose-500/20"
                  >
                    <Trash2 className="h-3 w-3" /> Trash
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void runBulk("restore")}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-[11px] text-emerald-300 hover:bg-emerald-500/20"
                  >
                    <RotateCcw className="h-3 w-3" /> Restore
                  </button>
                  <button
                    type="button"
                    onClick={() => void runBulk("purge")}
                    className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-300 hover:bg-rose-500/20"
                  >
                    <Trash2 className="h-3 w-3" /> Delete Forever
                  </button>
                </>
              )}
            </div>
            {showBulkTag && (
              <div className="flex items-center gap-1 pt-1">
                <input
                  type="text"
                  value={bulkTagInput}
                  onChange={(e) => setBulkTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && bulkTagInput.trim()) {
                      void runBulk("add_tag", bulkTagInput.trim());
                    }
                  }}
                  placeholder="tag name…"
                  className="flex-1 rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-[11px] text-zinc-100 outline-none focus:border-indigo-500"
                />
                <button
                  type="button"
                  disabled={!bulkTagInput.trim()}
                  onClick={() => void runBulk("add_tag", bulkTagInput.trim())}
                  className="rounded bg-indigo-600 px-2 py-1 text-[11px] font-medium text-white disabled:opacity-40"
                >
                  Apply
                </button>
              </div>
            )}
          </div>
        )}

        {/* Trash Banner */}
        {view === "trash" && (meta?.counts.trash ?? 0) > 0 && (
          <div className="flex items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/60 px-3 py-2 text-[11px] text-zinc-400">
            <span>Auto-purged after 30 days</span>
            <button
              type="button"
              onClick={() => void handleEmptyTrash()}
              className="font-medium text-rose-400 hover:text-rose-300"
            >
              Empty Trash
            </button>
          </div>
        )}

        {/* Note List */}
        <div className="flex-1 overflow-y-auto divide-y divide-zinc-800/70">
          {isLoading ? (
            <div className="p-6 text-center text-xs text-zinc-500">Loading notes…</div>
          ) : notes.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <StickyNote className="mx-auto h-7 w-7 text-zinc-700" />
              <p className="text-xs text-zinc-400">
                {search || tagFilter || projectFilter
                  ? "No notes match your filters."
                  : view === "trash"
                  ? "Trash is empty."
                  : view === "archived"
                  ? "No archived notes yet."
                  : "No quick notes yet. Press ⌘J anywhere or click New."}
              </p>
            </div>
          ) : (
            notes.map((n, idx) => {
              const isSelected = activeId === n.id;
              const isChecked = selectedIds.has(n.id);
              const checks = countCheckboxes(n.body);
              const snippet = n.body
                .replace(/!\[[^\]]*\]\([^)]+\)/g, "[image]")
                .replace(/[#*_`>-]/g, " ")
                .replace(/\s+/g, " ")
                .trim();
              const colorStyle = NOTE_COLOR_STYLES[n.color] ?? NOTE_COLOR_STYLES.none;

              return (
                <div
                  key={n.id}
                  onClick={() => {
                    setActiveId(n.id);
                    onSelectNoteId?.(n.id);
                    setMobileDetailOpen(true);
                  }}
                  className={`group relative cursor-pointer border-l-2 px-3 py-2.5 transition-colors ${
                    colorStyle.border
                  } ${
                    isSelected
                      ? "bg-zinc-900/95"
                      : "hover:bg-zinc-900/50"
                  }`}
                >
                  <div className="flex items-start gap-2">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleSelect(n.id, idx, e.shiftKey);
                      }}
                      className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-opacity ${
                        isChecked
                          ? "border-indigo-500 bg-indigo-600 text-white opacity-100"
                          : "border-zinc-700 bg-zinc-950 text-transparent opacity-0 group-hover:opacity-100"
                      }`}
                      aria-label="Select note"
                    >
                      <Check className="h-3 w-3" />
                    </button>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          {n.pinned && <Pin className="h-3 w-3 shrink-0 text-amber-400" />}
                          <span className="truncate text-xs font-semibold text-zinc-100">
                            {n.title}
                          </span>
                        </div>
                        <span className="shrink-0 text-[10px] text-zinc-500">
                          {formatRelativeTime(n.updated_at)}
                        </span>
                      </div>

                      {snippet && (
                        <p className="line-clamp-2 text-[11px] leading-relaxed text-zinc-400">
                          {snippet}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
                        {checks.total > 0 && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-zinc-800/90 px-1.5 py-0.5 text-[10px] text-zinc-300">
                            <CheckSquare className="h-2.5 w-2.5 text-emerald-400" />
                            {checks.done}/{checks.total}
                          </span>
                        )}
                        {n.context?.label && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-indigo-500/10 px-1.5 py-0.5 text-[10px] text-indigo-300">
                            <FolderGit2 className="h-2.5 w-2.5" />
                            {n.context.label}
                          </span>
                        )}
                        {n.tags.slice(0, 3).map((t) => (
                          <span
                            key={t}
                            className="rounded bg-zinc-800/80 px-1.5 py-0.5 text-[10px] text-zinc-400"
                          >
                            #{t}
                          </span>
                        ))}
                        {n.tags.length > 3 && (
                          <span className="text-[10px] text-zinc-500">+{n.tags.length - 3}</span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Right Detail Pane */}
      <div
        className={`flex min-w-0 flex-1 flex-col bg-zinc-950 ${
          mobileDetailOpen ? "flex" : "hidden md:flex"
        }`}
      >
        {!activeNote ? (
          <div className="flex flex-1 flex-col items-center justify-center p-8 text-center space-y-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-zinc-900 border border-zinc-800 text-zinc-600">
              <StickyNote className="h-6 w-6" />
            </div>
            <div>
              <p className="text-sm font-medium text-zinc-300">Select a note or create a new one</p>
              <p className="mt-1 text-xs text-zinc-500">
                Press <kbd className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">⌘J</kbd> from any page to capture instantly.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleCreateBlank()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
            >
              <Plus className="h-3.5 w-3.5" /> New Quick Note
            </button>
          </div>
        ) : (
          <>
            {/* Top Action Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-4 py-2.5">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setMobileDetailOpen(false)}
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 md:hidden"
                  aria-label="Back to list"
                >
                  <ArrowLeft className="h-4 w-4" />
                </button>
                <span className="text-[11px] text-zinc-500">
                  {saveState === "saving"
                    ? "Saving…"
                    : saveState === "saved"
                    ? "Saved"
                    : saveState === "error"
                    ? "Save failed"
                    : `Updated ${formatRelativeTime(activeNote.updated_at)}`}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1">
                {activeNote.trashed_at ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleRestoreNote(activeNote)}
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
                    >
                      <RotateCcw className="h-3.5 w-3.5" /> Restore
                    </button>
                    <button
                      type="button"
                      onClick={() => void handlePurgeNote(activeNote)}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Delete Forever
                    </button>
                  </>
                ) : (
                  <>
                    {/* Color dots */}
                    <div className="hidden sm:flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 mr-1">
                      {COLORS.map((c) => (
                        <button
                          key={c}
                          type="button"
                          onClick={async () => {
                            await api.updateQuickNote(activeNote.id, { color: c });
                            await invalidateAll();
                          }}
                          title={`Accent: ${NOTE_COLOR_STYLES[c].label}`}
                          className={`h-3 w-3 rounded-full transition-transform ${NOTE_COLOR_STYLES[c].dot} ${
                            activeNote.color === c
                              ? "scale-125 ring-2 ring-white/70"
                              : "opacity-55 hover:opacity-100"
                          }`}
                        />
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={async () => {
                        await api.updateQuickNote(activeNote.id, { pinned: !activeNote.pinned });
                        await invalidateAll();
                      }}
                      title={activeNote.pinned ? "Unpin" : "Pin to top"}
                      className={`rounded-lg border p-1.5 transition-colors ${
                        activeNote.pinned
                          ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                          : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-100"
                      }`}
                    >
                      <Pin className="h-3.5 w-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={async () => {
                        await api.updateQuickNote(activeNote.id, {
                          archived: !activeNote.archived,
                          pinned: activeNote.archived ? activeNote.pinned : false,
                        });
                        await invalidateAll();
                        showToast(activeNote.archived ? "Restored from Archive" : "Archived note");
                      }}
                      title={activeNote.archived ? "Unarchive" : "Archive"}
                      className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 hover:text-zinc-100"
                    >
                      {activeNote.archived ? (
                        <ArchiveRestore className="h-3.5 w-3.5" />
                      ) : (
                        <Archive className="h-3.5 w-3.5" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleTrashNote(activeNote)}
                      title="Move to Trash"
                      className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 hover:border-rose-500/40 hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Promote / Handoff Toolbar */}
            {!activeNote.trashed_at && (
              <div className="flex flex-wrap items-center gap-1.5 border-b border-zinc-800/80 bg-zinc-900/40 px-4 py-2">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500 mr-1">
                  Promote:
                </span>
                <button
                  type="button"
                  onClick={() => void handlePromoteToTask(activeNote)}
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 hover:border-indigo-500/50 hover:text-indigo-200"
                >
                  <CheckSquare className="h-3 w-3 text-emerald-400" /> Task
                </button>
                <button
                  type="button"
                  disabled={exporting}
                  onClick={() => void handleExportObsidian(activeNote)}
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 hover:border-indigo-500/50 hover:text-indigo-200 disabled:opacity-50"
                >
                  <FileOutput className="h-3 w-3 text-amber-400" />{" "}
                  {exporting ? "Exporting…" : "Obsidian"}
                </button>
                <button
                  type="button"
                  onClick={() => handleSendToFrontdoor(activeNote)}
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 hover:border-indigo-500/50 hover:text-indigo-200"
                >
                  <Bot className="h-3 w-3 text-indigo-400" /> Ask AI
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyMarkdown(activeNote)}
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 hover:border-zinc-700"
                >
                  <Copy className="h-3 w-3 text-zinc-400" /> Copy MD
                </button>
              </div>
            )}

            {/* Main Scrollable Detail Body */}
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {/* Title */}
              <input
                type="text"
                value={editTitle}
                disabled={Boolean(activeNote.trashed_at)}
                onChange={(e) => {
                  setEditTitle(e.target.value);
                  scheduleAutosave(activeNote.id, e.target.value, editBody, editManualTags);
                }}
                placeholder="Note title…"
                className="w-full bg-transparent text-lg font-bold tracking-tight text-zinc-100 placeholder-zinc-600 outline-none disabled:opacity-60"
              />

              {/* Context + Promotions + Tags Strip */}
              <div className="flex flex-wrap items-center gap-1.5">
                {activeNote.context?.label && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-0.5 text-[11px] text-indigo-300">
                    <FolderGit2 className="h-3 w-3" />
                    {activeNote.context.link ? (
                      <button
                        type="button"
                        onClick={() => onDeepLink(activeNote.context!.link!)}
                        className="hover:underline"
                      >
                        {activeNote.context.label}
                      </button>
                    ) : (
                      activeNote.context.label
                    )}
                    {!activeNote.trashed_at && (
                      <button
                        type="button"
                        onClick={async () => {
                          await api.updateQuickNote(activeNote.id, { context: null });
                          await invalidateAll();
                        }}
                        className="ml-0.5 text-indigo-400 hover:text-indigo-200"
                        title="Unlink context"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </span>
                )}

                {activeNote.promotions.map((p, idx) => (
                  <span
                    key={`${p.kind}-${idx}`}
                    className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] text-emerald-300"
                  >
                    {p.link ? (
                      <button
                        type="button"
                        onClick={() => onDeepLink(p.link!)}
                        className="hover:underline"
                      >
                        Promoted → {p.label}
                      </button>
                    ) : (
                      <span>Promoted → {p.label}</span>
                    )}
                  </span>
                ))}

                {activeNote.promotions.length > 0 && !activeNote.archived && !activeNote.trashed_at && (
                  <button
                    type="button"
                    onClick={async () => {
                      await api.updateQuickNote(activeNote.id, { archived: true, pinned: false });
                      await invalidateAll();
                      showToast("Archived promoted note");
                    }}
                    className="inline-flex items-center gap-1 rounded-full border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-300 hover:border-zinc-500"
                  >
                    <Archive className="h-2.5 w-2.5" /> Archive note
                  </button>
                )}

                {activeNote.tags.map((t) => {
                  const isManual = editManualTags.includes(t);
                  return (
                    <span
                      key={t}
                      className="inline-flex items-center gap-1 rounded-full border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-300"
                    >
                      <button
                        type="button"
                        onClick={() => setTagFilter(tagFilter === t ? "" : t)}
                        className="hover:text-indigo-300"
                      >
                        #{t}
                      </button>
                      {isManual && !activeNote.trashed_at && (
                        <button
                          type="button"
                          onClick={() => removeManualTag(t)}
                          className="text-zinc-500 hover:text-zinc-200"
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      )}
                    </span>
                  );
                })}

                {!activeNote.trashed_at && (
                  <input
                    type="text"
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === ",") {
                        e.preventDefault();
                        addManualTag();
                      }
                    }}
                    onBlur={addManualTag}
                    placeholder="+ tag"
                    className="w-20 rounded-full border border-dashed border-zinc-700 bg-transparent px-2 py-0.5 text-[11px] text-zinc-200 placeholder-zinc-500 outline-none focus:border-indigo-500"
                  />
                )}
              </div>

              {/* Editor / Preview */}
              <QuickNoteEditor
                value={editBody}
                onChange={(next) => {
                  if (activeNote.trashed_at) return;
                  setEditBody(next);
                  scheduleAutosave(activeNote.id, editTitle, next, editManualTags);
                }}
                noteId={activeNote.id}
                mode={activeNote.trashed_at ? "preview" : editorMode}
                onModeChange={handleModeChange}
                showModeSwitcher={!activeNote.trashed_at}
                minHeightClass="min-h-[22rem]"
                availableTags={availableTags}
                onToggleCheckbox={activeNote.trashed_at ? undefined : handleToggleCheckbox}
                onLinkClick={onDeepLink}
              />
            </div>
          </>
        )}
      </div>

      {/* Toast with optional Undo */}
      {toast && (
        <div className="fixed right-4 bottom-20 md:bottom-5 z-50 flex items-center gap-3 rounded-xl border border-zinc-700 bg-zinc-900 px-3.5 py-2.5 text-xs text-zinc-100 shadow-2xl">
          <span>{toast.message}</span>
          {toast.undoLabel && toast.onUndo && (
            <button
              type="button"
              onClick={async () => {
                const fn = toast.onUndo;
                setToast(null);
                if (fn) await fn();
              }}
              className="rounded-md bg-indigo-600 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-indigo-500"
            >
              {toast.undoLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
