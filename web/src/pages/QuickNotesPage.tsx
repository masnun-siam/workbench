// @ui-tokens
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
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
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { api, ApiError } from "../api";
import type { ProjectRecord, QuickNote, QuickNoteColor, QuickNoteView } from "../types";
import {
  countCheckboxes,
  NOTE_COLOR_STYLES,
  sendToFrontdoorAI,
} from "../lib/quickNoteDraft";
import { isBlankNeverEdited } from "../lib/quickNoteBlank";
import { openTaskDraft } from "../lib/taskDraft";
import { useConfirm } from "../lib/confirm";
import { useToast } from "../lib/toast";
import { closeView, useUrlParam } from "../lib/urlState";
import { useMediaQuery } from "../lib/useMediaQuery";
import { QuickNoteEditor, type EditorMode } from "../components/quick-notes/QuickNoteEditor";
import { QuickNoteMarkdown } from "../components/quick-notes/QuickNoteMarkdown";
import { AppLink } from "../components/ui/AppLink";
import { Field } from "../components/ui/Field";
import { IconButton } from "../components/ui/IconButton";
import { formatFullTime, formatTime } from "../lib/format";
import { DetailNotFound, ListDetail } from "../components/ui/ListDetail";
import { EmptyState, ErrorState, NoResults } from "../components/ui/ListState";
import { PageHeader } from "../components/ui/PageHeader";
import { ProjectScopeToggle, useGlobalProject, type ProjectScopeValue } from "../components/ui/ProjectScope";
import { ListSkeleton } from "../components/ui/Skeleton";
import { Tabs } from "../components/ui/Tabs";
import { Time } from "../components/ui/Time";
import SearchableSelect from "../components/SearchableSelect";

const MODE_STORAGE_KEY = "wb.quick_notes.editor_mode";
const COLORS: QuickNoteColor[] = ["none", "indigo", "amber", "emerald", "rose"];
const BTN =
  "hit-target inline-flex items-center justify-center gap-1 rounded-lg border border-line px-3 text-body text-fg hover:bg-line";
const BTN_PRIMARY =
  "hit-target inline-flex items-center justify-center gap-1 rounded-lg bg-accent px-3 text-body font-semibold text-surface hover:opacity-90";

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

/** The search input with its `/` shortcut chip; Field binds the label and ids to the input. */
function SearchBox({
  value,
  onChange,
  inputRef,
  ...aria
}: {
  value: string;
  onChange: (v: string) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
  id?: string;
}) {
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-fg-muted" aria-hidden />
      <input
        {...aria}
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Search notes, #tags…"
        aria-keyshortcuts="/"
        className="hit-target w-full rounded-lg border border-line bg-raised pr-10 pl-8 text-body text-fg placeholder-fg-muted outline-none focus:border-accent"
      />
      {value ? (
        <button
          type="button"
          onClick={() => onChange("")}
          aria-label="Clear search"
          className="absolute top-1/2 right-2 -translate-y-1/2 text-fg-muted hover:text-fg"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      ) : (
        <kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded border border-line px-1.5 text-hint text-fg-muted">
          /
        </kbd>
      )}
    </div>
  );
}

interface QuickNotesPageProps {
  projects: ProjectRecord[];
  onDeepLink: (href: string) => boolean;
  onOpenTasks: () => void;
  isActive: boolean;
}

export function QuickNotesPage({ onDeepLink, onOpenTasks, isActive }: QuickNotesPageProps) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const isDesktop = useMediaQuery("(min-width: 1024px)");
  const { projectId: globalProjectId } = useGlobalProject();
  const [activeId, setNoteParam] = useUrlParam("note");
  const [view, setView] = useState<QuickNoteView>("all");
  const [search, setSearch] = useState("");
  const [tagFilter, setTagFilter] = useState<string>("");
  const [projectScope, setProjectScope] = useState<ProjectScopeValue>("all");
  const projectFilter = projectScope === "project" && globalProjectId ? globalProjectId : "";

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

  const searchRef = useRef<HTMLInputElement | null>(null);
  const saveTimer = useRef<number | null>(null);
  const hydratedNoteId = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  // Autosave bookkeeping for the blank-note delete (FR-20).
  const pendingSave = useRef<{
    noteId: string;
    payload: { title: string; body: string; manual_tags: string[] };
  } | null>(null);
  const inFlightSaves = useRef(0);
  const editedIds = useRef<Set<string>>(new Set());
  const activeIdRef = useRef<string | null>(activeId);
  activeIdRef.current = activeId;
  const prevActiveRef = useRef<string | null>(activeId);
  const lastSeenNote = useRef<QuickNote | null>(null);

  const { data: meta } = useQuery({
    queryKey: ["quick-notes-meta"],
    queryFn: api.getQuickNotesMeta,
  });

  const {
    data: notes = [],
    isLoading,
    isError: listError,
    error: listErr,
    refetch: refetchList,
  } = useQuery({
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

  const { data: fetchedActive, isError: fetchFailed } = useQuery({
    queryKey: ["quick-note", activeId],
    queryFn: () => api.getQuickNote(activeId!),
    enabled: Boolean(activeId && !activeInList),
    retry: false,
  });

  const activeNote: QuickNote | null = activeInList ?? fetchedActive ?? null;
  const notFound = Boolean(activeId && !activeNote && fetchFailed);

  const invalidateAll = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["quick-notes"] }),
      qc.invalidateQueries({ queryKey: ["quick-notes-meta"] }),
      qc.invalidateQueries({ queryKey: ["quick-note"] }),
    ]);
  };

  // Sends the pending autosave now. The timer, the hydrate effect and leaveNote all use it,
  // so an edit made within 300 ms of switching away is sent, never dropped.
  const flushPending = () => {
    if (saveTimer.current) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const p = pendingSave.current;
    if (!p) return;
    pendingSave.current = null;
    inFlightSaves.current += 1;
    api
      .updateQuickNote(p.noteId, p.payload)
      .then(async () => {
        if (hydratedNoteId.current === p.noteId && !pendingSave.current) {
          dirtyRef.current = false;
          setSaveState("saved");
        }
        await invalidateAll();
      })
      .catch(() => setSaveState("error"))
      .finally(() => {
        inFlightSaves.current -= 1;
      });
  };

  /**
   * FR-20: delete a blank, never-edited note when the user leaves it.
   * `note` is the object captured when leaving, never looked up from `activeId` at resolve time.
   *
   * Limits: the `pagehide` call is best effort. A `keepalive` fetch survives unload in current
   * browsers but is not guaranteed; `sendBeacon` cannot be used (POST only, no Authorization
   * header). A tab or phone process killed in the background, or a crash, fires nothing, so such
   * a blank note remains (it is not swept, per the PRD). `visibilitychange: hidden` is deliberately
   * not a trigger: switching app on a phone and coming back must keep the note. `e.persisted`
   * (bfcache) is skipped for the same reason.
   */
  const leaveNote = (
    note: QuickNote | null,
    opts?: { keepalive?: boolean; clearIfCurrent?: boolean },
  ) => {
    if (!note) return;
    const hasUnsaved =
      dirtyRef.current || pendingSave.current !== null || saveTimer.current !== null || inFlightSaves.current > 0;
    if (hasUnsaved && (hydratedNoteId.current === note.id || pendingSave.current?.noteId === note.id)) {
      flushPending();
      return;
    }
    if (editedIds.current.has(note.id) || !isBlankNeverEdited(note)) return;
    api
      .deleteQuickNoteIfBlank(note.id, { keepalive: opts?.keepalive })
      .catch((err: unknown) => {
        // 404: already gone, which is the goal. 409 (edited elsewhere) and anything else: leave it, stay silent.
        if (err instanceof ApiError && err.status === 404) return;
        throw err;
      })
      .then(() => {
        if (opts?.keepalive) return;
        if (activeIdRef.current === note.id) {
          // Left by switching tab: the note is gone, so drop the selection (in memory, page is hidden).
          if (opts?.clearIfCurrent) setNoteParam(null, { push: false });
          // Otherwise the user is back on this note: ignore the late result.
          return;
        }
        return invalidateAll();
      })
      .catch(() => {});
  };
  const leaveRef = useRef(leaveNote);
  leaveRef.current = leaveNote;

  // (a) Selection changed: click, j/k, n, URL Back/Forward, trash-next, phone Back.
  useEffect(() => {
    const prevId = prevActiveRef.current;
    prevActiveRef.current = activeId;
    if (prevId && prevId !== activeId && lastSeenNote.current?.id === prevId) {
      leaveRef.current(lastSeenNote.current);
    }
  }, [activeId]);
  useEffect(() => {
    if (activeNote && activeNote.id === activeId) lastSeenNote.current = activeNote;
  }, [activeNote, activeId]);

  // (b) The page stays mounted when the tab changes, so watch isActive; also on unmount.
  const wasActive = useRef(isActive);
  useEffect(() => {
    if (wasActive.current && !isActive) leaveCurrent(true);
    wasActive.current = isActive;
  }, [isActive]); // eslint-disable-line react-hooks/exhaustive-deps
  const leaveCurrent = (clearIfCurrent: boolean) => {
    const n = lastSeenNote.current;
    if (n && n.id === activeIdRef.current) leaveRef.current(n, { clearIfCurrent });
  };
  const leaveCurrentRef = useRef(leaveCurrent);
  leaveCurrentRef.current = leaveCurrent;
  useEffect(() => () => leaveCurrentRef.current(false), []);

  // (c) pagehide: best effort with keepalive (see leaveNote).
  useEffect(() => {
    const onPageHide = (e: PageTransitionEvent) => {
      if (e.persisted) return;
      const n = lastSeenNote.current;
      if (n && n.id === activeIdRef.current) leaveRef.current(n, { keepalive: true });
    };
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, []);

  // Auto-select the first note on desktop when nothing is selected; replace, not push.
  useEffect(() => {
    if (isActive && isDesktop && !activeId && notes.length > 0) {
      setNoteParam(notes[0].id, { push: false });
    }
  }, [notes, activeId, isDesktop, isActive]); // eslint-disable-line react-hooks/exhaustive-deps

  // Hydrate editor fields when switching notes
  useEffect(() => {
    if (!activeNote) {
      hydratedNoteId.current = null;
      dirtyRef.current = false;
      return;
    }
    if (hydratedNoteId.current !== activeNote.id) {
      flushPending();
      hydratedNoteId.current = activeNote.id;
      dirtyRef.current = false;
      setEditTitle(activeNote.title);
      setEditBody(activeNote.body);
      setEditManualTags(activeNote.manual_tags);
      setSaveState("idle");
    }
  }, [activeNote]); // eslint-disable-line react-hooks/exhaustive-deps

  // Debounced 300ms autosave
  const scheduleAutosave = (
    noteId: string,
    nextTitle: string,
    nextBody: string,
    nextManualTags: string[]
  ) => {
    dirtyRef.current = true;
    editedIds.current.add(noteId);
    setSaveState("saving");
    pendingSave.current = {
      noteId,
      payload: { title: nextTitle, body: nextBody, manual_tags: nextManualTags },
    };
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(flushPending, 300);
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
      setNoteParam(created.id, { push: false });
      if (editorMode === "preview") handleModeChange("edit");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create note");
    }
  };

  const handleToggleCheckbox = async (index: number) => {
    if (!activeNote) return;
    try {
      const updated = await api.toggleQuickNoteCheckbox(activeNote.id, index);
      setEditBody(updated.body);
      await invalidateAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not toggle checkbox");
    }
  };

  const selectNextAfter = (noteId: string) => {
    if (activeId !== noteId) return;
    const next = notes.find((n) => n.id !== noteId);
    setNoteParam(next?.id ?? null, { push: false });
  };

  const handleTrashNote = async (note: QuickNote) => {
    await api.trashQuickNote(note.id);
    await invalidateAll();
    selectNextAfter(note.id);
    toast.undo({
      message: `Moved "${note.title}" to Trash`,
      ms: 8000,
      onUndo: async () => {
        await api.restoreQuickNote(note.id);
        await invalidateAll();
        setNoteParam(note.id, { push: false });
      },
    });
  };

  const handleRestoreNote = async (note: QuickNote) => {
    await api.restoreQuickNote(note.id);
    await invalidateAll();
    toast.info(`Restored "${note.title}"`);
  };

  const handlePurgeNote = async (note: QuickNote) => {
    const ok = await confirm({
      title: "Delete forever",
      target: note.title || "Untitled note",
      body: "This permanently deletes the note. Attached orphan images will also be removed.",
      confirmLabel: "Delete forever",
      danger: true,
      onConfirm: () => api.purgeQuickNote(note.id),
    });
    if (!ok) return;
    await invalidateAll();
    selectNextAfter(note.id);
    toast.info("Note permanently deleted");
  };

  const handleEmptyTrash = async () => {
    const count = meta?.counts.trash ?? 0;
    if (count === 0) return;
    let purged = count;
    const ok = await confirm({
      title: "Empty Trash",
      target: `${count} note${count === 1 ? "" : "s"} in Trash`,
      body: "This permanently deletes every note in Trash. It cannot be undone.",
      confirmLabel: "Empty Trash",
      danger: true,
      onConfirm: async () => {
        purged = (await api.emptyQuickNotesTrash()).purged;
      },
    });
    if (!ok) return;
    await invalidateAll();
    setNoteParam(null, { push: false });
    toast.info(`Emptied Trash (${purged} purged)`);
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
      toast.info(`Exported to Obsidian: ${res.relative_path}${imgMsg}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Obsidian export failed");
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
      toast.info("Copied Markdown to clipboard");
    } catch {
      toast.error("Clipboard permission denied");
    }
  };

  const setPinned = async (note: QuickNote, pinned: boolean) => {
    await api.updateQuickNote(note.id, { pinned });
    await invalidateAll();
  };

  const setArchived = async (note: QuickNote, archived: boolean, pinned: boolean) => {
    await api.updateQuickNote(note.id, { archived, pinned });
    await invalidateAll();
  };

  // Reversible changes: no confirmation, an 8 s Undo.
  const handleTogglePin = async (note: QuickNote) => {
    await setPinned(note, !note.pinned);
    if (note.pinned) {
      toast.undo({ message: `Unpinned "${note.title}"`, ms: 8000, onUndo: () => setPinned(note, true) });
    }
  };

  const handleToggleArchive = async (note: QuickNote, label?: string) => {
    const archiving = !note.archived;
    await setArchived(note, archiving, archiving ? false : note.pinned);
    toast.undo({
      message: label ?? (archiving ? "Archived note" : "Restored from Archive"),
      ms: 8000,
      onUndo: () => setArchived(note, note.archived, note.pinned),
    });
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
    let affected = ids.length;
    const finish = () => {
      setSelectedIds(new Set());
      setShowBulkTag(false);
      setBulkTagInput("");
    };
    if (action === "purge") {
      const ok = await confirm({
        title: "Delete forever",
        target: `${ids.length} selected note${ids.length === 1 ? "" : "s"}`,
        body: "This permanently deletes the selected notes. It cannot be undone.",
        confirmLabel: "Delete forever",
        danger: true,
        onConfirm: async () => {
          affected = (await api.bulkQuickNotes(ids, action, tag)).affected;
        },
      });
      if (!ok) return;
    } else {
      affected = (await api.bulkQuickNotes(ids, action, tag)).affected;
    }
    finish();
    await invalidateAll();
    toast.info(`Updated ${affected} note${affected === 1 ? "" : "s"}`);
  };

  const handleMergeSelected = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length < 2) return;
    const merged = await api.mergeQuickNotes(ids);
    setSelectedIds(new Set());
    await invalidateAll();
    setNoteParam(merged.id);
    toast.info(`Merged ${ids.length} notes into "${merged.title}" (originals moved to Trash)`);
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
        setNoteParam(next.id);
      } else if (e.key === "k" || e.key === "ArrowUp") {
        if (notes.length === 0) return;
        e.preventDefault();
        const idx = notes.findIndex((n) => n.id === activeId);
        const prev = notes[Math.max(0, idx - 1)] ?? notes[0];
        setNoteParam(prev.id);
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
  const tagOptions = useMemo(
    () => [
      { value: "", label: "All tags" },
      ...[...(meta?.tags ?? [])]
        .sort((a, b) => a.tag.localeCompare(b.tag))
        .map((t) => ({ value: t.tag, label: `#${t.tag} (${t.count})` })),
    ],
    [meta?.tags]
  );
  const viewTabs: { id: QuickNoteView; label: string; count: number }[] = [
    { id: "all", label: "All", count: meta?.counts.all ?? 0 },
    { id: "pinned", label: "Pinned", count: meta?.counts.pinned ?? 0 },
    { id: "archived", label: "Archived", count: meta?.counts.archived ?? 0 },
    { id: "trash", label: "Trash", count: meta?.counts.trash ?? 0 },
  ];
  const trashCount = meta?.counts.trash ?? 0;

  const newButton = (
    <button type="button" onClick={() => void handleCreateBlank()} className={BTN_PRIMARY}>
      <Plus className="h-3.5 w-3.5" aria-hidden /> New
    </button>
  );

  const listPane = (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-line px-3.5 py-3">
        <PageHeader title="Quick Notes" actions={newButton} />
      </div>

      <div className="space-y-2 border-b border-line p-3">
        <Field label="Search notes">
          <SearchBox value={search} onChange={setSearch} inputRef={searchRef} />
        </Field>

        <Tabs
          label="Note views"
          value={view}
          onChange={(id) => {
            setView(id as QuickNoteView);
            setSelectedIds(new Set());
          }}
          tabs={viewTabs.map((v) => ({
            id: v.id,
            label: (
              <>
                {v.label}
                {v.count > 0 && <span className="ml-1 text-caption text-fg-muted">{v.count}</span>}
              </>
            ),
          }))}
        />

        <div className="flex flex-wrap items-center gap-2">
          <SearchableSelect
            value={tagFilter}
            onChange={setTagFilter}
            options={tagOptions}
            placeholder="All tags"
            searchPlaceholder="Find a tag…"
            className="min-h-11 min-w-0 flex-1 md:min-h-0"
          />
          <ProjectScopeToggle value={projectScope} onChange={setProjectScope} />
        </div>
      </div>

      {selectedIds.size > 0 && (
          <div className="space-y-1.5 border-b border-accent/30 bg-accent/10 px-3 py-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-accent">{selectedIds.size} selected</span>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="text-caption text-fg-muted hover:text-fg"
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
                    className="hit-target inline-flex items-center gap-1 rounded-md border border-line bg-raised px-2 py-1 text-caption text-fg hover:bg-line"
                  >
                    <Archive className="h-3 w-3" /> {view === "archived" ? "Unarchive" : "Archive"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowBulkTag((v) => !v)}
                    className="hit-target inline-flex items-center gap-1 rounded-md border border-line bg-raised px-2 py-1 text-caption text-fg hover:bg-line"
                  >
                    <Tag className="h-3 w-3" /> Tag
                  </button>
                  {selectedIds.size >= 2 && (
                    <button
                      type="button"
                      onClick={() => void handleMergeSelected()}
                      className="hit-target inline-flex items-center gap-1 rounded-md border border-accent/40 bg-accent/20 px-2 py-1 text-caption text-accent hover:bg-accent/30"
                    >
                      <GitMerge className="h-3 w-3" /> Merge
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void runBulk("trash")}
                    className="hit-target inline-flex items-center gap-1 rounded-md border border-danger/30 bg-danger/10 px-2 py-1 text-caption text-danger hover:bg-danger/20"
                  >
                    <Trash2 className="h-3 w-3" /> Trash
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void runBulk("restore")}
                    className="hit-target inline-flex items-center gap-1 rounded-md border border-success/30 bg-success/10 px-2 py-1 text-caption text-success hover:bg-success/20"
                  >
                    <RotateCcw className="h-3 w-3" /> Restore
                  </button>
                  <button
                    type="button"
                    onClick={() => void runBulk("purge")}
                    className="hit-target inline-flex items-center gap-1 rounded-md border border-danger/30 bg-danger/10 px-2 py-1 text-caption text-danger hover:bg-danger/20"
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
                  className="flex-1 rounded border border-line bg-surface px-2 py-1 text-caption text-fg outline-none focus:border-accent"
                />
                <button
                  type="button"
                  disabled={!bulkTagInput.trim()}
                  onClick={() => void runBulk("add_tag", bulkTagInput.trim())}
                  className="rounded bg-accent px-2 py-1 text-caption font-medium text-white disabled:opacity-40"
                >
                  Apply
                </button>
              </div>
            )}
          </div>
      )}

      {view === "trash" && trashCount > 0 && (
        <div className="flex items-center justify-between gap-2 border-b border-line bg-raised/60 px-3 py-2 text-caption text-fg-muted">
          <span>Auto-purged after 30 days</span>
          <button
            type="button"
            onClick={() => void handleEmptyTrash()}
            className="hit-target inline-flex items-center gap-1 rounded-lg border border-danger/40 bg-danger/10 px-3 text-caption font-medium text-danger hover:bg-danger/20"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden /> Empty Trash
          </button>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {isLoading ? (
          <ListSkeleton label="Loading notes…" />
        ) : listError ? (
          <ErrorState
            message={listErr instanceof Error ? listErr.message : "Could not load notes"}
            onRetry={() => void refetchList()}
          />
        ) : notes.length === 0 ? (
          search || tagFilter ? (
            <NoResults
              query={search.trim() || `#${tagFilter}`}
              onClear={() => {
                setSearch("");
                setTagFilter("");
              }}
            />
          ) : view === "trash" ? (
            <EmptyState title="Trash is empty" />
          ) : view === "archived" ? (
            <EmptyState title="No archived notes yet" />
          ) : view === "pinned" ? (
            <EmptyState title="No pinned notes yet" />
          ) : (
            <EmptyState
              title="No quick notes yet"
              body={
                <>
                  Press <kbd className="rounded border border-line px-1.5 text-hint">⌘J</kbd> anywhere or add one here.
                  {trashCount > 0 && (
                    <>
                      {" "}
                      <button
                        type="button"
                        onClick={() => setView("trash")}
                        className="hit-target inline-flex items-center text-accent underline hover:opacity-80"
                      >
                        {trashCount} note{trashCount === 1 ? "" : "s"} in Trash
                      </button>
                    </>
                  )}
                </>
              }
              action={newButton}
            />
          )
        ) : (
          <ul className="divide-y divide-line">
            {notes.map((n, idx) => {
              const isSelected = activeId === n.id;
              const isChecked = selectedIds.has(n.id);
              const checks = countCheckboxes(n.body);
              const snippet = n.body
                .replace(/!\[[^\]]*\]\([^)]+\)/g, "[image]")
                .replace(/[#*_`>-]/g, " ")
                .replace(/\s+/g, " ")
                .trim();
              const colorStyle = NOTE_COLOR_STYLES[n.color] ?? NOTE_COLOR_STYLES.none;
              const title = n.title || "Untitled note";

              return (
                <li
                  key={n.id}
                  className={`flex items-start gap-1 border-l-2 py-1 pr-3 pl-1 transition-colors ${colorStyle.border} ${
                    isSelected ? "bg-raised" : "hover:bg-raised/50"
                  }`}
                >
                  <IconButton
                    label={`Select ${title}`}
                    aria-pressed={isChecked}
                    onClick={(e) => toggleSelect(n.id, idx, e.shiftKey)}
                    className={`mt-0.5 ${isChecked ? "bg-accent text-surface hover:bg-accent" : "border border-line"}`}
                  >
                    <Check className={`h-3 w-3 ${isChecked ? "" : "opacity-0"}`} aria-hidden />
                  </IconButton>

                  <AppLink
                    tab="quick-notes"
                    params={{ note: n.id }}
                    aria-current={isSelected ? "true" : undefined}
                    onKeyDown={(e) => {
                      if (e.key === " ") {
                        e.preventDefault();
                        e.currentTarget.click();
                      }
                    }}
                    className="block min-w-0 flex-1 space-y-1 rounded-md py-1.5"
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5">
                        {n.pinned && <Pin className="h-3 w-3 shrink-0 text-warning" aria-label="Pinned" />}
                        <span className="truncate text-body font-semibold text-fg">{title}</span>
                      </span>
                      {/* Plain <time>: a focusable <Time> would nest a tab stop inside the row link. */}
                      <time
                        dateTime={n.updated_at}
                        title={formatFullTime(n.updated_at)}
                        className="shrink-0 text-caption text-fg-muted"
                      >
                        {formatTime(n.updated_at)}
                      </time>
                    </span>

                    {snippet && (
                      <span className="line-clamp-2 block text-caption leading-relaxed text-fg-muted">{snippet}</span>
                    )}

                    <span className="flex flex-wrap items-center gap-1 pt-0.5">
                      {checks.total > 0 && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-line/90 px-1.5 py-0.5 text-caption text-fg">
                          <CheckSquare className="h-2.5 w-2.5 text-success" aria-hidden />
                          {checks.done}/{checks.total}
                        </span>
                      )}
                      {n.context?.label && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-accent/10 px-1.5 py-0.5 text-caption text-accent">
                          <FolderGit2 className="h-2.5 w-2.5" aria-hidden />
                          {n.context.label}
                        </span>
                      )}
                      {n.tags.slice(0, 3).map((t) => (
                        <span key={t} className="rounded bg-line/80 px-1.5 py-0.5 text-caption text-fg-muted">
                          #{t}
                        </span>
                      ))}
                      {n.tags.length > 3 && <span className="text-caption text-fg-muted">+{n.tags.length - 3}</span>}
                    </span>
                  </AppLink>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );

  const trashed = Boolean(activeNote?.trashed_at);

  const detailPane = notFound && activeId ? (
    <DetailNotFound what="Note" id={activeId} onBack={() => closeView("note")} />
  ) : !activeNote ? (
    activeId ? (
      <ListSkeleton label="Loading note…" />
    ) : (
      <EmptyState
        title="Select a note or create a new one"
        body={
          <>
            Press <kbd className="rounded border border-line px-1.5 text-hint">⌘J</kbd> from any page to capture instantly.
          </>
        }
        action={
          <button type="button" onClick={() => void handleCreateBlank()} className={BTN_PRIMARY}>
            <Plus className="h-3.5 w-3.5" aria-hidden /> New Quick Note
          </button>
        }
      />
    )
  ) : (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
        <span className="text-caption text-fg-muted" aria-live="polite">
          {saveState === "saving" ? (
            "Saving…"
          ) : saveState === "saved" ? (
            "Saved"
          ) : saveState === "error" ? (
            "Save failed"
          ) : (
            <>
              Updated <Time value={activeNote.updated_at} />
            </>
          )}
        </span>

        <div className="flex flex-wrap items-center gap-1">
          {trashed ? (
            <>
              <button type="button" onClick={() => void handleRestoreNote(activeNote)} className={BTN}>
                <RotateCcw className="h-3.5 w-3.5" aria-hidden /> Restore
              </button>
              <button
                type="button"
                onClick={() => void handlePurgeNote(activeNote)}
                className="hit-target inline-flex items-center justify-center gap-1 rounded-lg border border-danger/40 bg-danger/10 px-3 text-body font-medium text-danger hover:bg-danger/20"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden /> Delete forever
              </button>
            </>
          ) : (
            <>
              <div role="group" aria-label="Accent colour" className="mr-1 flex items-center rounded-lg border border-line bg-raised px-1">
                {COLORS.map((c) => {
                  const active = activeNote.color === c;
                  return (
                    <button
                      key={c}
                      type="button"
                      aria-label={`Accent: ${NOTE_COLOR_STYLES[c].label}`}
                      aria-pressed={active}
                      onClick={async () => {
                        await api.updateQuickNote(activeNote.id, { color: c });
                        await invalidateAll();
                      }}
                      className="hit-target inline-flex items-center justify-center"
                    >
                      <span
                        className={`flex h-4 w-4 items-center justify-center rounded-full ${NOTE_COLOR_STYLES[c].dot} ${
                          active ? "ring-2 ring-fg/70" : "opacity-60"
                        }`}
                      >
                        {active && <Check className="h-2.5 w-2.5 text-white" aria-hidden />}
                      </span>
                    </button>
                  );
                })}
              </div>

              <IconButton
                label={activeNote.pinned ? "Unpin" : "Pin to top"}
                aria-pressed={activeNote.pinned}
                onClick={() => void handleTogglePin(activeNote)}
                className={`border ${activeNote.pinned ? "border-warning/40 bg-warning/15 text-warning" : "border-line bg-raised"}`}
              >
                <Pin className="h-3.5 w-3.5" aria-hidden />
              </IconButton>

              <IconButton
                label={activeNote.archived ? "Unarchive" : "Archive"}
                onClick={() => void handleToggleArchive(activeNote)}
                className="border border-line bg-raised"
              >
                {activeNote.archived ? (
                  <ArchiveRestore className="h-3.5 w-3.5" aria-hidden />
                ) : (
                  <Archive className="h-3.5 w-3.5" aria-hidden />
                )}
              </IconButton>

              <IconButton
                label="Move to Trash"
                tone="danger"
                onClick={() => void handleTrashNote(activeNote)}
                className="border border-line bg-raised"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
              </IconButton>
            </>
          )}
        </div>
      </div>

            {!activeNote.trashed_at && (
              <div className="flex flex-wrap items-center gap-1.5 border-b border-line bg-raised px-4 py-2">
                <span className="text-caption font-semibold uppercase tracking-wider text-fg-muted mr-1">
                  Promote:
                </span>
                <button
                  type="button"
                  onClick={() => void handlePromoteToTask(activeNote)}
                  className="hit-target inline-flex items-center gap-1 rounded-md border border-line bg-raised px-2 py-1 text-caption text-fg hover:border-accent/50 hover:text-accent"
                >
                  <CheckSquare className="h-3 w-3 text-success" /> Task
                </button>
                <button
                  type="button"
                  disabled={exporting}
                  onClick={() => void handleExportObsidian(activeNote)}
                  className="hit-target inline-flex items-center gap-1 rounded-md border border-line bg-raised px-2 py-1 text-caption text-fg hover:border-accent/50 hover:text-accent disabled:opacity-50"
                >
                  <FileOutput className="h-3 w-3 text-warning" />{" "}
                  {exporting ? "Exporting…" : "Obsidian"}
                </button>
                <button
                  type="button"
                  onClick={() => handleSendToFrontdoor(activeNote)}
                  className="hit-target inline-flex items-center gap-1 rounded-md border border-line bg-raised px-2 py-1 text-caption text-fg hover:border-accent/50 hover:text-accent"
                >
                  <Bot className="h-3 w-3 text-accent" /> Ask AI
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyMarkdown(activeNote)}
                  className="hit-target inline-flex items-center gap-1 rounded-md border border-line bg-raised px-2 py-1 text-caption text-fg hover:border-line"
                >
                  <Copy className="h-3 w-3 text-fg-muted" /> Copy MD
                </button>
              </div>
            )}

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        <input
          type="text"
          aria-label="Note title"
          value={editTitle}
          disabled={trashed}
          onChange={(e) => {
            setEditTitle(e.target.value);
            scheduleAutosave(activeNote.id, e.target.value, editBody, editManualTags);
          }}
          placeholder="Note title…"
          className="hit-target w-full bg-transparent text-lg font-bold tracking-tight text-fg placeholder-fg-muted outline-none disabled:opacity-60"
        />

              {/* Context + Promotions + Tags Strip */}
              <div className="flex flex-wrap items-center gap-1.5">
                {activeNote.context?.label && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-accent/30 bg-accent/10 px-2.5 py-0.5 text-caption text-accent">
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
                    {!trashed && (
                      <button
                        type="button"
                        onClick={async () => {
                          await api.updateQuickNote(activeNote.id, { context: null });
                          await invalidateAll();
                        }}
                        className="ml-0.5 text-accent hover:text-accent"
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
                    className="inline-flex items-center gap-1 rounded-full border border-success/30 bg-success/10 px-2.5 py-0.5 text-caption text-success"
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

                {activeNote.promotions.length > 0 && !activeNote.archived && !trashed && (
                  <button
                    type="button"
                    onClick={() => void handleToggleArchive(activeNote, "Archived promoted note")}
                    className="inline-flex items-center gap-1 rounded-full border border-line bg-raised px-2 py-0.5 text-caption text-fg hover:border-fg-muted"
                  >
                    <Archive className="h-2.5 w-2.5" /> Archive note
                  </button>
                )}

                {activeNote.tags.map((t) => {
                  const isManual = editManualTags.includes(t);
                  return (
                    <span
                      key={t}
                      className="inline-flex items-center gap-1 rounded-full border border-line bg-raised px-2 py-0.5 text-caption text-fg"
                    >
                      <button
                        type="button"
                        onClick={() => setTagFilter(tagFilter === t ? "" : t)}
                        className="hover:text-accent"
                      >
                        #{t}
                      </button>
                      {isManual && !trashed && (
                        <IconButton label={`Remove tag ${t}`} onClick={() => removeManualTag(t)} className="-my-1 -mr-1.5">
                          <X className="h-3 w-3" aria-hidden />
                        </IconButton>
                      )}
                    </span>
                  );
                })}

                {!trashed && (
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
                    className="hit-target w-20 rounded-full border border-dashed border-line bg-transparent px-2 py-0.5 text-caption text-fg placeholder-fg-muted outline-none focus:border-accent"
                  />
                )}
              </div>

        {trashed ? (
          <div className="min-h-[22rem] p-1">
            <QuickNoteMarkdown content={editBody} onLinkClick={onDeepLink} />
          </div>
        ) : (
          <QuickNoteEditor
            value={editBody}
            onChange={(next) => {
              setEditBody(next);
              scheduleAutosave(activeNote.id, editTitle, next, editManualTags);
            }}
            noteId={activeNote.id}
            mode={editorMode}
            onModeChange={handleModeChange}
            showModeSwitcher
            minHeightClass="min-h-[22rem]"
            availableTags={availableTags}
            onToggleCheckbox={handleToggleCheckbox}
            onLinkClick={onDeepLink}
          />
        )}
      </div>
    </div>
  );

  return (
    <div className="relative h-full w-full overflow-hidden bg-surface">
      <ListDetail
        list={listPane}
        detail={detailPane}
        hasSelection={Boolean(activeId)}
        onBack={() => closeView("note")}
        listLabel="notes"
        listWidth={384}
      />
    </div>
  );
}
