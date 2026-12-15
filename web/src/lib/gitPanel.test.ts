import { describe, expect, it } from "vitest";
import type { GitBranchInfo, GitFileChange } from "../types";
import { cleanupCandidates, diffLineKind, fileStatus, filterBranches, groupFiles, localNameOf, trackingText } from "./gitPanel";

const file = (p: Partial<GitFileChange> & { path: string }): GitFileChange => ({
  orig_path: null,
  index: ".",
  worktree: ".",
  conflicted: false,
  untracked: false,
  ...p,
});

const branch = (p: Partial<GitBranchInfo> & { name: string }): GitBranchInfo => ({
  is_remote: false,
  is_current: false,
  upstream: null,
  ahead: 0,
  behind: 0,
  gone: false,
  sha: "abc1234",
  date: "2026-12-01T00:00:00Z",
  author: "Me",
  subject: "work",
  merged: false,
  worktree_path: null,
  ...p,
});

describe("groupFiles", () => {
  it("puts a staged-then-edited file in both lists and conflicts on their own", () => {
    const g = groupFiles([
      file({ path: "a", index: "M", worktree: "M" }),
      file({ path: "b", index: "A" }),
      file({ path: "c", worktree: "D" }),
      file({ path: "d", index: "?", worktree: "?", untracked: true }),
      file({ path: "e", index: "U", worktree: "U", conflicted: true }),
    ]);
    expect(g.staged.map((f) => f.path)).toEqual(["a", "b"]);
    expect(g.unstaged.map((f) => f.path)).toEqual(["a", "c", "d"]);
    expect(g.conflicts.map((f) => f.path)).toEqual(["e"]);
  });

  it("labels each file for the list it is in", () => {
    const f = file({ path: "a", index: "A", worktree: "M" });
    expect(fileStatus(f, "staged")).toEqual({ letter: "A", label: "Added" });
    expect(fileStatus(f, "unstaged")).toEqual({ letter: "M", label: "Modified" });
    expect(fileStatus(file({ path: "x", index: "U", worktree: "D", conflicted: true }), "conflicts").label).toBe("Deleted by them");
  });
});

describe("branches", () => {
  const branches = [
    branch({ name: "main", is_current: true }),
    branch({ name: "staging", merged: true }),
    branch({ name: "feat/done", merged: true }),
    branch({ name: "feat/gone", gone: true }),
    branch({ name: "feat/wt", merged: true, worktree_path: "/r/.worktrees/wt" }),
    branch({ name: "feat/open", subject: "Fix login" }),
    branch({ name: "origin/feat/open", is_remote: true }),
  ];

  it("only offers merged or gone local branches for cleanup, never protected ones", () => {
    expect(cleanupCandidates({ branches, default_branch: "main" }).map((b) => b.name)).toEqual(["feat/done", "feat/gone"]);
  });

  it("filters by kind and by name or subject", () => {
    expect(filterBranches(branches, "remote", "").map((b) => b.name)).toEqual(["origin/feat/open"]);
    expect(filterBranches(branches, "local", "login").map((b) => b.name)).toEqual(["feat/open"]);
    expect(localNameOf(branches[6])).toBe("feat/open");
  });

  it("describes tracking", () => {
    expect(trackingText(0, 0, null)).toBe("no upstream");
    expect(trackingText(0, 0, "origin/main")).toBe("in sync");
    expect(trackingText(2, 3, "origin/main")).toBe("↑2 ↓3");
  });
});

describe("diffLineKind", () => {
  it("classifies unified diff lines", () => {
    expect(["diff --git a b", "--- a/x", "+++ b/x", "@@ -1 +1 @@", "+new", "-old", " same"].map(diffLineKind)).toEqual([
      "meta",
      "meta",
      "meta",
      "hunk",
      "add",
      "del",
      "context",
    ]);
  });
});
