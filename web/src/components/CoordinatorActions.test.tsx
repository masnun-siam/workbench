import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { ConfirmProvider } from "../lib/confirm";
import { FALLBACK_AGENTS } from "../lib/agents";
import type { CoordinatorRunSummary } from "../types";
import { AnswerBox, BlockedAgentBanner, RunSettingsModal } from "./CoordinatorActions";

vi.mock("../api", () => ({
  api: {
    listAgents: vi.fn(),
    coordinatorDefaults: vi.fn(),
    answerCoordinatorIssue: vi.fn(),
    resolveCoordinatorAgent: vi.fn(),
    updateCoordinatorSettings: vi.fn(),
  },
}));

const run = {
  id: "r1",
  repo_dir: "o-r",
  repo: "o/r",
  max_slots: 3,
  config: { auto_merge: false, grind: true, push_queue: false, round_robin: false, parent_engine: "claude:box", grind_engine: "claude:box", own_engines: [] },
  blocked_agents: [{ agent: "claude:box", reason: "You've hit your session limit.", tag: "" }],
} as unknown as CoordinatorRunSummary;

const show = (node: ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ConfirmProvider>{node}</ConfirmProvider>
    </QueryClientProvider>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.listAgents).mockResolvedValue([...FALLBACK_AGENTS, { ...FALLBACK_AGENTS[0], id: "claude:box", label: "Claude · box" }]);
  vi.mocked(api.coordinatorDefaults).mockResolvedValue({ installed: true, engines: ["claude", "qwen", "claude:box"] });
});

describe("AnswerBox", () => {
  it("sends the answer, and keeps the text when it fails", async () => {
    vi.mocked(api.answerCoordinatorIssue).mockRejectedValueOnce(new Error("pane is busy")).mockResolvedValue({ ok: true, message: "answered #7" });
    show(<AnswerBox run={run} issue="7" />);
    const box = screen.getByLabelText("Answer for #7") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: " 1: a " } });
    fireEvent.click(screen.getByText("Send answer"));
    await screen.findByText("pane is busy");
    expect(box.value).toBe(" 1: a ");
    fireEvent.click(screen.getByText("Send answer"));
    await screen.findByText("answered #7");
    expect(api.answerCoordinatorIssue).toHaveBeenLastCalledWith("o-r", "r1", "7", "1: a");
    expect(box.value).toBe("");
  });
});

describe("BlockedAgentBanner", () => {
  it("offers other Claude accounts only and switches after a confirmation", async () => {
    vi.mocked(api.resolveCoordinatorAgent).mockResolvedValue({ ok: true, message: "moved" });
    show(<BlockedAgentBanner run={run} blocked={run.blocked_agents![0]} />);
    await screen.findByText(/Claude · box is blocked/);
    expect(screen.queryByText("Continue on Qwen Code")).toBeNull(); // grind runs on it too
    fireEvent.click(screen.getByText("Continue on Claude Code"));
    expect(api.resolveCoordinatorAgent).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByText("Continue"));
    await waitFor(() => expect(api.resolveCoordinatorAgent).toHaveBeenCalledWith("o-r", "r1", "claude:box", "switch", "claude"));
  });
});

describe("RunSettingsModal", () => {
  it("sends only the changed fields", async () => {
    vi.mocked(api.updateCoordinatorSettings).mockResolvedValue({ ok: true, message: "" });
    const onClose = vi.fn();
    show(<RunSettingsModal run={run} onClose={onClose} onChanged={() => {}} />);
    const apply = screen.getByText("Apply changes").closest("button")!;
    expect(apply.disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText(/No Docker/), { target: { value: "No Docker." } });
    fireEvent.click(apply);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.updateCoordinatorSettings).toHaveBeenCalledWith("o-r", "r1", { note: "No Docker." });
  });
});
