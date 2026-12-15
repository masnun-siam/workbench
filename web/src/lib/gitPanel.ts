import type { GitBranchInfo, GitFileChange, GitOverview } from "../types";

export interface FileGroups {
  conflicts: GitFileChange[];
  staged: GitFileChange[];
  unstaged: GitFileChange[];
}

/** Splits status entries the way the panel lists them; a file staged and then edited again is in both. */
export function groupFiles(files: GitFileChange[]): FileGroups {
  const out: FileGroups = { conflicts: [], staged: [], unstaged: [] };
  for (const f of files) {
    if (f.conflicted) out.conflicts.push(f);
    else {
      if (!f.untracked && f.index !== ".") out.staged.push(f);
      if (f.untracked || f.worktree !== ".") out.unstaged.push(f);
    }
  }
  return out;
}

const LETTER: Record<string, string> = {
  M: "Modified",
  A: "Added",
  D: "Deleted",
  R: "Renamed",
  C: "Copied",
  T: "Type changed",
  U: "Conflict",
  "?": "Untracked",
};

/** The one status letter shown for a file in a given list, with its name. */
export function fileStatus(f: GitFileChange, list: "staged" | "unstaged" | "conflicts"): { letter: string; label: string } {
  if (list === "conflicts") return { letter: "U", label: conflictLabel(f.index + f.worktree) };
  if (f.untracked) return { letter: "U", label: "Untracked" };
  const letter = list === "staged" ? f.index : f.worktree;
  return { letter, label: LETTER[letter] ?? letter };
}

function conflictLabel(xy: string): string {
  switch (xy) {
    case "DD":
      return "Both deleted";
    case "AU":
      return "Added by us";
    case "UD":
      return "Deleted by them";
    case "UA":
      return "Added by them";
    case "DU":
      return "Deleted by us";
    case "AA":
      return "Both added";
    default:
      return "Both modified";
  }
}

/** Local branches safe to tidy: fully merged into HEAD, or their remote branch is gone. */
export function cleanupCandidates(ov: Pick<GitOverview, "branches" | "default_branch">): GitBranchInfo[] {
  const keep = new Set(["main", "master", "staging", "develop", "dev", ov.default_branch ?? ""]);
  return ov.branches.filter(
    (b) => !b.is_remote && !b.is_current && !b.worktree_path && !keep.has(b.name) && (b.merged || b.gone),
  );
}

/** Filters branches by a case-insensitive substring of the name or last subject. */
export function filterBranches(branches: GitBranchInfo[], kind: "local" | "remote", query: string): GitBranchInfo[] {
  const q = query.trim().toLowerCase();
  return branches.filter(
    (b) =>
      b.is_remote === (kind === "remote") &&
      (!q || b.name.toLowerCase().includes(q) || b.subject.toLowerCase().includes(q)),
  );
}

/** For `origin/feat/x` → `feat/x`; a local name is returned as is. */
export function localNameOf(b: Pick<GitBranchInfo, "name" | "is_remote">): string {
  if (!b.is_remote) return b.name;
  const i = b.name.indexOf("/");
  return i >= 0 ? b.name.slice(i + 1) : b.name;
}

export type DiffLineKind = "add" | "del" | "hunk" | "meta" | "context";

export function diffLineKind(line: string): DiffLineKind {
  if (line.startsWith("+++") || line.startsWith("---")) return "meta";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  if (line.startsWith("@@")) return "hunk";
  if (/^(diff |index |new file|deleted file|similarity|rename |old mode|new mode|Binary )/.test(line)) return "meta";
  return "context";
}

/** "↑2 ↓3", "in sync" or "no upstream". */
export function trackingText(ahead: number, behind: number, upstream: string | null): string {
  if (!upstream) return "no upstream";
  if (!ahead && !behind) return "in sync";
  return [ahead ? `↑${ahead}` : "", behind ? `↓${behind}` : ""].filter(Boolean).join(" ");
}
