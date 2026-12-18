import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { AgentHealthReport, PermissionMode, RunRecord } from "../types";
import { buildFallbackOptions, OPEN_RUN_EVENT, useAgentLaunch, type AgentLaunch } from "./agentLaunch";
import { ConfirmProvider } from "./confirm";
import { ToastProvider } from "./toast";

const RUN = { id: "run-42", title: "review-pr" } as RunRecord;

const HEALTHY_CLAUDE: AgentHealthReport = {
  checked_at: "2026-12-17T00:00:00Z",
  agents: [
    { id: "claude", label: "Claude Code", healthy: true, binary_ok: true, reachable: true, latency_ms: 40 },
    { id: "agy", label: "Antigravity", healthy: true, binary_ok: true, reachable: true, latency_ms: 70 },
  ],
  target: { engine: "claude", healthy: true },
};

const UNREACHABLE_OPENCODE: AgentHealthReport = {
  checked_at: "2026-12-17T00:00:00Z",
  agents: [
    { id: "claude", label: "Claude Code", healthy: true, binary_ok: true, reachable: true, latency_ms: 42 },
    { id: "agy", label: "Antigravity", healthy: false, binary_ok: false, reachable: false, reason: "`agy` CLI not found in PATH" },
    {
      id: "opencode",
      label: "opencode",
      healthy: true,
      binary_ok: true,
      reachable: true,
      endpoints: [
        {
          id: "local",
          name: "Local Ollama",
          base_url: "http://127.0.0.1:11434/v1",
          models: ["gemma4"],
          healthy: false,
          latency_ms: 2,
          reason: "Connection refused",
        },
        {
          id: "or",
          name: "OpenRouter",
          base_url: "https://openrouter.ai/api/v1",
          models: ["qwen3"],
          healthy: true,
          latency_ms: 120,
        },
      ],
    },
  ],
  target: {
    engine: "opencode",
    model: "local/gemma4",
    healthy: false,
    reason: "Endpoint 'Local Ollama' (http://127.0.0.1:11434/v1) is unreachable: Connection refused",
  },
};

let launchFn: ReturnType<typeof useAgentLaunch>;
function Grab() {
  launchFn = useAgentLaunch();
  return null;
}

function setup() {
  render(
    <ToastProvider>
      <ConfirmProvider>
        <Grab />
      </ConfirmProvider>
    </ToastProvider>,
  );
}

function launch(mode: PermissionMode, start: AgentLaunch["start"], extra: Partial<AgentLaunch> = {}) {
  let result!: Promise<RunRecord | null>;
  act(() => {
    result = launchFn({
      title: "review-pr",
      mode,
      skillOrPrompt: "/review-pr",
      args: "--fix 12",
      repo: "masnun/workbench",
      engine: "claude",
      start,
      ...extra,
    });
  });
  return result;
}

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(api, "agentHealth").mockResolvedValue(HEALTHY_CLAUDE);
});
afterEach(() => vi.restoreAllMocks());

describe.each<PermissionMode>(["plan", "accept-edits"])("mode %s", (mode) => {
  it("starts at once and shows the Started toast; Open run dispatches the run id", async () => {
    setup();
    const start = vi.fn().mockResolvedValue(RUN);
    const opened = vi.fn();
    window.addEventListener(OPEN_RUN_EVENT, opened);
    const result = launch(mode, start);
    await expect(result).resolves.toBe(RUN);
    expect(start).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    await settle();
    expect(screen.getByRole("status")).toHaveTextContent("Started review-pr");
    fireEvent.click(screen.getByRole("button", { name: "Open run" }));
    expect((opened.mock.calls[0][0] as CustomEvent).detail).toEqual({ id: "run-42" });
    window.removeEventListener(OPEN_RUN_EVENT, opened);
  });

  it("Cancel calls api.cancelRun, and a failure shows an error toast with Retry", async () => {
    setup();
    const cancel = vi
      .spyOn(api, "cancelRun")
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ cancelled: true });
    await launch(mode, vi.fn().mockResolvedValue(RUN));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await settle();
    expect(cancel).toHaveBeenCalledWith("run-42");
    expect(screen.getByRole("alert")).toHaveTextContent("Could not cancel review-pr: offline");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("start() rejecting shows an error toast with Retry", async () => {
    setup();
    const start = vi.fn().mockRejectedValueOnce(new Error("repo missing")).mockResolvedValueOnce(RUN);
    await expect(launch(mode, start)).resolves.toBeNull();
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not start review-pr: repo missing");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();
    expect(start).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("status")).toHaveTextContent("Started review-pr");
  });
});

describe.each<PermissionMode>(["bypass", "auto"])("mode %s", (mode) => {
  it("shows skill, args, repo, engine and mode; start() is not called before Confirm", async () => {
    setup();
    const start = vi.fn().mockResolvedValue(RUN);
    const result = launch(mode, start);
    await settle();
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("/review-pr");
    expect(dialog).toHaveTextContent("--fix 12");
    expect(dialog).toHaveTextContent("masnun/workbench");
    expect(dialog).toHaveTextContent("claude");
    expect(dialog).toHaveTextContent(mode === "bypass" ? "Bypass permissions" : "Auto");
    expect(start).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await expect(result).resolves.toBe(RUN);
    expect(start).toHaveBeenCalledTimes(1);
    await settle();
    expect(screen.getByRole("status")).toHaveTextContent("Started review-pr");
  });

  it.each(["cancel", "escape"])("never calls start() after %s", async (how) => {
    setup();
    const start = vi.fn().mockResolvedValue(RUN);
    const result = launch(mode, start);
    await settle();
    if (how === "cancel") fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    else fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await expect(result).resolves.toBeNull();
    expect(start).not.toHaveBeenCalled();
  });

  it("start() rejecting shows the error in the dialog with Retry", async () => {
    setup();
    const start = vi.fn().mockRejectedValueOnce(new Error("engine busy")).mockResolvedValueOnce(RUN);
    const result = launch(mode, start);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await settle();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("engine busy")).toHaveAttribute("role", "alert");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await expect(result).resolves.toBe(RUN);
    expect(start).toHaveBeenCalledTimes(2);
  });
});

describe("pre-launch agent healthcheck", () => {
  it("builds fallback options with healthy agents, healthy endpoint models, and start-anyway last", () => {
    const opts = buildFallbackOptions(UNREACHABLE_OPENCODE, "opencode", "local/gemma4");
    expect(opts.map((o) => ({ label: o.label, choice: o.choice, healthy: o.healthy }))).toEqual([
      { label: "Claude Code", choice: { engine: "claude" }, healthy: true },
      { label: "opencode · or/qwen3", choice: { engine: "opencode", model: "or/qwen3" }, healthy: true },
      { label: "opencode · local/gemma4 (start anyway)", choice: { engine: "opencode", model: "local/gemma4" }, healthy: false },
    ]);
  });

  it("prompts to switch agent when target is unreachable and passes chosen fallback to start()", async () => {
    vi.spyOn(api, "agentHealth").mockResolvedValue(UNREACHABLE_OPENCODE);
    setup();
    const start = vi.fn().mockResolvedValue(RUN);
    const result = launch("accept-edits", start, { engine: "opencode", model: "local/gemma4" });
    await settle();

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("opencode · local/gemma4 is unreachable");
    expect(dialog).toHaveTextContent("Connection refused");
    expect(start).not.toHaveBeenCalled();

    // Pick the healthy opencode OpenRouter model instead of the default first option (Claude Code)
    fireEvent.click(screen.getByLabelText(/opencode · or\/qwen3/));
    fireEvent.click(screen.getByRole("button", { name: "Start" }));

    await expect(result).resolves.toBe(RUN);
    expect(start).toHaveBeenCalledWith({ engine: "opencode", model: "or/qwen3" });
  });

  it("cancelling the unreachable dialog does not start the run", async () => {
    vi.spyOn(api, "agentHealth").mockResolvedValue(UNREACHABLE_OPENCODE);
    setup();
    const start = vi.fn().mockResolvedValue(RUN);
    const result = launch("accept-edits", start, { engine: "opencode", model: "local/gemma4" });
    await settle();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await expect(result).resolves.toBeNull();
    expect(start).not.toHaveBeenCalled();
  });

  it("fails open when the healthcheck request itself throws", async () => {
    vi.spyOn(api, "agentHealth").mockRejectedValue(new Error("network blip"));
    setup();
    const start = vi.fn().mockResolvedValue(RUN);
    await expect(launch("accept-edits", start)).resolves.toBe(RUN);
    expect(start).toHaveBeenCalledTimes(1);
  });
});
