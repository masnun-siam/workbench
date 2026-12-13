// @ui-tokens
import { Dialog } from "./ui/Dialog";

const GROUPS: { title: string; items: { keys: string; what: string }[] }[] = [
  {
    title: "Anywhere",
    items: [
      { keys: "⌘K", what: "Open or close Ask Workbench" },
      { keys: "⇧⌘K", what: "Command palette" },
      { keys: "⌘P", what: "Switch project" },
      { keys: "⌘J", what: "Quick note" },
      { keys: "?", what: "This help (outside text fields)" },
      { keys: "Esc", what: "Close the top-most dialog" },
    ],
  },
  {
    title: "Ask Workbench drawer",
    items: [
      { keys: "⇧⌘O", what: "New chat" },
      { keys: "⇧⌘J", what: "Chat history" },
      { keys: "⌘[  ⌘]", what: "Older / newer chat" },
      { keys: "/", what: "Focus the message box" },
      { keys: "Enter", what: "Send (Shift+Enter for a new line)" },
    ],
  },
];

/** One dialog listing every keyboard shortcut. On Windows and Linux, ⌘ is Ctrl. */
export function ShortcutsHelp({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} label="Keyboard shortcuts" variant="modal">
      <div className="space-y-4 px-4 py-3">
        {GROUPS.map((g) => (
          <section key={g.title} aria-label={g.title}>
            <h3 className="mb-1.5 text-caption font-semibold uppercase tracking-wider text-fg-muted">{g.title}</h3>
            <dl className="space-y-1.5">
              {g.items.map((i) => (
                <div key={i.keys} className="flex items-center justify-between gap-3 text-body">
                  <dt className="min-w-0 text-fg">{i.what}</dt>
                  <dd className="shrink-0">
                    <kbd className="rounded bg-line px-1.5 py-0.5 font-mono text-hint text-fg-muted">{i.keys}</kbd>
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        <p className="text-caption text-fg-muted">On Windows and Linux, use Ctrl in place of ⌘.</p>
      </div>
    </Dialog>
  );
}
