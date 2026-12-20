// @ui-tokens
import { formatTime } from "../../lib/format";
import type { DiffFile, DiffHunk, DiffLine, GitHubPr, PrCheck, PrDetailResponse, RunRecord } from "../../types";

/* ---------- time ---------- */

/** Kept for `IssueDetailDrawer`; new code renders `<Time>` instead. */
export const timeAgo = (iso?: string | null): string => formatTime(iso);

/* ---------- deduplication ---------- */

/**
 * Canonical deduplication key for a PR.
 * Prefers the normalized GitHub URL (which remains identical across repo aliases/redirects),
 * falling back to normalized `owner/repo#number` when `url` is absent.
 */
export function canonicalPrKey(pr: Pick<GitHubPr, "url" | "github_repo" | "number">): string {
  const url = pr.url?.trim().replace(/\/+$/, "").toLowerCase();
  if (url) return url;
  const repo = (pr.github_repo || "").trim().replace(/\.git$/i, "").replace(/\/+$/, "").toLowerCase();
  return `${repo}#${pr.number}`;
}

/** Remove duplicate PRs (e.g. from repo aliases or redirects), keeping the first occurrence. */
export function dedupePrs(prs: GitHubPr[]): GitHubPr[] {
  const seen = new Set<string>();
  const out: GitHubPr[] = [];
  for (const pr of prs) {
    const key = canonicalPrKey(pr);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(pr);
  }
  return out;
}

/* ---------- CI checks ---------- */

export type CheckState = "pass" | "fail" | "pending" | "skipped" | "neutral";

export function checkName(c: PrCheck): string {
  return c.name || c.context || "check";
}

export function checkUrl(c: PrCheck): string | undefined {
  return c.detailsUrl || c.targetUrl || undefined;
}

/**
 * GitHub shows only the latest run of each check name; a superseded (e.g. re-run)
 * CANCELLED entry must not count against the PR. Latest = greatest startedAt/completedAt,
 * array order breaking ties.
 */
export function dedupeChecks(checks: PrCheck[]): PrCheck[] {
  const when = (c: PrCheck) => Date.parse(c.startedAt || c.completedAt || "") || 0;
  const key = (c: PrCheck) => c.name || c.context || null;
  const latest = new Map<string, PrCheck>();
  for (const c of checks) {
    const k = key(c);
    if (k === null) continue;
    const prev = latest.get(k);
    if (!prev || when(c) >= when(prev)) latest.set(k, c);
  }
  return checks.filter((c) => {
    const k = key(c);
    return k === null || latest.get(k) === c;
  });
}

export function checkState(c: PrCheck): CheckState {
  // StatusContext
  if (c.state && !c.status) {
    const st = c.state.toUpperCase();
    if (st === "SUCCESS") return "pass";
    if (st === "FAILURE" || st === "ERROR") return "fail";
    if (st === "PENDING" || st === "EXPECTED") return "pending";
    return "neutral";
  }
  const status = (c.status || "").toUpperCase();
  if (status && status !== "COMPLETED") return "pending";
  const concl = (c.conclusion || "").toUpperCase();
  if (concl === "SUCCESS") return "pass";
  if (["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(concl)) return "fail";
  if (concl === "SKIPPED") return "skipped";
  return "neutral";
}

export interface ChecksSummary {
  total: number;
  pass: number;
  fail: number;
  pending: number;
  overall: CheckState | "none";
}

export function summarizeChecks(checks?: PrCheck[] | null): ChecksSummary {
  const list = dedupeChecks(checks || []);
  const sum: ChecksSummary = { total: list.length, pass: 0, fail: 0, pending: 0, overall: "none" };
  for (const c of list) {
    const s = checkState(c);
    if (s === "pass") sum.pass++;
    else if (s === "fail") sum.fail++;
    else if (s === "pending") sum.pending++;
  }
  if (sum.total === 0) sum.overall = "none";
  else if (sum.fail > 0) sum.overall = "fail";
  else if (sum.pending > 0) sum.overall = "pending";
  else sum.overall = "pass";
  return sum;
}

export const CHECK_DOT: Record<CheckState | "none", string> = {
  pass: "bg-success",
  fail: "bg-danger",
  pending: "bg-warning",
  skipped: "bg-line",
  neutral: "bg-line",
  none: "bg-line",
};

/* ---------- review decision ---------- */

export function reviewDecisionLabel(d?: string | null): { text: string; cls: string } | null {
  switch (d) {
    case "APPROVED":
      return { text: "Approved", cls: "border-success/30 bg-success/10 text-success" };
    case "CHANGES_REQUESTED":
      return { text: "Changes requested", cls: "border-danger/30 bg-danger/10 text-danger" };
    case "REVIEW_REQUIRED":
      return { text: "Review required", cls: "border-warning/30 bg-warning/10 text-warning" };
    default:
      return null;
  }
}

/* ---------- whitespace ---------- */

const squash = (s: string) => s.replace(/\s+/g, "");

/**
 * Hide whitespace-only changes: inside each run of deletions followed by additions, a deleted line
 * whose non-whitespace text equals an added line's becomes one context line (new side kept).
 * GitHub's API can't return a `-w` diff for a PR, so this is done on the parsed diff.
 */
export function hideWhitespace(hunks: DiffHunk[]): DiffHunk[] {
  return hunks
    .map((h) => {
      const out: DiffLine[] = [];
      let i = 0;
      const lines = h.lines;
      while (i < lines.length) {
        if (lines[i].kind !== "del") {
          out.push(lines[i]);
          i++;
          continue;
        }
        const dels: DiffLine[] = [];
        while (i < lines.length && lines[i].kind === "del") dels.push(lines[i++]);
        const adds: DiffLine[] = [];
        while (i < lines.length && lines[i].kind === "add") adds.push(lines[i++]);
        const usedAdds = new Set<number>();
        const keptDels: DiffLine[] = [];
        const merged = new Map<number, DiffLine>(); // add index -> context line
        for (const d of dels) {
          const key = squash(d.content);
          const j = adds.findIndex((a, idx) => !usedAdds.has(idx) && squash(a.content) === key);
          if (j >= 0) {
            usedAdds.add(j);
            merged.set(j, { kind: "context", old_line: d.old_line, new_line: adds[j].new_line, content: adds[j].content });
          } else keptDels.push(d);
        }
        out.push(...keptDels);
        adds.forEach((a, idx) => out.push(merged.get(idx) ?? a));
      }
      return { ...h, lines: out };
    })
    .filter((h) => h.lines.some((l) => l.kind === "add" || l.kind === "del"));
}

/* ---------- split view rows ---------- */

export interface SplitRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

export function toSplitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (l.kind === "context" || l.kind === "hunk") {
      rows.push({ left: l, right: l });
      i++;
      continue;
    }
    const dels: DiffLine[] = [];
    while (i < lines.length && lines[i].kind === "del") dels.push(lines[i++]);
    const adds: DiffLine[] = [];
    while (i < lines.length && lines[i].kind === "add") adds.push(lines[i++]);
    const n = Math.max(dels.length, adds.length);
    for (let k = 0; k < n; k++) rows.push({ left: dels[k] ?? null, right: adds[k] ?? null });
  }
  return rows;
}

/* ---------- file tree ---------- */

export interface TreeNode {
  name: string;
  path: string;
  children: TreeNode[];
  fileIdx?: number;
}

export function buildFileTree(files: DiffFile[]): TreeNode[] {
  const root: TreeNode = { name: "", path: "", children: [] };
  files.forEach((f, idx) => {
    const parts = f.new_path.split("/");
    let node = root;
    parts.forEach((part, i) => {
      const isFile = i === parts.length - 1;
      const path = parts.slice(0, i + 1).join("/");
      let child = node.children.find((c) => c.name === part && (isFile ? c.fileIdx !== undefined : c.fileIdx === undefined));
      if (!child) {
        child = { name: part, path, children: [], fileIdx: isFile ? idx : undefined };
        node.children.push(child);
      }
      node = child;
    });
  });
  // Collapse single-child directory chains: a/b/c -> "a/b/c".
  const collapse = (n: TreeNode): TreeNode => {
    let cur = n;
    while (cur.fileIdx === undefined && cur.children.length === 1 && cur.children[0].fileIdx === undefined) {
      const only = cur.children[0];
      cur = { ...only, name: cur.name ? `${cur.name}/${only.name}` : only.name };
    }
    return { ...cur, children: sortNodes(cur.children.map(collapse)) };
  };
  return sortNodes(root.children.map(collapse));
}

function sortNodes(nodes: TreeNode[]): TreeNode[] {
  return [...nodes].sort((a, b) => {
    const ad = a.fileIdx === undefined ? 0 : 1;
    const bd = b.fileIdx === undefined ? 0 : 1;
    return ad - bd || a.name.localeCompare(b.name);
  });
}

/** Files in the order the tree shows them, so j/k follows the tree. */
export function treeFileOrder(nodes: TreeNode[]): number[] {
  const out: number[] = [];
  const walk = (ns: TreeNode[]) =>
    ns.forEach((n) => {
      if (n.fileIdx !== undefined) out.push(n.fileIdx);
      else walk(n.children);
    });
  walk(nodes);
  return out;
}

/* ---------- inline comment threads ---------- */

export interface InlineComment {
  id: number;
  path: string;
  line?: number | null;
  original_line?: number | null;
  side?: "LEFT" | "RIGHT" | null;
  body: string;
  in_reply_to_id?: number | null;
  user?: { login?: string } | null;
  created_at?: string;
  html_url?: string;
}

export interface Thread {
  rootId: number;
  path: string;
  line: number | null;
  side: "LEFT" | "RIGHT";
  outdated: boolean;
  comments: InlineComment[];
}

export function buildThreads(raw: unknown[]): Thread[] {
  const comments = (raw as InlineComment[]).filter((c) => c && typeof c.id === "number");
  const byId = new Map(comments.map((c) => [c.id, c]));
  const rootOf = (c: InlineComment): InlineComment => {
    let cur = c;
    const seen = new Set<number>();
    while (cur.in_reply_to_id && byId.has(cur.in_reply_to_id) && !seen.has(cur.id)) {
      seen.add(cur.id);
      cur = byId.get(cur.in_reply_to_id)!;
    }
    return cur;
  };
  const threads = new Map<number, Thread>();
  for (const c of comments) {
    const root = rootOf(c);
    let t = threads.get(root.id);
    if (!t) {
      t = {
        rootId: root.id,
        path: root.path,
        line: root.line ?? root.original_line ?? null,
        side: root.side === "LEFT" ? "LEFT" : "RIGHT",
        outdated: root.line == null,
        comments: [],
      };
      threads.set(root.id, t);
    }
    t.comments.push(c);
  }
  for (const t of threads.values()) {
    t.comments.sort((a, b) => (a.created_at || "").localeCompare(b.created_at || ""));
  }
  return [...threads.values()];
}

/* ---------- agent runs ---------- */

export const ACTIVE_RUN_STATUSES = new Set(["queued", "running", "waiting_for_input", "interactive"]);

export function isRunActive(r: RunRecord): boolean {
  return ACTIVE_RUN_STATUSES.has(r.status);
}

/* ---------- per-device storage (best effort) ---------- */

export function loadLocal<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw == null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export function saveLocal(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable: setting lives for this session only */
  }
}

/** Viewed files are keyed by the head commit, so a new push un-views everything. */
export function viewedKey(repo: string, pr: number, headSha?: string) {
  return `wb.pr.viewed.${repo}#${pr}@${headSha || "unknown"}`;
}

export function langFromPath(path: string): string | null {
  const name = path.split("/").pop()?.toLowerCase() || "";
  if (name === "dockerfile") return "docker";
  if (name === "makefile") return "make";
  const ext = name.includes(".") ? name.split(".").pop()! : "";
  const map: Record<string, string> = {
    ts: "typescript", tsx: "tsx", js: "javascript", jsx: "jsx", mjs: "javascript", cjs: "javascript",
    rs: "rust", py: "python", go: "go", rb: "ruby", php: "php", java: "java", kt: "kotlin",
    swift: "swift", c: "c", h: "c", cpp: "cpp", cc: "cpp", hpp: "cpp", cs: "csharp",
    json: "json", yml: "yaml", yaml: "yaml", toml: "toml", md: "markdown", sql: "sql",
    sh: "bash", bash: "bash", zsh: "bash", css: "css", scss: "scss", html: "html",
    vue: "vue", svelte: "svelte", xml: "xml", graphql: "graphql", tf: "hcl", blade: "blade",
    dart: "dart", lua: "lua", ex: "elixir", exs: "elixir",
  };
  if (name.endsWith(".blade.php")) return "blade";
  return map[ext] || null;
}

/* ---------- jev hints ---------- */

export const PRIORITY_CHIP: Record<number, { text: string; cls: string }> = {
  0: { text: "can wait", cls: "border-line bg-line/60 text-fg-muted" },
  1: { text: "normal", cls: "border-line bg-line/60 text-fg-muted" },
  2: { text: "soon", cls: "border-warning/30 bg-warning/10 text-warning" },
  3: { text: "urgent", cls: "border-danger/30 bg-danger/10 text-danger" },
};

export const KIND_CHIP: Record<string, string> = {
  blocking: "border-danger/30 bg-danger/10 text-danger",
  question: "border-accent/30 bg-accent/10 text-accent",
  suggestion: "border-accent/30 bg-accent/10 text-accent",
  nit: "border-line bg-line text-fg-muted",
  praise: "border-success/30 bg-success/10 text-success",
};

export const KIND_MIN_CONFIDENCE = 0.6;

function ciWord(overall: ChecksSummary["overall"]): string {
  return overall === "pass" ? "passing" : overall === "fail" ? "failing" : overall === "pending" ? "pending" : "none";
}

function ageText(iso?: string | null): string {
  const t = iso ? new Date(iso).getTime() : NaN;
  if (Number.isNaN(t)) return "";
  const h = Math.max(0, Math.round((Date.now() - t) / 3_600_000));
  if (h < 1) return "under an hour";
  if (h < 48) return `${h} hours`;
  return `${Math.round(h / 24)} days`;
}

/** Input of the PR triage endpoint (text facts only; jev does no date maths). */
export function triageInput(pr: GitHubPr, viewer: string | null) {
  return {
    key: `${pr.github_repo}#${pr.number}`,
    number: pr.number,
    title: pr.title,
    author: pr.author?.login || "",
    labels: (pr.labels || []).map((l) => l.name).filter(Boolean),
    is_draft: pr.isDraft,
    review_decision: pr.reviewDecision || null,
    ci: ciWord(summarizeChecks(pr.statusCheckRollup).overall),
    additions: pr.additions ?? 0,
    deletions: pr.deletions ?? 0,
    conflicting: pr.mergeable === "CONFLICTING",
    age: ageText(pr.createdAt || pr.updatedAt),
    review_requested_of_me: Boolean(viewer && (pr.reviewRequests || []).some((r) => r.login === viewer)),
  };
}

/** Reviews (with a body) and issue comments of a PR; keys match the Overview conversation. */
export function conversationComments(d: PrDetailResponse["detail"]) {
  const out: { id: string; author: string; body: string; context: string }[] = [];
  const reviewCtx: Record<string, string> = { APPROVED: "approved", CHANGES_REQUESTED: "requested changes" };
  (d.reviews || []).forEach((r, i) => {
    if (!r.body?.trim() && r.state === "COMMENTED") return;
    if (!r.body?.trim()) return;
    out.push({ id: `r${r.id || i}`, author: r.author?.login || "reviewer", body: r.body, context: reviewCtx[r.state || ""] || "reviewed" });
  });
  (d.comments || []).forEach((c, i) => {
    if (!c.body?.trim()) return;
    out.push({ id: `c${c.id || i}`, author: c.author?.login || "user", body: c.body, context: "comment" });
  });
  return out;
}

/* ---------- merge ---------- */

/** Merge button tone (C-23): red outline while any check is failing or still running, else indigo. */
export function mergeButtonTone(detail: { statusCheckRollup?: PrCheck[] | null }): "danger" | "accent" {
  const s = summarizeChecks(detail.statusCheckRollup);
  return s.fail > 0 || s.pending > 0 ? "danger" : "accent";
}

/** "Merge with 14 failing checks" / "… 2 pending checks"; null when nothing fails or runs. */
export function mergeTickLabel(detail: { statusCheckRollup?: PrCheck[] | null }): string | null {
  const s = summarizeChecks(detail.statusCheckRollup);
  const parts: string[] = [];
  if (s.fail > 0) parts.push(`${s.fail} failing`);
  if (s.pending > 0) parts.push(`${s.pending} pending`);
  if (parts.length === 0) return null;
  return `Merge with ${parts.join(" and ")} check${s.fail + s.pending === 1 ? "" : "s"}`;
}

/* ---------- list filters in the URL (D31) ---------- */

export interface PrFilterFlags {
  mine: boolean;
  reviewRequested: boolean;
  hideDrafts: boolean;
  awaitingReview: boolean;
  ciFailing: boolean;
  readyToMerge: boolean;
}

export const EMPTY_FILTER_FLAGS: PrFilterFlags = {
  mine: false,
  reviewRequested: false,
  hideDrafts: false,
  awaitingReview: false,
  ciFailing: false,
  readyToMerge: false,
};

const FILTER_KEYS: [string, keyof PrFilterFlags][] = [
  ["mine", "mine"],
  ["review-requested", "reviewRequested"],
  ["hide-drafts", "hideDrafts"],
  ["awaiting-review", "awaitingReview"],
  ["ci-failing", "ciFailing"],
  ["ready-to-merge", "readyToMerge"],
];

/** `?filter=mine,hide-drafts` to flags; unknown values are ignored. */
export function filterFromParam(param: string | null | undefined): PrFilterFlags {
  const out = { ...EMPTY_FILTER_FLAGS };
  for (const v of (param ?? "").split(",")) {
    const hit = FILTER_KEYS.find(([k]) => k === v.trim());
    if (hit) out[hit[1]] = true;
  }
  return out;
}

/** Flags to the `filter` value, or null (key removed) when none is on. */
export function filterToParam(flags: PrFilterFlags): string | null {
  const v = FILTER_KEYS.filter(([, f]) => flags[f]).map(([k]) => k);
  return v.length ? v.join(",") : null;
}

/*
 * Same predicates as the Projects stat tiles (`ProjectSummaryPanel.tsx`, not exported
 * there), so `?filter=` shows the PRs the tile counted.
 */
export function prCiFailing(pr: GitHubPr): boolean {
  const rollup = pr.statusCheckRollup;
  if (!Array.isArray(rollup)) return false;
  return rollup.some((c) => {
    const concl = String(c.conclusion || "").toUpperCase();
    const state = String(c.state || "").toUpperCase();
    return concl === "FAILURE" || concl === "ERROR" || concl === "TIMED_OUT" || state === "FAILURE" || state === "ERROR";
  });
}

const isOpenPr = (pr: GitHubPr) => !pr.state || pr.state === "OPEN";

export function prReadyToMerge(pr: GitHubPr): boolean {
  return isOpenPr(pr) && !pr.isDraft && pr.reviewDecision === "APPROVED" && !prCiFailing(pr) && pr.mergeable !== "CONFLICTING";
}

export function prAwaitingReview(pr: GitHubPr): boolean {
  return isOpenPr(pr) && !pr.isDraft && pr.reviewDecision !== "APPROVED" && !prReadyToMerge(pr);
}
