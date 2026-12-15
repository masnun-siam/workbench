import {
  Activity,
  Bot,
  Brain,
  CheckSquare,
  FileText,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  Hammer,
  Home,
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
}

/** Every section, in sidebar order: one source for the sidebar, rail, sheet and palette (G-11). */
export const NAV_ITEMS: readonly NavItem[] = [
  { id: "home", label: "Home", icon: Home, description: "Pinned actions & active overview" },
  { id: "ask", label: "Ask", icon: Bot, description: "Chat with Workbench about your projects" },
  { id: "flows", label: "Flows", icon: Route, description: "Blubird playbook flows, step by step" },
  { id: "projects", label: "Projects & Issues", shortLabel: "Projects", icon: FolderGit2, description: "Browse issues & batch dispatch" },
  { id: "runs", label: "Runs & Terminal", shortLabel: "Runs", icon: Activity, description: "Live runs, coordinator monitor & PTY" },
  { id: "skills", label: "Skills Catalog", icon: Sparkles, description: "All blubird, workflow & vibexp skills" },
  { id: "slack", label: "Slack", icon: MessageSquare, description: "Send Good Morning, Leaving, Release Note" },
  { id: "pr-review", label: "PR Review", icon: GitPullRequest, description: "Manual diff review, inline comments & approve" },
  { id: "git", label: "Git", icon: GitBranch, description: "Status, branches, switch, merge, commit, stash — no terminal" },
  { id: "quick-notes", label: "Quick Notes", icon: StickyNote, description: "Scratchpad inbox, search, pin & promote" },
  { id: "notes", label: "Notes & Meetings", icon: FileText, description: "Obsidian inline review & Meeting Manager" },
  { id: "tasks", label: "Tasks", icon: CheckSquare, description: "tsk board: blocks, reviews, dispatch" },
  { id: "vibexp", label: "VibeXP", icon: Brain, description: "Team knowledge: memories, artifacts, blueprints, feed" },
  { id: "make", label: "Make", icon: Hammer, description: "Run Makefile targets: make restart, build, test…" },
  { id: "settings", label: "Settings", icon: Settings, description: "Scan roots, Obsidian vault & CLI health" },
];

/** Sections in the phone bottom nav; the rest are in the More sheet. */
export const BOTTOM_TABS: readonly TabId[] = ["home", "projects", "runs", "tasks"];

export function navItem(id: TabId): NavItem {
  return NAV_ITEMS.find((n) => n.id === id) ?? NAV_ITEMS[0];
}
