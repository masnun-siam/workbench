import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "../lib/confirm";
import type { HostRecord, ProjectRecord, TransferPreview } from "../types";
import { ProjectTransferDialog } from "./ProjectTransferDialog";

const preview: TransferPreview = {
  from: "local",
  to: "h1",
  source_path: "/w/app",
  dest_path: "/srv/dev/app",
  has_remote: true,
  remote_url: "https://github.com/o/app.git",
  branch: "main",
  head: "abc",
  dirty_files: 2,
  untracked_files: 1,
  unpushed_commits: 0,
  active_runs: 0,
  blockers: [],
};
const hosts: HostRecord[] = [
  { id: "local", name: "This machine", state: "connected", enabled: true, workspace_roots: [], max_parallel: 2, removed: false },
  { id: "h1", name: "homelab", state: "connected", enabled: true, workspace_roots: [], max_parallel: 2, removed: false },
];

const mocks = vi.hoisted(() => ({ transferPreview: vi.fn(), listHosts: vi.fn() }));
vi.mock("../api", () => ({ api: mocks }));

const project = {
  id: "p1",
  name: "app",
  path: "/w/app",
  locations: [{ host_id: "local", host_name: null, path: "/w/app" }],
} as unknown as ProjectRecord;

function renderDialog() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ConfirmProvider>
        <ProjectTransferDialog project={project} open onClose={() => {}} onChanged={() => {}} />
      </ConfirmProvider>
    </QueryClientProvider>,
  );
}

describe("ProjectTransferDialog", () => {
  beforeEach(() => {
    mocks.listHosts.mockResolvedValue(hosts);
  });

  it("shows the preview summary and enables Copy and Move", async () => {
    mocks.transferPreview.mockResolvedValue(preview);
    renderDialog();
    await waitFor(() => expect(screen.getByText("2 changed, 1 untracked")).toBeInTheDocument());
    expect(screen.getByText(/Clone from https:\/\/github.com\/o\/app.git/)).toBeInTheDocument();
    expect(screen.getByDisplayValue("/srv/dev/app")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Move" })).toBeEnabled();
  });

  it("lists blockers and disables Copy and Move", async () => {
    mocks.transferPreview.mockResolvedValue({ ...preview, blockers: ["homelab is offline"] });
    renderDialog();
    await waitFor(() => expect(screen.getByText("homelab is offline")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Copy" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Move" })).toBeDisabled();
  });

  it("keeps Move off when the original has active runs", async () => {
    mocks.transferPreview.mockResolvedValue({ ...preview, active_runs: 1, move_blocker: "1 active run(s) use the original; end them before moving" });
    renderDialog();
    await waitFor(() => expect(screen.getByText(/Move is unavailable/)).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Copy" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Move" })).toBeDisabled();
  });
});
