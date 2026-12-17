import {
  Activity,
  Bot,
  Brain,
  CheckSquare,
  FileText,
  FolderGit2,
  GitPullRequest,
  Hammer,
  Home,
  Mail,
  MessageSquare,
  Route,
  Settings,
  Sparkles,
  StickyNote,
  type LucideIcon,
} from "lucide-react";
import type { TabId } from "./urlState";

export interface NavItem {
  id: TabId;
  /** The section's name in the sidebar, the palette and the page title. */
  label: string;
  /** Shorter name for the phone bottom nav. */
  shortLabel?: string;
  icon: LucideIcon;
  /** One line for the command palette. */
  description: string;
  /** Default "g x" chord that jumps here (lib/shortcuts/registry.ts; rebindable in Settings). */
  chord: string;
}

/** Every section, in sidebar order: one source for the sidebar, rail, sheet and palette (G-11). */
export const NAV_ITEMS: readonly NavItem[] = [
  { id: "home", label: "Home", icon: Home, description: "Pinned actions & active overview", chord: "g h" },
  { id: "ask", label: "Ask", icon: Bot, description: "Chat with Workbench about your projects", chord: "g a" },
  { id: "flows", label: "Flows", icon: Route, description: "Blubird playbook flows, step by step", chord: "g f" },
  { id: "projects", label: "Projects & Issues", shortLabel: "Projects", icon: FolderGit2, description: "Browse issues, batch dispatch & git (status, branches, commit, stash)", chord: "g i" },
  { id: "runs", label: "Runs & Terminal", shortLabel: "Runs", icon: Activity, description: "Live runs, coordinator monitor & PTY", chord: "g r" },
  { id: "skills", label: "Skills Catalog", icon: Sparkles, description: "All blubird, workflow & vibexp skills", chord: "g k" },
  { id: "slack", label: "Slack", icon: MessageSquare, description: "Send Good Morning, Leaving, Release Note", chord: "g s" },
  { id: "mail", label: "Mail", icon: Mail, description: "Email templates: fill in, preview and send from Apple Mail", chord: "g l" },
  { id: "pr-review", label: "PR Review", icon: GitPullRequest, description: "Manual diff review, inline comments & approve", chord: "g p" },
  { id: "quick-notes", label: "Quick Notes", icon: StickyNote, description: "Scratchpad inbox, search, pin & promote", chord: "g q" },
  { id: "notes", label: "Notes & Meetings", icon: FileText, description: "Obsidian inline review & Meeting Manager", chord: "g n" },
  { id: "tasks", label: "Tasks", icon: CheckSquare, description: "tsk board: blocks, reviews, dispatch", chord: "g t" },
  { id: "vibexp", label: "VibeXP", icon: Brain, description: "Team knowledge: memories, artifacts, blueprints, feed", chord: "g v" },
  { id: "make", label: "Make", icon: Hammer, description: "Run Makefile targets: make restart, build, test…", chord: "g m" },
  { id: "settings", label: "Settings", icon: Settings, description: "Scan roots, Obsidian vault & CLI health", chord: "g ," },
];

/** Sections in the phone bottom nav; the rest are in the More sheet. */
export const BOTTOM_TABS: readonly TabId[] = ["home", "projects", "runs", "tasks"];

export function navItem(id: TabId): NavItem {
  return NAV_ITEMS.find((n) => n.id === id) ?? NAV_ITEMS[0];
}
