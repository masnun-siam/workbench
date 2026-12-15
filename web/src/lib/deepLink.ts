import { TAB_KEYS, type TabId, type UrlParams } from "./urlState";

export const TAB_ALIASES: Record<string, string> = {
  prs: "pr-review",
  pr: "pr-review",
  "pr-review": "pr-review",
  git: "projects",
  branches: "projects",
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
  tab: TabId;
  /** The target tab's own keys (`TAB_KEYS`) from the link, for the URL layer. */
  params: UrlParams;
  run?: string;
  project?: string;
  pr?: string;
  note?: string;
  /** Absolute note path for `?tab=notes&path=<abs path>`. */
  path?: string;
  task?: string;
}

/** Old Git-tab links (`?tab=git`, `/branches`) now open the Git tab of Projects. */
const GIT_ALIASES = new Set(["git", "branches"]);

function build(tab: TabId, q: URLSearchParams, pathId?: string, alias?: string): DeepLink {
  const params: UrlParams = {};
  for (const k of TAB_KEYS[tab]) {
    const v = q.get(k);
    if (v) params[k] = v;
  }
  if (alias && GIT_ALIASES.has(alias)) {
    const gitView = alias === "branches" ? "branches" : q.get("view");
    params.view = "git";
    if (gitView && gitView !== "changes") params.gitview = gitView;
    else delete params.gitview;
  }
  // The path form's id: `/runs/<id>`, `/pr-review/<n>`, `/quick-notes/<id>`, `/projects/<id>`.
  let project = q.get("project") ?? undefined;
  if (pathId) {
    if (tab === "runs") params.run = pathId;
    else if (tab === "pr-review") params.pr = pathId;
    else if (tab === "quick-notes") params.note = pathId;
    else if (tab === "projects") project = pathId;
  }
  return {
    tab,
    params,
    run: params.run ?? q.get("run") ?? undefined,
    project,
    pr: params.pr ?? q.get("pr") ?? undefined,
    note: params.note ?? q.get("note") ?? undefined,
    path: params.path ?? q.get("path") ?? undefined,
    task: params.task ?? q.get("task") ?? undefined,
  };
}

/**
 * Parse a Workbench deep link, the only parser for in-app links. Accepted shapes
 * (same origin or relative):
 *   `/?tab=runs&run=<id>` / `?tab=pr-review&project=<id>&pr=123` (and `TAB_ALIASES`)
 *   `/runs/<id>`, `/pr-review/123`, `#/runs/<id>`
 * An unknown `tab` lands on Home. Returns null for anything that is not an in-app link.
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
  if (tabParam !== null) {
    const tab = (TAB_ALIASES[tabParam] ?? "home") as TabId;
    return build(tab, q, undefined, tabParam);
  }
  const path = (url.hash.startsWith("#/") ? url.hash.slice(1) : url.pathname).split("/").filter(Boolean);
  const first = path[0]?.toLowerCase();
  if (first && TAB_ALIASES[first]) {
    const tab = TAB_ALIASES[first] as TabId;
    let rest: string | undefined;
    try {
      rest = path[1] ? decodeURIComponent(path[1]) : undefined;
    } catch {
      rest = undefined;
    }
    return build(tab, q, GIT_ALIASES.has(first) ? undefined : rest, first);
  }
  return null;
}
