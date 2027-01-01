import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RunDetailView } from "./RunDetailView";
import { ConfirmProvider } from "../lib/confirm";
import { ToastProvider } from "../lib/toast";
import { api } from "../api";
import type { PendingQuestion, RunProxyView, RunRecord } from "../types";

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
    runProxy: vi.fn(),
    attachRunProxy: vi.fn().mockResolvedValue({}),
    detachRunProxy: vi.fn().mockResolvedValue({ ok: true }),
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

function proxyView(over: Partial<RunProxyView> = {}): RunProxyView {
  return {
    kind: "run",
    eligible: true,
    ineligible_reason: null,
    active: null,
    attachments: [],
    decisions: [],
    skipped_lines: 0,
    question: null,
    ...over,
  };
}

function attachedView(over: Partial<RunProxyView> = {}): RunProxyView {
  const a = {
    id: "px-1",
    repo_dir: "",
    coord_run_id: "run-1",
    run_id: "run-p",
    pty_id: "t9",
    status: "attached" as const,
    attached_at: "2026-12-17T10:00:00Z",
    detached_at: null,
    detach_reason: null,
    log_path: "",
  };
  return proxyView({ eligible: false, active: a, attachments: [a], ...over });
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
    vi.mocked(api.runProxy).mockResolvedValue(proxyView());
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

  const permission: PendingQuestion = {
    source: "claude_permission",
    question: "Claude wants to use `Bash`. Allow it?",
    options: [{ label: "Allow once" }, { label: "Deny" }],
    raw: { request_id: "1-2", tool_name: "Bash", input: { command: "cargo test --all" } },
  };

  it("shows what a permission prompt would run, without a free-text input", async () => {
    vi.mocked(api.getRun).mockResolvedValue(makeRun(permission));
    renderView();
    expect(await screen.findByText("cargo test --all")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Custom answer" })).not.toBeInTheDocument();
  });

  it("attaches a proxy from the header after a confirmation", async () => {
    vi.mocked(api.getRun).mockResolvedValue(makeRun(permission));
    renderView();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "More actions" }));
    expect(screen.queryByRole("menuitem", { name: /Decisions/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Attach proxy" }));
    expect(api.attachRunProxy).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "Attach" }));
    await waitFor(() => expect(api.attachRunProxy).toHaveBeenCalledWith("run-1"));
  });

  it("opens the decisions popup, which can detach the proxy", async () => {
    vi.mocked(api.getRun).mockResolvedValue(makeRun(permission));
    const base = {
      proxy_id: "px-1", received_at: "2026-12-17T10:01:00Z", issue: null, pr: null, options: [], asker_rec: null,
      jev_choice: null, jev_p: null, opus: null, answered_at: null,
    };
    vi.mocked(api.runProxy).mockResolvedValue(
      attachedView({
        question: { id: "q2", state: "held", reason: "Would publish a release" },
        decisions: [
          { ...base, id: "q2", question: "Publish?", decision: "hold", why: "Would publish a release", outcome: "held" },
          { ...base, id: "q1", question: "Which DB?", decision: "SQLite", why: "Matches the repo", outcome: "answered" },
        ],
      }),
    );
    renderView();
    expect(await screen.findByText("Held for you: Would publish a release")).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "More actions" }));
    expect(screen.queryByRole("menuitem", { name: "Attach proxy" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Decisions (2)" }));
    const dialog = await screen.findByRole("dialog", { name: "Proxy decisions" });
    expect(await within(dialog).findByText("SQLite")).toBeInTheDocument();
    expect(within(dialog).getByText("Held for you")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Detach proxy" }));
    expect(api.detachRunProxy).not.toHaveBeenCalled();
    const ask = await screen.findByRole("dialog", { name: /^Detach proxy/ });
    await user.click(within(ask).getByRole("button", { name: "Detach proxy" }));
    await waitFor(() => expect(api.detachRunProxy).toHaveBeenCalledWith("run-1"));
  });

  it("says the proxy is deciding while the card stays answerable", async () => {
    vi.mocked(api.getRun).mockResolvedValue(makeRun(permission));
    vi.mocked(api.runProxy).mockResolvedValue(attachedView({ question: { id: "q1", state: "asking", reason: null } }));
    renderView();
    expect(await screen.findByText(/Proxy is deciding/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Allow once" })).toBeEnabled();
  });
});
