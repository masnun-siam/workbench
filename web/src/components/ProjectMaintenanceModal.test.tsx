import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { ConfirmProvider } from "../lib/confirm";
import { ToastProvider } from "../lib/toast";
import type { MaintenancePreview, ProjectRecord, RunRecord } from "../types";
import { ProjectMaintenanceModal } from "./ProjectMaintenanceModal";

const PROJECT = { id: "p1", name: "shop", path: "/r/shop", kind: "repo" } as ProjectRecord;

const PREVIEW: MaintenancePreview = {
  project_id: "p1",
  errors: [],
  epic_runs: [],
  staging: [
    { repo_path: "/r/shop", repo_name: "shop", github_repo: "o/shop", head_branch: "staging", base_branch: "main", behind: 2 },
  ],
  completed_epics: [
    {
      number: 9, title: "Checkout v2", url: "", github_repo: "o/shop", updated_at: "", labels: ["epic"],
      total_children: 3, completed_children: 3, open_children: 0, child_numbers: [1, 2, 3], source: "sub_issues",
    },
  ],
  branches: [
    {
      repo_path: "/r/shop", repo_name: "shop", github_repo: "o/shop", branch: "issue-4-cart", base: "staging",
      base_ref: "origin/staging", ahead: 2, behind: 5, has_local: true, pushed: true, strategy: "merge",
      worktree_path: "/r/shop/.worktrees/4-cart", dirty_count: 0, pr_number: 12, pr_conflicting: false, skip_reason: null,
    },
    {
      repo_path: "/r/shop", repo_name: "shop", github_repo: "o/shop", branch: "wip", base: "main",
      base_ref: "origin/main", ahead: 1, behind: 3, has_local: true, pushed: false, strategy: "rebase",
      worktree_path: "/r/shop/.worktrees/wip", dirty_count: 4, pr_number: null, pr_conflicting: false, skip_reason: "dirty",
    },
  ],
};

function setup(onOpenRun = vi.fn()) {
  render(
    <ToastProvider>
      <ConfirmProvider>
        <ProjectMaintenanceModal
          project={PROJECT}
          defaultEngine="claude"
          defaultPermissionMode="accept-edits"
          onClose={() => {}}
          onOpenRun={onOpenRun}
          onChanged={() => {}}
        />
      </ConfirmProvider>
    </ToastProvider>,
  );
}

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

beforeEach(() => vi.restoreAllMocks());
afterEach(() => vi.restoreAllMocks());

describe("ProjectMaintenanceModal", () => {
  it("preselects syncable branches only and shows why others are skipped", async () => {
    vi.spyOn(api, "projectMaintenancePreview").mockResolvedValue(PREVIEW);
    setup();
    await settle();
    expect((screen.getByLabelText("Sync issue-4-cart") as HTMLInputElement).checked).toBe(true);
    const wip = screen.getByLabelText("Sync wip") as HTMLInputElement;
    expect(wip.checked).toBe(false);
    expect(wip.disabled).toBe(true);
    expect(screen.getByText(/uncommitted changes, skipped/)).toBeTruthy();
    expect(screen.getByText(/is missing 2 commits from/)).toBeTruthy();
  });

  it("confirms, syncs with push and shows the conflict run link", async () => {
    vi.spyOn(api, "projectMaintenancePreview").mockResolvedValue(PREVIEW);
    const sync = vi.spyOn(api, "projectSyncBranches").mockResolvedValue({
      outcomes: [
        { repo_path: "/r/shop", branch: "issue-4-cart", outcome: "conflict", message: "1 conflicted file(s): a.ts", run_id: "run-7", at: "" },
      ],
    });
    const onOpenRun = vi.fn();
    setup(onOpenRun);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /^Sync 1$/ }));
    await settle();
    const dialog = screen.getAllByRole("dialog").at(-1)!;
    fireEvent.click(within(dialog).getByRole("button", { name: "Sync and push" }));
    await settle();
    expect(sync).toHaveBeenCalledWith("p1", expect.objectContaining({
      push: true,
      targets: [{ repo_path: "/r/shop", branch: "issue-4-cart" }],
    }));
    expect(screen.getByText(/conflict queued for an agent/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /agent run/ }));
    expect(onOpenRun).toHaveBeenCalledWith("run-7");
  });

  it("starts one closing run for the selected completed epics", async () => {
    vi.spyOn(api, "projectMaintenancePreview").mockResolvedValue(PREVIEW);
    const close = vi.spyOn(api, "projectCloseEpics").mockResolvedValue({ id: "run-9" } as RunRecord);
    setup();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /^Close 1$/ }));
    await settle();
    expect(close).toHaveBeenCalledWith("p1", expect.objectContaining({ epics: [{ github_repo: "o/shop", number: 9 }] }));
    expect(screen.getByRole("button", { name: /closing run/ })).toBeTruthy();
  });
});
