import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RunDetailView } from "./RunDetailView";
import { ConfirmProvider } from "../lib/confirm";
import { ToastProvider } from "../lib/toast";
import { api } from "../api";
import type { PendingQuestion, RunRecord } from "../types";

vi.mock("../api", () => ({
  ApiError: class ApiError extends Error {
    status: number;
    constructor(message: string, status = 500) {
      super(message);
      this.status = status;
    }
  },
  withAuthQuery: (url: string) => url,
  api: {
    getRun: vi.fn(),
    getQuestionHint: vi.fn().mockResolvedValue(null),
    replyRun: vi.fn(),
    cancelRun: vi.fn(),
    openRunTerminal: vi.fn(),
    updateRun: vi.fn(),
    frontdoorMention: vi.fn(),
    listSkills: vi.fn().mockResolvedValue([]),
    getDictationStatus: vi.fn().mockResolvedValue({ available: false }),
    listAgents: vi.fn().mockResolvedValue([]),
  },
}));

class FakeEventSource {
  addEventListener = vi.fn();
  removeEventListener = vi.fn();
  close = vi.fn();
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
}

function makeRun(pendingQuestion: PendingQuestion): RunRecord {
  return {
    id: "run-1",
    project_id: "proj-1",
    repo_path: "/tmp/repo",
    engine: "claude",
    mode: "interactive",
    permission_mode: "auto",
    status: "interactive",
    activity: "blocked",
    pty_session_id: "pty-1",
    title: "Test run",
    prompt: "Do something",
    pending_question_json: JSON.stringify(pendingQuestion),
    created_at: "2026-12-17T10:00:00Z",
    pinned: 0,
  };
}

function renderView() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <ConfirmProvider>
          <RunDetailView
            runId="run-1"
            onOpenPty={vi.fn()}
            onRunUpdated={vi.fn()}
          />
        </ConfirmProvider>
      </ToastProvider>
    </QueryClientProvider>
  );
}

describe("RunDetailView Pretty view pending question free-text input", () => {
  const originalEventSource = globalThis.EventSource;

  beforeEach(() => {
    vi.clearAllMocks();
    // @ts-expect-error minimal test stub
    globalThis.EventSource = FakeEventSource;
  });

  afterEach(() => {
    globalThis.EventSource = originalEventSource;
  });

  it("shows a free-text input inside the pending question card for single-choice questions and submits manual input", async () => {
    const pq: PendingQuestion = {
      source: "AskUserQuestion",
      question: "Which database should we use?",
      options: [
        { label: "SQLite", description: "Embedded" },
        { label: "Postgres", description: "Server" },
      ],
      multi_select: false,
    };
    const run = makeRun(pq);
    vi.mocked(api.getRun).mockResolvedValue(run);
    vi.mocked(api.replyRun).mockResolvedValue({ ...run, pending_question_json: null });

    renderView();

    const questionText = await screen.findByText("Which database should we use?");
    const card = questionText.closest("div.rounded-xl");
    expect(card).not.toBeNull();

    // User symptom: there is no free-text input field in the Pretty view question card.
    const freeTextInput = within(card as HTMLElement).getByRole("textbox");
    const user = userEvent.setup();
    await user.type(freeTextInput, "Use DuckDB instead");
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(api.replyRun).toHaveBeenCalledWith("run-1", "Use DuckDB instead", undefined, true);
    });
  });

  it("shows a free-text input inside the pending question card for multi-choice questions and submits picks + custom text", async () => {
    const pq: PendingQuestion = {
      source: "AskUserQuestion",
      question: "Which features should we enable?",
      options: [
        { label: "Auth" },
        { label: "Billing" },
      ],
      multi_select: true,
    };
    const run = makeRun(pq);
    vi.mocked(api.getRun).mockResolvedValue(run);
    vi.mocked(api.replyRun).mockResolvedValue({ ...run, pending_question_json: null });

    renderView();

    const questionText = await screen.findByText("Which features should we enable?");
    const card = questionText.closest("div.rounded-xl");
    expect(card).not.toBeNull();

    const user = userEvent.setup();
    await user.click(within(card as HTMLElement).getByRole("button", { name: "Auth" }));
    const freeTextInput = within(card as HTMLElement).getByRole("textbox");
    await user.type(freeTextInput, "Audit logs");
    await user.click(within(card as HTMLElement).getByRole("button", { name: "Next" }));

    await waitFor(() => {
      expect(api.replyRun).toHaveBeenCalledWith("run-1", "Audit logs", [0], true);
    });
  });

  it("does not show a free-text input for qwen_approval allow/deny prompts", async () => {
    const pq: PendingQuestion = {
      source: "qwen_approval",
      question: "Allow running bash command?",
      options: [
        { label: "Allow" },
        { label: "Deny" },
      ],
    };
    const run = makeRun(pq);
    vi.mocked(api.getRun).mockResolvedValue(run);

    renderView();

    const questionText = await screen.findByText("Allow running bash command?");
    const card = questionText.closest("div.rounded-xl");
    expect(card).not.toBeNull();
    expect(within(card as HTMLElement).queryByRole("textbox")).not.toBeInTheDocument();
  });
});
