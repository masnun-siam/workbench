import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Pin, Plus, StickyNote } from "lucide-react";
import { api } from "../../api";
import {
  formatRelativeTime,
  NOTE_COLOR_STYLES,
  openQuickCapture,
} from "../../lib/quickNoteDraft";
import { QuickNoteMarkdown } from "./QuickNoteMarkdown";

interface QuickNotesHomeWidgetProps {
  onOpenNote: (noteId?: string) => void;
}

export function QuickNotesHomeWidget({ onOpenNote }: QuickNotesHomeWidgetProps) {
  const qc = useQueryClient();
  const { data: notes = [] } = useQuery({
    queryKey: ["quick-notes", "home-widget"],
    queryFn: () => api.listQuickNotes({ view: "all", limit: 4 }),
  });

  const handleToggleCheckbox = async (noteId: string, index: number) => {
    await api.toggleQuickNoteCheckbox(noteId, index);
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["quick-notes"] }),
      qc.invalidateQueries({ queryKey: ["quick-notes-meta"] }),
    ]);
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
          <StickyNote className="h-3.5 w-3.5 text-indigo-400" /> Quick Notes
        </h2>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => openQuickCapture()}
            className="inline-flex items-center gap-1 rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2 py-1 text-[11px] font-medium text-indigo-300 hover:bg-indigo-500/20"
          >
            <Plus className="h-3 w-3" /> Capture <kbd className="hidden sm:inline text-[9px] text-indigo-400/80">⌘J</kbd>
          </button>
          <button
            type="button"
            onClick={() => onOpenNote()}
            className="inline-flex min-h-8 items-center text-xs text-indigo-400 hover:text-indigo-300"
          >
            View all
          </button>
        </div>
      </div>

      {notes.length === 0 ? (
        <button
          type="button"
          onClick={() => openQuickCapture()}
          className="flex w-full items-center justify-between rounded-xl border border-dashed border-zinc-800 bg-zinc-900/40 p-4 text-left hover:border-indigo-500/40 hover:bg-zinc-900/70 transition-colors"
        >
          <div>
            <p className="text-xs font-medium text-zinc-300">Capture your first quick note</p>
            <p className="mt-0.5 text-[11px] text-zinc-500">
              Press ⌘J from anywhere to jot thoughts, checklists, or screenshots.
            </p>
          </div>
          <ArrowRight className="h-4 w-4 shrink-0 text-zinc-500" />
        </button>
      ) : (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {notes.map((n) => {
            const colorStyle = NOTE_COLOR_STYLES[n.color] ?? NOTE_COLOR_STYLES.none;
            const previewLines = n.body.split("\n").slice(0, 4).join("\n");
            return (
              <div
                key={n.id}
                onClick={() => onOpenNote(n.id)}
                className={`cursor-pointer rounded-xl border border-zinc-800 border-l-2 ${colorStyle.border} bg-zinc-900/60 p-3 hover:border-zinc-700 hover:bg-zinc-900 transition-colors space-y-1.5`}
              >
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
                {previewLines.trim() && (
                  <div className="max-h-24 overflow-hidden text-xs">
                    <QuickNoteMarkdown
                      content={previewLines}
                      compact
                      onToggleCheckbox={(idx) => void handleToggleCheckbox(n.id, idx)}
                    />
                  </div>
                )}
                {n.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {n.tags.slice(0, 3).map((t) => (
                      <span
                        key={t}
                        className="rounded bg-zinc-800/80 px-1.5 py-0.5 text-[10px] text-zinc-400"
                      >
                        #{t}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
