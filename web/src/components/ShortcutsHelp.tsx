// @ui-tokens
import { Dialog } from "./ui/Dialog";
import { Kbd, ShortcutKeys } from "./ui/Kbd";
import { AppLink } from "./ui/AppLink";
import { shortcutGroups } from "../lib/shortcuts";
import { useTab, type TabId } from "../lib/urlState";

/** The registry group for each page's own keys, shown first while on that page. */
const PAGE_GROUP: Partial<Record<TabId, string>> = {
  "pr-review": "PR Review",
  "quick-notes": "Quick Notes",
  runs: "Runs",
  tasks: "Tasks",
  settings: "Settings",
  projects: "Issue drawer",
};

/** Built from lib/shortcuts/registry.ts, so rebinding in Settings shows here at once. */
export function ShortcutsHelp({ open, onClose }: { open: boolean; onClose: () => void }) {
  const tab = useTab();
  const groups = shortcutGroups();
  const here = PAGE_GROUP[tab];
  const ordered = here ? [...groups.filter((g) => g.group === here), ...groups.filter((g) => g.group !== here)] : groups;
  return (
    <Dialog open={open} onClose={onClose} label="Keyboard shortcuts" variant="modal">
      <div className="space-y-4 px-4 py-3">
        {ordered.map((g) => (
          <section key={g.group} aria-label={g.group}>
            <h3 className="mb-1.5 text-body font-semibold text-fg">
              {g.group}
              {g.group === here && <span className="ml-2 text-caption font-normal text-fg-muted">this page</span>}
            </h3>
            <dl className="space-y-1.5">
              {g.items.map((i) => (
                <div key={i.id} className="flex items-center justify-between gap-3 text-body">
                  <dt className="min-w-0 text-fg">{i.description}</dt>
                  <dd className="shrink-0">
                    <ShortcutKeys id={i.id} />
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        <div className="flex items-center justify-between gap-3 text-body">
          <span className="text-fg">Close the top-most dialog</span>
          <Kbd binding="escape" />
        </div>
        <p className="text-caption text-fg-muted">
          On Windows and Linux, use Ctrl in place of ⌘.{" "}
          <AppLink tab="settings" params={{ section: "keyboard" }} onClick={onClose} className="text-accent underline">
            Change shortcuts
          </AppLink>
        </p>
      </div>
    </Dialog>
  );
}
