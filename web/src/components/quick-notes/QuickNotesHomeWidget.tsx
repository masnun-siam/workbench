// @ui-tokens
import { Tooltip } from "../ui/Tooltip";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Pin, Plus, StickyNote } from "lucide-react";
import { api } from "../../api";
import { NOTE_COLOR_STYLES, openQuickCapture } from "../../lib/quickNoteDraft";
import { formatFullTime, formatTime } from "../../lib/format";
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
        <h2 className="flex items-center gap-2 text-body font-semibold text-fg">
          <StickyNote className="h-3.5 w-3.5 text-accent" aria-hidden /> Quick notes
        </h2>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => openQuickCapture()}
            className="hit-target inline-flex items-center gap-1 rounded-md border border-accent/30 bg-accent/10 px-2 py-1 text-caption font-medium text-accent hover:bg-accent/20"
          >
            <Plus className="h-3 w-3" aria-hidden /> Capture <kbd className="hidden text-hint text-accent sm:inline">⌘J</kbd>
          </button>
          <button
            type="button"
            onClick={() => onOpenNote()}
            className="hit-target inline-flex items-center text-caption text-accent hover:underline"
          >
            View all
          </button>
        </div>
      </div>

      {notes.length === 0 ? (
        <button
          type="button"
          onClick={() => openQuickCapture()}
          className="flex w-full items-center justify-between rounded-xl border border-dashed border-line bg-raised/40 p-4 text-left hover:border-accent/40 hover:bg-raised transition-colors"
        >
          <div>
            <p className="text-caption font-medium text-fg">Capture your first quick note</p>
            <p className="mt-0.5 text-caption text-fg-muted">
              Press ⌘J from anywhere to jot thoughts, checklists, or screenshots.
            </p>
          </div>
          <ArrowRight className="h-4 w-4 shrink-0 text-fg-muted" aria-hidden />
        </button>
      ) : (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {notes.map((n) => {
            const colorStyle = NOTE_COLOR_STYLES[n.color] ?? NOTE_COLOR_STYLES.none;
            const previewLines = n.body.split("\n").slice(0, 4).join("\n");
            return (
              <div
                key={n.id}
                className={`relative rounded-xl border border-line border-l-2 ${colorStyle.border} bg-raised p-3 transition-colors hover:bg-line/40 space-y-1.5`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {n.pinned && <Pin className="h-3 w-3 shrink-0 text-warning" aria-label="Pinned" />}
                    <button
                      type="button"
                      onClick={() => onOpenNote(n.id)}
                      className="hit-target truncate text-left text-caption font-semibold text-fg after:absolute after:inset-0 after:content-['']"
                    >
                      {n.title}
                    </button>
                  </div>
                  <Tooltip content={formatFullTime(n.updated_at)}>
                    <time dateTime={n.updated_at} className="shrink-0 text-caption text-fg-muted">
                      {formatTime(n.updated_at)}
                    </time>
                  </Tooltip>
                </div>
                {previewLines.trim() && (
                  <div className="pointer-events-none max-h-24 overflow-hidden text-caption [&_input]:pointer-events-auto [&_input]:relative [&_input]:z-10">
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
                        className="rounded bg-line px-1.5 py-0.5 text-caption text-fg-muted"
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
