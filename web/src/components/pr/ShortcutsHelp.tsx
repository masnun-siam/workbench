// @ui-tokens
import { Dialog } from "../ui/Dialog";
import { Kbd, ShortcutKeys } from "../ui/Kbd";
import { SHORTCUTS } from "../../lib/shortcuts";

const PR_SHORTCUTS = SHORTCUTS.filter((s) => s.group === "PR Review");

export function ShortcutsHelp({ onClose }: { onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} label="Keyboard shortcuts">
      <dl className="space-y-1.5 px-4 py-4 text-body">
        {PR_SHORTCUTS.map((s) => (
          <div key={s.id} className="flex items-center justify-between gap-3">
            <dt className="text-fg-muted">{s.description}</dt>
            <dd>
              <ShortcutKeys id={s.id} />
            </dd>
          </div>
        ))}
        <div className="flex items-center justify-between gap-3">
          <dt className="text-fg-muted">Add comment / submit review</dt>
          <dd>
            <Kbd binding="mod+enter" />
          </dd>
        </div>
      </dl>
    </Dialog>
  );
}
