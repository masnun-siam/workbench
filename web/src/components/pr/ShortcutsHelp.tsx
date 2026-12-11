import { X } from "lucide-react";

export const SHORTCUTS: { keys: string; what: string }[] = [
  { keys: "1 / 2 / 3", what: "Overview / Files / Agents tab" },
  { keys: "[ / ]", what: "Previous / next PR in the list" },
  { keys: "/", what: "Search PRs" },
  { keys: "j / k", what: "Next / previous file" },
  { keys: "n / p", what: "Next / previous comment thread" },
  { keys: "v", what: "Toggle file viewed" },
  { keys: "s", what: "Toggle split / unified diff" },
  { keys: "w", what: "Toggle hide whitespace" },
  { keys: "r", what: "Open the review popover" },
  { keys: "g", what: "Open the Run agent menu" },
  { keys: "⌘/Ctrl + Enter", what: "Add comment / submit review" },
  { keys: "?", what: "Show this help" },
];

export function ShortcutsHelp({ onClose }: { onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-title"
        className="w-full max-w-sm rounded-2xl border border-zinc-800 bg-zinc-950 p-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 id="shortcuts-title" className="text-sm font-semibold text-zinc-100">
            Keyboard shortcuts
          </h2>
          <button onClick={onClose} className="p-1 text-zinc-500 hover:text-zinc-200" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
        <dl className="space-y-1.5 text-xs">
          {SHORTCUTS.map((s) => (
            <div key={s.keys} className="flex items-center justify-between gap-3">
              <dt className="text-zinc-400">{s.what}</dt>
              <dd>
                <kbd className="rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-200">{s.keys}</kbd>
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
