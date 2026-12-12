export const TAB_ALIASES: Record<string, string> = {
  prs: "pr-review",
  pr: "pr-review",
  "pr-review": "pr-review",
  run: "runs",
  runs: "runs",
  project: "projects",
  projects: "projects",
  issues: "projects",
  note: "notes",
  notes: "notes",
  meetings: "notes",
  "quick-notes": "quick-notes",
  "quick-note": "quick-notes",
  scratchpad: "quick-notes",
  task: "tasks",
  tasks: "tasks",
  home: "home",
  flows: "flows",
  skills: "skills",
  slack: "slack",
  vibexp: "vibexp",
  make: "make",
  settings: "settings",
  ask: "ask",
};

export interface DeepLink {
  tab: string;
  run?: string;
  project?: string;
  pr?: string;
  note?: string;
  /** Absolute note path for `?tab=notes&path=<abs path>`. */
  path?: string;
}

/**
 * Parse a Workbench deep link. Accepted shapes (same origin or relative):
 *   `/?tab=runs&run=<id>` / `?tab=pr-review&project=<id>&pr=123`
 *   `/runs/<id>`, `/pr-review/123`, `#/runs/<id>`
 * Returns null for anything that is not an in-app link.
 */
export function parseDeepLink(href: string | undefined): DeepLink | null {
  if (!href) return null;
  let url: URL;
  try {
    url = new URL(href, window.location.origin);
  } catch {
    return null;
  }
  if (url.origin !== window.location.origin) return null;
  const q = url.searchParams;
  const tabParam = q.get("tab");
  if (tabParam && TAB_ALIASES[tabParam]) {
    return {
      tab: TAB_ALIASES[tabParam],
      run: q.get("run") ?? undefined,
      project: q.get("project") ?? undefined,
      pr: q.get("pr") ?? undefined,
      note: q.get("note") ?? undefined,
      path: q.get("path") ?? undefined,
    };
  }
  const path = (url.hash.startsWith("#/") ? url.hash.slice(1) : url.pathname)
    .split("/")
    .filter(Boolean);
  const first = path[0]?.toLowerCase();
  if (first && TAB_ALIASES[first]) {
    const tab = TAB_ALIASES[first];
    const rest = path[1] ? decodeURIComponent(path[1]) : undefined;
    return {
      tab,
      run: tab === "runs" ? rest : (q.get("run") ?? undefined),
      project: tab === "projects" ? rest : (q.get("project") ?? undefined),
      pr: tab === "pr-review" ? rest : (q.get("pr") ?? undefined),
      note: tab === "quick-notes" ? rest : (q.get("note") ?? undefined),
    };
  }
  return null;
}
