import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  FolderGit2,
  Pin,
  Plus,
  StickyNote,
  WifiOff,
  X,
} from "lucide-react";
import { api } from "../../api";
import type { QuickNote, QuickNoteColor, QuickNoteContext } from "../../types";
import {
  clearCaptureDraft,
  enqueueOfflineNote,
  formatRelativeTime,
  loadCaptureDraft,
  NOTE_COLOR_STYLES,
  saveCaptureDraft,
  type OpenQuickCaptureDetail,
} from "../../lib/quickNoteDraft";
import { QuickNoteEditor } from "./QuickNoteEditor";

interface QuickCaptureModalProps {
  open: boolean;
  initialDetail?: OpenQuickCaptureDetail;
  currentContext: QuickNoteContext | null;
  onClose: () => void;
  onOpenFullView: (noteId?: string) => void;
  onToast?: (msg: string) => void;
}

const COLORS: QuickNoteColor[] = ["none", "indigo", "amber", "emerald", "rose"];

export function QuickCaptureModal({
  open,
  initialDetail,
  currentContext,
  onClose,
  onOpenFullView,
  onToast,
}: QuickCaptureModalProps) {
  const qc = useQueryClient();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");
  const [color, setColor] = useState<QuickNoteColor>("none");
  const [pinned, setPinned] = useState(false);
  const [context, setContext] = useState<QuickNoteContext | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showRecent, setShowRecent] = useState(true);
  const [appendingId, setAppendingId] = useState<string | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);

  const { data: recentNotes = [] } = useQuery({
    queryKey: ["quick-notes", "recent-strip"],
    queryFn: () => api.listQuickNotes({ view: "all", limit: 5 }),
    enabled: open,
  });

  const { data: meta } = useQuery({
    queryKey: ["quick-notes-meta"],
    queryFn: api.getQuickNotesMeta,
    enabled: open,
  });

  // Restore draft or apply initialDetail whenever modal opens
  useEffect(() => {
    if (!open) return;
    setError(null);
    if (initialDetail && (initialDetail.title || initialDetail.body || initialDetail.tags?.length)) {
      setTitle(initialDetail.title ?? "");
      setBody(initialDetail.body ?? "");
      setTags(initialDetail.tags ?? []);
      setColor("none");
      setPinned(false);
      setContext(initialDetail.context !== undefined ? initialDetail.context : currentContext);
    } else {
      const saved = loadCaptureDraft();
      if (saved) {
        setTitle(saved.title);
        setBody(saved.body);
        setTags(saved.tags);
        setColor(saved.color);
        setPinned(saved.pinned);
      } else {
        setTitle("");
        setBody("");
        setTags([]);
        setColor("none");
        setPinned(false);
      }
      setContext(currentContext);
    }
    requestAnimationFrame(() => bodyRef.current?.focus());
  }, [open, initialDetail]); // eslint-disable-line react-hooks/exhaustive-deps

  // Persist draft on edits while open
  useEffect(() => {
    if (!open) return;
    saveCaptureDraft({ title, body, tags, color, pinned });
  }, [open, title, body, tags, color, pinned]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const canSave = Boolean(title.trim() || body.trim());

  const addTagFromInput = () => {
    const clean = tagInput.trim().replace(/^#+/, "").toLowerCase();
    if (clean && !tags.includes(clean)) {
      setTags((prev) => [...prev, clean]);
    }
    setTagInput("");
  };

  const resetForm = () => {
    setTitle("");
    setBody("");
    setTags([]);
    setTagInput("");
    setColor("none");
    setPinned(false);
    setError(null);
    clearCaptureDraft();
  };

  const handleSave = async (keepOpen: boolean) => {
    if (!canSave || saving) return;
    setSaving(true);
    setError(null);
    const payload = {
      title: title.trim(),
      body,
      tags,
      color,
      pinned,
      context,
    };
    try {
      await api.createQuickNote(payload);
      clearCaptureDraft();
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["quick-notes"] }),
        qc.invalidateQueries({ queryKey: ["quick-notes-meta"] }),
      ]);
      if (keepOpen) {
        resetForm();
        onToast?.("Quick note saved — ready for next");
        requestAnimationFrame(() => bodyRef.current?.focus());
      } else {
        resetForm();
        onToast?.("Quick note saved");
        onClose();
      }
    } catch (err) {
      // Offline / network failure resilience for mobile PWA
      if (err instanceof TypeError || !navigator.onLine) {
        enqueueOfflineNote(payload);
        resetForm();
        onToast?.("Offline — queued locally and will sync when back online");
        if (!keepOpen) onClose();
      } else {
        setError(err instanceof Error ? err.message : "Failed to save note");
      }
    } finally {
      setSaving(false);
    }
  };

  const handleAppendToRecent = async (note: QuickNote) => {
    const text = [title.trim(), body.trim()].filter(Boolean).join("\n");
    if (!text) {
      onClose();
      onOpenFullView(note.id);
      return;
    }
    setAppendingId(note.id);
    setError(null);
    try {
      await api.appendQuickNote(note.id, text);
      clearCaptureDraft();
      resetForm();
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["quick-notes"] }),
        qc.invalidateQueries({ queryKey: ["quick-notes-meta"] }),
      ]);
      onToast?.(`Appended to "${note.title}"`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Append failed");
    } finally {
      setAppendingId(null);
    }
  };

  const availableTags = (meta?.tags ?? []).map((t) => t.tag);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="flex max-h-[92dvh] w-full sm:max-w-2xl flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl border border-zinc-800 bg-zinc-900 shadow-2xl pb-safe sm:pb-0"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-4 py-3">
          <div className="flex items-center gap-2 min-w-0">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-400">
              <StickyNote className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-zinc-100">Quick Note</h2>
                {!navigator.onLine && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                    <WifiOff className="h-2.5 w-2.5" /> Offline queue
                  </span>
                )}
              </div>
              <p className="hidden sm:block text-[11px] text-zinc-500">
                ⌘Enter save · ⇧⌘Enter save &amp; next · Esc keeps draft
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenFullView();
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
            >
              All Notes <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Capture Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void handleSave(e.shiftKey);
                }
              }}
              placeholder="Title (optional — auto-derived from first line)"
              className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-sm font-medium text-zinc-100 placeholder-zinc-600 outline-none focus:border-indigo-500"
            />
            <button
              type="button"
              onClick={() => setPinned((p) => !p)}
              title={pinned ? "Pinned" : "Pin to top"}
              className={`flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
                pinned
                  ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                  : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Pin className="h-3.5 w-3.5" />
            </button>
            <div className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-1.5">
              {COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColor(c)}
                  title={`Accent: ${NOTE_COLOR_STYLES[c].label}`}
                  className={`h-3.5 w-3.5 rounded-full transition-transform ${NOTE_COLOR_STYLES[c].dot} ${
                    color === c ? "scale-125 ring-2 ring-white/70" : "opacity-60 hover:opacity-100"
                  }`}
                />
              ))}
            </div>
          </div>

          <QuickNoteEditor
            value={body}
            onChange={setBody}
            mode="edit"
            showModeSwitcher={false}
            autoFocus
            textareaRef={bodyRef}
            minHeightClass="min-h-[10rem] max-h-[40dvh]"
            availableTags={availableTags}
            onKeyDownExtra={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                void handleSave(e.shiftKey);
              }
            }}
          />

          {/* Context chip + tags row */}
          <div className="flex flex-wrap items-center gap-1.5">
            {context?.label && (
              <span className="inline-flex items-center gap-1 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-0.5 text-[11px] text-indigo-300">
                <FolderGit2 className="h-3 w-3" />
                {context.label}
                <button
                  type="button"
                  onClick={() => setContext(null)}
                  className="ml-0.5 text-indigo-400 hover:text-indigo-200"
                  title="Detach context"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
            {tags.map((t) => (
              <span
                key={t}
                className="inline-flex items-center gap-1 rounded-full border border-zinc-700 bg-zinc-800 px-2 py-0.5 text-[11px] text-zinc-200"
              >
                #{t}
                <button
                  type="button"
                  onClick={() => setTags((prev) => prev.filter((x) => x !== t))}
                  className="text-zinc-400 hover:text-zinc-100"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </span>
            ))}
            <input
              type="text"
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === ",") {
                  e.preventDefault();
                  addTagFromInput();
                }
              }}
              onBlur={addTagFromInput}
              placeholder="+ tag"
              className="w-24 rounded-full border border-dashed border-zinc-700 bg-transparent px-2.5 py-0.5 text-[11px] text-zinc-200 placeholder-zinc-500 outline-none focus:border-indigo-500"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          {/* Collapsible Recent / Pinned strip */}
          {recentNotes.length > 0 && (
            <div className="rounded-xl border border-zinc-800 bg-zinc-950/70">
              <button
                type="button"
                onClick={() => setShowRecent((v) => !v)}
                className="flex w-full items-center justify-between px-3 py-2 text-[11px] font-medium text-zinc-400 hover:text-zinc-200"
              >
                <span>Recent &amp; Pinned ({recentNotes.length}) — click to open or append</span>
                {showRecent ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>
              {showRecent && (
                <div className="divide-y divide-zinc-800/80 border-t border-zinc-800/80">
                  {recentNotes.map((n) => (
                    <div
                      key={n.id}
                      className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs hover:bg-zinc-900/70"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenFullView(n.id);
                        }}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        {n.pinned && <Pin className="h-3 w-3 shrink-0 text-amber-400" />}
                        <span className="truncate font-medium text-zinc-200">{n.title}</span>
                        <span className="shrink-0 text-[10px] text-zinc-500">
                          {formatRelativeTime(n.updated_at)}
                        </span>
                      </button>
                      {canSave && (
                        <button
                          type="button"
                          disabled={appendingId === n.id}
                          onClick={() => void handleAppendToRecent(n)}
                          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[11px] text-indigo-300 hover:border-indigo-500 hover:bg-indigo-500/10 disabled:opacity-50"
                        >
                          <Plus className="h-3 w-3" />
                          {appendingId === n.id ? "Appending…" : "Append"}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 border-t border-zinc-800 bg-zinc-900/95 px-4 py-3">
          <button
            type="button"
            onClick={resetForm}
            disabled={!canSave && tags.length === 0}
            className="text-xs text-zinc-500 hover:text-zinc-300 disabled:opacity-30"
          >
            Clear draft
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!canSave || saving}
              onClick={() => void handleSave(true)}
              className="hidden sm:inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-40"
            >
              Save &amp; Next
            </button>
            <button
              type="button"
              disabled={!canSave || saving}
              onClick={() => void handleSave(false)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 sm:py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
            >
              {saving ? "Saving…" : "Save Note"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
