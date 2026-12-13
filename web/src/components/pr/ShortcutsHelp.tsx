// @ui-tokens
import { Dialog } from "../ui/Dialog";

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
    <Dialog open onClose={onClose} label="Keyboard shortcuts">
      <dl className="space-y-1.5 px-4 py-4 text-body">
        {SHORTCUTS.map((s) => (
          <div key={s.keys} className="flex items-center justify-between gap-3">
            <dt className="text-fg-muted">{s.what}</dt>
            <dd>
              <kbd className="rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-hint text-fg">{s.keys}</kbd>
            </dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}
