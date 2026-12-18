import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { AttentionItem, AttentionSnapshot } from "../types";
import { AttentionDrawer } from "./AttentionDrawer";

vi.mock("../api", () => ({
  api: {
    mcpApprove: vi.fn(),
    mcpDeny: vi.fn(),
    refreshAttention: vi.fn(),
    listAttention: vi.fn(),
  },
}));

const approval: AttentionItem = {
  key: "mcp:confirm:tok-1",
  kind: "mcp_confirmation",
  severity: "urgent",
  notify: true,
  title: "Approval needed",
  subtitle: "Send a Slack message to someone",
  timestamp: new Date().toISOString(),
  token: "tok-1",
  dismissed: false,
};

const snapshot: AttentionSnapshot = {
  items: [approval],
  active_count: 1,
  passive_count: 0,
  total_count: 1,
  snoozed_count: 0,
  updated_at: new Date().toISOString(),
};

const empty: AttentionSnapshot = { ...snapshot, items: [], active_count: 0, total_count: 0 };

function renderDrawer() {
  const onSnapshotChange = vi.fn();
  const onToast = vi.fn();
  render(
    <AttentionDrawer
      open
      onClose={vi.fn()}
      snapshot={snapshot}
      onSnapshotChange={onSnapshotChange}
      onOpenRun={vi.fn()}
      onOpenPr={vi.fn()}
      onOpenTasks={vi.fn()}
      onOpenRunsTab={vi.fn()}
      onOpenSlack={vi.fn()}
      onToast={onToast}
    />,
  );
  return { onSnapshotChange, onToast };
}

describe("AttentionDrawer approval card", () => {
  beforeEach(() => {
    vi.mocked(api.mcpApprove).mockReset().mockResolvedValue({ result: null });
    vi.mocked(api.mcpDeny).mockReset().mockResolvedValue(null);
    vi.mocked(api.refreshAttention).mockReset().mockResolvedValue(empty);
  });

  it("approves from the card", async () => {
    const { onSnapshotChange, onToast } = renderDrawer();
    fireEvent.click(screen.getByRole("button", { name: /^approve$/i }));
    await waitFor(() => expect(api.mcpApprove).toHaveBeenCalledWith("tok-1"));
    await waitFor(() => expect(onSnapshotChange).toHaveBeenCalledWith(empty));
    expect(onToast).toHaveBeenCalledWith("Approved");
  });

  it("denies from the card", async () => {
    const { onSnapshotChange } = renderDrawer();
    fireEvent.click(screen.getByRole("button", { name: /^deny$/i }));
    await waitFor(() => expect(api.mcpDeny).toHaveBeenCalledWith("tok-1"));
    await waitFor(() => expect(onSnapshotChange).toHaveBeenCalledWith(empty));
  });

  it("shows the API error when approval fails", async () => {
    vi.mocked(api.mcpApprove).mockRejectedValue(new Error("expired"));
    const { onToast } = renderDrawer();
    fireEvent.click(screen.getByRole("button", { name: /^approve$/i }));
    await waitFor(() => expect(onToast).toHaveBeenCalledWith("expired"));
  });
});
