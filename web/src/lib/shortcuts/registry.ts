import { NAV_ITEMS } from "../navItems";

/**
 * Where a binding is live, most specific first. When two enabled bindings match the
 * same key, the one in the earlier scope wins (an open drawer's j/k beat the list's).
 */
export const SCOPES = ["panel", "drawer", "page", "list", "dock", "global"] as const;
export type Scope = (typeof SCOPES)[number];

export interface ShortcutDef {
  id: string;
  /** Heading in the help dialog and the Settings card. */
  group: string;
  description: string;
  defaultKeys: string[];
  scope: Scope;
  /** Fire while typing in a text field. Defaults to true for ⌘/Ctrl combos, false otherwise. */
  allowInInput?: boolean;
  /** Fire while a modal dialog is open. Defaults to true for ⌘/Ctrl combos, false otherwise. */
  allowInDialog?: boolean;
  /** Fixed keys that the Settings card shows but cannot rebind. */
  fixed?: boolean;
}

const def = (d: ShortcutDef) => d;

const GLOBAL: ShortcutDef[] = [
  def({ id: "quickprompt.open", group: "Anywhere", description: "Ask an agent or run a skill", defaultKeys: ["mod+/"], scope: "global" }),
  def({ id: "frontdoor.toggle", group: "Anywhere", description: "Open or close Ask Workbench", defaultKeys: ["mod+k"], scope: "global" }),
  def({ id: "palette.toggle", group: "Anywhere", description: "Command palette", defaultKeys: ["shift+mod+k"], scope: "global" }),
  def({ id: "project.switch", group: "Anywhere", description: "Switch project", defaultKeys: ["mod+p"], scope: "global" }),
  def({ id: "quicknote.capture", group: "Anywhere", description: "Quick note", defaultKeys: ["mod+j"], scope: "global" }),
  def({ id: "help.toggle", group: "Anywhere", description: "Keyboard shortcuts help", defaultKeys: ["?", "shift+mod+/"], scope: "global", allowInDialog: true }),
];

/** Extra default keys: ⌘, is Settings in every Mac app. */
const NAV_EXTRA_KEYS: Partial<Record<string, string[]>> = { settings: ["mod+,"] };

const NAV: ShortcutDef[] = NAV_ITEMS.map((n) =>
  def({ id: `nav.${n.id}`, group: "Go to", description: n.label, defaultKeys: [n.chord, ...(NAV_EXTRA_KEYS[n.id] ?? [])], scope: "global" }),
);

const DOCK: ShortcutDef[] = [
  def({ id: "dock.toggle", group: "Bottom dock & terminal", description: "Expand or collapse the dock", defaultKeys: ["mod+`"], scope: "dock" }),
  def({ id: "dock.focus", group: "Bottom dock & terminal", description: "Focus the dock terminal", defaultKeys: ["shift+mod+`"], scope: "dock" }),
  def({ id: "dock.leave", group: "Bottom dock & terminal", description: "Leave the terminal (back to the page)", defaultKeys: ["shift+mod+e"], scope: "dock" }),
  def({ id: "dock.prevTab", group: "Bottom dock & terminal", description: "Previous dock tab", defaultKeys: ["alt+["], scope: "dock", allowInInput: true }),
  def({ id: "dock.nextTab", group: "Bottom dock & terminal", description: "Next dock tab", defaultKeys: ["alt+]"], scope: "dock", allowInInput: true }),
  def({
    id: "dock.tabByNumber",
    group: "Bottom dock & terminal",
    description: "Dock tab 1–9",
    defaultKeys: ["alt+1", "alt+2", "alt+3", "alt+4", "alt+5", "alt+6", "alt+7", "alt+8", "alt+9"],
    scope: "dock",
    allowInInput: true,
    fixed: true,
  }),
  def({ id: "dock.close", group: "Bottom dock & terminal", description: "Close the active dock tab", defaultKeys: ["alt+w"], scope: "dock", allowInInput: true }),
];

const LIST: ShortcutDef[] = [
  def({ id: "list.next", group: "Lists (every page)", description: "Next item", defaultKeys: ["j", "down"], scope: "list" }),
  def({ id: "list.prev", group: "Lists (every page)", description: "Previous item", defaultKeys: ["k", "up"], scope: "list" }),
  def({ id: "list.first", group: "Lists (every page)", description: "First item", defaultKeys: ["g g"], scope: "list" }),
  def({ id: "list.last", group: "Lists (every page)", description: "Last item", defaultKeys: ["G"], scope: "list" }),
  def({ id: "list.open", group: "Lists (every page)", description: "Open the selected item", defaultKeys: ["enter", "o"], scope: "list" }),
  def({ id: "list.search", group: "Lists (every page)", description: "Focus search / filter", defaultKeys: ["/"], scope: "list" }),
  def({ id: "list.back", group: "Lists (every page)", description: "Leave search, then clear the selection", defaultKeys: ["escape"], scope: "list", allowInInput: true }),
];

const PANEL: ShortcutDef[] = [
  def({ id: "ask.newChat", group: "Ask Workbench panel (focus in the panel)", description: "New chat", defaultKeys: ["shift+mod+o"], scope: "panel" }),
  def({ id: "ask.history", group: "Ask Workbench panel (focus in the panel)", description: "Chat history", defaultKeys: ["shift+mod+j"], scope: "panel" }),
  def({ id: "ask.older", group: "Ask Workbench panel (focus in the panel)", description: "Older chat", defaultKeys: ["mod+["], scope: "panel" }),
  def({ id: "ask.newer", group: "Ask Workbench panel (focus in the panel)", description: "Newer chat", defaultKeys: ["mod+]"], scope: "panel" }),
  def({ id: "ask.focusInput", group: "Ask Workbench panel (focus in the panel)", description: "Focus the message box", defaultKeys: ["/"], scope: "panel" }),
];

const PR = "PR Review";
const PAGES: ShortcutDef[] = [
  def({ id: "pr.tabOverview", group: PR, description: "Overview tab", defaultKeys: ["1"], scope: "page" }),
  def({ id: "pr.tabFiles", group: PR, description: "Files tab", defaultKeys: ["2"], scope: "page" }),
  def({ id: "pr.tabAgents", group: PR, description: "Agents tab", defaultKeys: ["3"], scope: "page" }),
  def({ id: "pr.prevPr", group: PR, description: "Previous PR in the list", defaultKeys: ["["], scope: "page" }),
  def({ id: "pr.nextPr", group: PR, description: "Next PR in the list", defaultKeys: ["]"], scope: "page" }),
  def({ id: "pr.search", group: PR, description: "Search PRs", defaultKeys: ["/"], scope: "page" }),
  def({ id: "pr.nextFile", group: PR, description: "Next file", defaultKeys: ["j"], scope: "page" }),
  def({ id: "pr.prevFile", group: PR, description: "Previous file", defaultKeys: ["k"], scope: "page" }),
  def({ id: "pr.nextThread", group: PR, description: "Next comment thread", defaultKeys: ["n"], scope: "page" }),
  def({ id: "pr.prevThread", group: PR, description: "Previous comment thread", defaultKeys: ["p"], scope: "page" }),
  def({ id: "pr.toggleViewed", group: PR, description: "Toggle file viewed", defaultKeys: ["v"], scope: "page" }),
  def({ id: "pr.toggleSplit", group: PR, description: "Toggle split / unified diff", defaultKeys: ["s"], scope: "page" }),
  def({ id: "pr.toggleWhitespace", group: PR, description: "Toggle hide whitespace", defaultKeys: ["w"], scope: "page" }),
  def({ id: "pr.review", group: PR, description: "Open the review popover", defaultKeys: ["r"], scope: "page" }),
  // Was plain "g"; "g" now starts the go-to chords.
  def({ id: "pr.agentMenu", group: PR, description: "Open the Run agent menu", defaultKeys: ["a"], scope: "page" }),
  def({ id: "pr.help", group: PR, description: "PR Review shortcuts", defaultKeys: ["?"], scope: "page", allowInDialog: true }),

  def({ id: "quicknotes.new", group: "Quick Notes", description: "New note", defaultKeys: ["n"], scope: "page" }),

  def({ id: "issue.next", group: "Issue drawer", description: "Next issue", defaultKeys: ["j"], scope: "drawer", allowInDialog: true }),
  def({ id: "issue.prev", group: "Issue drawer", description: "Previous issue", defaultKeys: ["k"], scope: "drawer", allowInDialog: true }),

  def({ id: "runs.stop", group: "Runs", description: "Stop the selected run", defaultKeys: ["x"], scope: "page" }),
  def({ id: "runs.terminal", group: "Runs", description: "Open the selected run in the terminal", defaultKeys: ["t"], scope: "page" }),
  def({ id: "runs.pin", group: "Runs", description: "Pin or unpin the selected run", defaultKeys: ["p"], scope: "page" }),

  def({ id: "tasks.edit", group: "Tasks", description: "Edit the selected task", defaultKeys: ["e"], scope: "page" }),

  def({ id: "settings.save", group: "Settings", description: "Save settings", defaultKeys: ["mod+s"], scope: "page" }),
];

export const SHORTCUTS: readonly ShortcutDef[] = [...GLOBAL, ...NAV, ...DOCK, ...LIST, ...PANEL, ...PAGES];

const BY_ID = new Map(SHORTCUTS.map((s) => [s.id, s]));

export function shortcutDef(id: string): ShortcutDef {
  const d = BY_ID.get(id);
  if (!d) throw new Error(`Unknown shortcut id: ${id}`);
  return d;
}

/** Group headings in display order. */
export function shortcutGroups(): { group: string; items: ShortcutDef[] }[] {
  const out: { group: string; items: ShortcutDef[] }[] = [];
  for (const s of SHORTCUTS) {
    let g = out.find((x) => x.group === s.group);
    if (!g) out.push((g = { group: s.group, items: [] }));
    g.items.push(s);
  }
  return out;
}
