import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { ConfirmProvider } from "../lib/confirm";
import { clearQuickPromptDraft, loadQuickPromptDraft, saveQuickPromptDraft } from "../lib/quickPromptDraft";
import { ToastProvider } from "../lib/toast";
import type { AgentInfo, ProjectRecord } from "../types";
import { QuickPromptComposer, type QuickPromptComposerProps } from "./QuickPromptComposer";

vi.mock("../api", () => ({
  api: {
    listAgents: vi.fn(),
    listSkills: vi.fn(),
    createRun: vi.fn(),
    frontdoorMention: vi.fn(),
    mentionFiles: vi.fn(),
  },
}));

const projects: ProjectRecord[] = [
  { id: "p1", name: "workbench", path: "/tmp/workbench", kind: "repo", discovered_auto: 0, pinned: 0, created_at: "2026-01-01T00:00:00Z" },
  { id: "p2", name: "bop-bd", path: "/tmp/bop-bd", kind: "repo", discovered_auto: 0, pinned: 0, created_at: "2026-01-01T00:00:00Z" },
];

const agents: AgentInfo[] = [
  { id: "claude", label: "Claude Code", skill_delivery: "native", capabilities: { usage: true, models: true, custom_model: true, efforts: ["low", "high"] } },
  { id: "agy", label: "Antigravity", skill_delivery: "inline", capabilities: { usage: true, models: true, custom_model: true, efforts: ["low", "high"] } },
  { id: "qwen", label: "Qwen Code", skill_delivery: "inline", capabilities: { usage: false, models: true, custom_model: true, efforts: ["low", "high"] } },
];

function renderModal(overrides: Partial<QuickPromptComposerProps> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = vi.fn();
  const props: QuickPromptComposerProps = {
    open: true,
    onClose,
    projects,
    globalProjectId: "p1",
    pinnedActions: [],
    defaultEngine: "claude",
    defaultPermissionMode: "accept-edits",
    pageContext: null,
    ...overrides,
  };
  const view = render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <ConfirmProvider>
          <QuickPromptComposer {...props} />
        </ConfirmProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { onClose, ...view };
}

describe("QuickPromptComposer", () => {
  beforeEach(() => {
    localStorage.clear();
    clearQuickPromptDraft();
    vi.clearAllMocks();
    vi.mocked(api.listAgents).mockResolvedValue(agents);
    vi.mocked(api.listSkills).mockResolvedValue([]);
    vi.mocked(api.mentionFiles).mockResolvedValue({ files: [] } as never);
    vi.mocked(api.createRun).mockResolvedValue({ id: "run-1", title: "Fix bug" } as never);
    vi.mocked(api.frontdoorMention).mockResolvedValue({ chat: { id: "chat-1" } } as never);
  });

  it("launches a prompt for the global project and closes on success", async () => {
    const { onClose } = renderModal();
    const input = screen.getByPlaceholderText(/ask anything/i);
    fireEvent.change(input, { target: { value: "Fix the failing test" } });
    fireEvent.click(screen.getByRole("button", { name: /^launch$/i }));

    await waitFor(() =>
      expect(api.createRun).toHaveBeenCalledWith({
        project_id: "p1",
        prompt: "Fix the failing test",
        engine: "claude",
        permission_mode: "accept-edits",
      }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("supports a one-off inline project override and opt-in page context chip", async () => {
    const { onClose } = renderModal({
      pageContext: {
        kind: "pr",
        label: "PR #42",
        contextLine: "Context: PR #42 in workbench",
      },
    });

    // Override target project to bop-bd
    fireEvent.click(screen.getByRole("button", { name: /workbench/i }));
    fireEvent.click(screen.getByRole("option", { name: /bop-bd/i }));

    // Opt in to attaching PR #42 context
    fireEvent.click(screen.getByRole("button", { name: /attach pr #42/i }));

    const input = screen.getByPlaceholderText(/ask anything/i);
    fireEvent.change(input, { target: { value: "Review the diff" } });
    fireEvent.click(screen.getByRole("button", { name: /^launch$/i }));

    await waitFor(() =>
      expect(api.createRun).toHaveBeenCalledWith({
        project_id: "p2",
        prompt: "Context: PR #42 in workbench\n\nReview the diff",
        engine: "claude",
        permission_mode: "accept-edits",
      }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("morphs CTA for @frontdoor mentions and routes to frontdoorMention", async () => {
    const { onClose } = renderModal();
    const input = screen.getByPlaceholderText(/ask anything/i);
    fireEvent.change(input, { target: { value: "@frontdoor summarize today" } });

    const btn = screen.getByRole("button", { name: /send to frontdoor/i });
    fireEvent.click(btn);

    await waitFor(() =>
      expect(api.frontdoorMention).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "@frontdoor summarize today",
          project_id: "p1",
        }),
      ),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("persists unfinished draft across close and reopen", () => {
    const { unmount } = renderModal();
    const input = screen.getByPlaceholderText(/ask anything/i);
    fireEvent.change(input, { target: { value: "Half typed thought" } });
    unmount();

    renderModal();
    expect(screen.getByPlaceholderText(/ask anything/i)).toHaveValue("Half typed thought");
  });

  it("keeps the selected engine when the modal is closed and reopened", async () => {
    const { unmount } = renderModal();
    fireEvent.click(screen.getByRole("button", { name: /claude code/i }));
    fireEvent.click(await screen.findByRole("button", { name: "Agent engine" }));
    fireEvent.click(await screen.findByRole("option", { name: "Qwen Code" }));
    unmount();

    renderModal();
    const input = screen.getByPlaceholderText(/ask anything/i);
    fireEvent.change(input, { target: { value: "/grill-me Need support" } });
    fireEvent.click(screen.getByRole("button", { name: /^launch$/i }));

    await waitFor(() => expect(api.createRun).toHaveBeenCalledTimes(1));
    expect(api.createRun).toHaveBeenCalledWith(
      expect.objectContaining({ engine: "qwen" }),
    );
  });

  it("stays open with an inline error and keeps the prompt when launch fails", async () => {
    vi.mocked(api.createRun).mockRejectedValueOnce(new Error("Daemon offline"));
    const { onClose } = renderModal();
    const input = screen.getByPlaceholderText(/ask anything/i);
    fireEvent.change(input, { target: { value: "Run checks" } });
    fireEvent.click(screen.getByRole("button", { name: /^launch$/i }));

    expect(await screen.findByText(/could not start: daemon offline/i)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText(/ask anything/i)).toHaveValue("Run checks");
  });

  it("starts from a seed: prompt, page context and project", async () => {
    renderModal({
      seed: { nonce: 1, prompt: "Summarise this", attachContext: true, projectId: "p2" },
      pageContext: { kind: "pr", label: "PR #7", contextLine: "Context: PR #7 in workbench" },
    });
    const input = screen.getByPlaceholderText(/ask anything/i);
    expect(input).toHaveValue("Summarise this");
    expect(screen.getByRole("button", { name: /PR #7/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /bop-bd/ })).toBeInTheDocument();
  });

  it("goes back to search on Backspace in an empty box", () => {
    const onBack = vi.fn();
    renderModal({ onBack });
    fireEvent.keyDown(screen.getByPlaceholderText(/ask anything/i), { key: "Backspace" });
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("a seeded open starts clean and leaves the saved draft alone until edited", () => {
    const skill = { id: "s1", name: "grill-me", namespace: "", command: "/grill-me", description: "", argument_hint: "", category: "", source_path: "" };
    saveQuickPromptDraft({ prompt: "old draft", skill, homeDir: true, projectIdOverride: undefined, attachContext: false });
    renderModal({ seed: { nonce: 3, prompt: "fix lint" } });
    const box = screen.getByPlaceholderText(/ask anything/i);
    expect(box).toHaveValue("fix lint");
    expect(screen.queryByText("/grill-me")).not.toBeInTheDocument();
    expect(screen.queryByText("Home directory")).not.toBeInTheDocument();
    expect(loadQuickPromptDraft()?.prompt).toBe("old draft");
    fireEvent.change(box, { target: { value: "fix lint now" } });
    expect(loadQuickPromptDraft()?.prompt).toBe("fix lint now");
  });

  it("a bare open still restores the saved draft", () => {
    saveQuickPromptDraft({ prompt: "keep me", skill: null, homeDir: false, projectIdOverride: undefined, attachContext: false });
    renderModal();
    expect(screen.getByPlaceholderText(/ask anything/i)).toHaveValue("keep me");
    expect(loadQuickPromptDraft()?.prompt).toBe("keep me");
  });
});
