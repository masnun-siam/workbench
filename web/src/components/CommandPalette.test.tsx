import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { ConfirmProvider } from "../lib/confirm";
import { clearPaletteActions, usePaletteActions, type PaletteCommand } from "../lib/paletteActions";
import { clearQuickPromptDraft } from "../lib/quickPromptDraft";
import { ToastProvider } from "../lib/toast";
import type { AttentionItem, ProjectRecord, SkillSummary } from "../types";
import { CommandPalette, type PaletteOpenRequest } from "./CommandPalette";

vi.mock("../api", () => ({
  api: {
    listAgents: vi.fn(),
    listSkills: vi.fn(),
    createRun: vi.fn(),
    frontdoorMention: vi.fn(),
    mentionFiles: vi.fn(),
    globalSearch: vi.fn(),
    searchSlackMessages: vi.fn(),
    jevRoute: vi.fn(),
    rerunFailedChecks: vi.fn(),
  },
}));

const projects: ProjectRecord[] = [
  { id: "p1", name: "workbench", path: "/tmp/workbench", kind: "repo", discovered_auto: 0, pinned: 0, created_at: "2026-01-01T00:00:00Z" },
];

const failingPr: AttentionItem = {
  key: "pr-ci-7",
  kind: "pr_failing_ci",
  severity: "urgent",
  notify: true,
  title: "PR #7 has failing checks",
  subtitle: "lint",
  timestamp: "2026-12-21T10:00:00Z",
  project_id: "p1",
  pr_number: 7,
  dismissed: false,
};

function PageActions({ commands }: { commands: PaletteCommand[] }) {
  usePaletteActions("page", commands);
  return null;
}

const grill: SkillSummary = {
  id: "s1",
  name: "grill-me",
  namespace: "",
  command: "/grill-me",
  description: "Interview the user",
  argument_hint: "",
  category: "",
  source_path: "",
};

function renderPalette(
  opts: { request?: PaletteOpenRequest; commands?: PaletteCommand[]; attention?: AttentionItem[]; onViewChange?: (v: "search" | "agent") => void } = {},
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = vi.fn();
  const onNavigate = vi.fn();
  const onOpenAttentionItem = vi.fn();
  render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <ConfirmProvider>
          <PageActions commands={opts.commands ?? []} />
          <CommandPalette
            open
            onClose={onClose}
            request={opts.request ?? { nonce: 1, view: "search" }}
            projects={projects}
            skills={[grill]}
            onViewChange={opts.onViewChange}
            slackTemplates={[]}
            pinnedActions={[]}
            attentionItems={opts.attention ?? []}
            pageContext={null}
            globalProjectId="p1"
            defaultEngine="claude"
            defaultPermissionMode="accept-edits"
            onNavigate={onNavigate}
            onRunSkill={vi.fn()}
            onSelectSlackTemplate={vi.fn()}
            onSelectProject={vi.fn()}
            onOpenAttentionItem={onOpenAttentionItem}
          />
        </ConfirmProvider>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { onClose, onNavigate, onOpenAttentionItem };
}

const input = () => screen.getByRole("combobox", { name: "Search commands" });

describe("CommandPalette", () => {
  beforeEach(() => {
    localStorage.clear();
    clearQuickPromptDraft();
    clearPaletteActions();
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
    // The composer's skill chip measures itself.
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    vi.mocked(api.listAgents).mockResolvedValue([]);
    vi.mocked(api.listSkills).mockResolvedValue([]);
    vi.mocked(api.globalSearch).mockResolvedValue([]);
    vi.mocked(api.searchSlackMessages).mockResolvedValue([]);
    vi.mocked(api.jevRoute).mockResolvedValue({ id: null, confidence: 0 } as never);
    vi.mocked(api.rerunFailedChecks).mockResolvedValue({ rerun: ["lint"], errors: [] });
  });

  it("shows this page's actions and Needs-you before you type", () => {
    const run = vi.fn();
    renderPalette({ commands: [{ id: "pr-copy", label: "Copy PR link", run }], attention: [failingPr] });
    expect(screen.getByRole("group", { name: "On this page" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Needs you" })).toHaveTextContent("PR #7 has failing checks");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("finds a page by fuzzy match", () => {
    const { onNavigate } = renderPalette();
    fireEvent.change(input(), { target: { value: "stng" } });
    const first = screen.getAllByRole("option")[0];
    expect(first).toHaveTextContent("Settings");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onNavigate).toHaveBeenCalledWith("settings");
  });

  it("asks once more before a risky action, and runs it on confirm", async () => {
    const run = vi.fn();
    const { onClose } = renderPalette({ commands: [{ id: "pr-approve", label: "Approve PR #7", confirm: "Approve PR #7", run }] });
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(run).not.toHaveBeenCalled();
    const dlg = screen.getByRole("alertdialog", { name: "Confirm action" });
    fireEvent.click(within(dlg).getByRole("button", { name: /approve pr #7/i }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  it("opens a row's actions with Tab and runs the second one", async () => {
    renderPalette({ attention: [failingPr] });
    fireEvent.keyDown(input(), { key: "Tab" });
    const list = screen.getByRole("listbox", { name: /actions for pr #7/i });
    fireEvent.keyDown(list, { key: "ArrowDown" });
    fireEvent.keyDown(list, { key: "Enter" });
    await waitFor(() => expect(api.rerunFailedChecks).toHaveBeenCalledWith("p1", 7));
  });

  it("runs the alternate action on ⌘↵", async () => {
    renderPalette({ attention: [failingPr] });
    fireEvent.keyDown(input(), { key: "Enter", metaKey: true });
    await waitFor(() => expect(api.rerunFailedChecks).toHaveBeenCalledWith("p1", 7));
  });

  it("never dead-ends: an unmatched query offers Ask an agent, which opens the composer with it", () => {
    renderPalette();
    fireEvent.change(input(), { target: { value: "why is the deploy slow" } });
    const options = screen.getAllByRole("option");
    expect(options[0]).toHaveTextContent("Ask an agent");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(screen.getByPlaceholderText(/ask anything/i)).toHaveValue("why is the deploy slow");
  });

  it("? switches straight to the composer, and Backspace in the empty box returns to search", () => {
    renderPalette();
    fireEvent.change(input(), { target: { value: "?" } });
    const box = screen.getByPlaceholderText(/ask anything/i);
    fireEvent.keyDown(box, { key: "Backspace" });
    expect(input()).toBeInTheDocument();
  });

  it("opens in the composer when asked to (⌘/)", () => {
    renderPalette({ request: { nonce: 2, view: "agent", seed: { prompt: "hello" } } });
    expect(screen.getByPlaceholderText(/ask anything/i)).toHaveValue("hello");
  });

  it("a prefix narrows the scope and shows as a chip", () => {
    renderPalette();
    fireEvent.change(input(), { target: { value: "@" } });
    expect(screen.getByText("Projects")).toBeInTheDocument();
    expect(input()).toHaveValue("");
    expect(screen.getAllByRole("option")[0]).toHaveTextContent("workbench");
    fireEvent.keyDown(input(), { key: "Backspace" });
    expect(screen.queryByText("Projects")).not.toBeInTheDocument();
  });

  it("⌘↵ on a skill opens the composer with that skill, and keeps the palette open", () => {
    const { onClose } = renderPalette();
    fireEvent.change(input(), { target: { value: "/grill" } });
    fireEvent.keyDown(input(), { key: "Enter", metaKey: true });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("combobox", { name: "Search commands" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^launch$/i })).toBeInTheDocument();
    expect(screen.getAllByText(/grill-me/).length).toBeGreaterThan(0);
  });

  it("Tab → Ask an agent in this project opens the composer for that project", () => {
    const { onClose } = renderPalette();
    fireEvent.change(input(), { target: { value: "@workbench" } });
    fireEvent.keyDown(input(), { key: "Tab" });
    const list = screen.getByRole("listbox", { name: /actions for workbench/i });
    fireEvent.click(within(list).getByRole("option", { name: /ask an agent in this project/i }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText(/ask anything/i)).toBeInTheDocument();
  });

  it("reports the visible view, so ⌘/ and ⌘⇧K can toggle against it", () => {
    const onViewChange = vi.fn();
    renderPalette({ onViewChange });
    fireEvent.change(input(), { target: { value: "?" } });
    expect(onViewChange).toHaveBeenLastCalledWith("agent");
    fireEvent.keyDown(screen.getByPlaceholderText(/ask anything/i), { key: "Backspace" });
    expect(onViewChange).toHaveBeenLastCalledWith("search");
  });
});
