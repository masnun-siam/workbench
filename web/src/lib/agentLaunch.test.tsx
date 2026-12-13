import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { PermissionMode, RunRecord } from "../types";
import { OPEN_RUN_EVENT, useAgentLaunch, type AgentLaunch } from "./agentLaunch";
import { ConfirmProvider } from "./confirm";
import { ToastProvider } from "./toast";

const RUN = { id: "run-42", title: "review-pr" } as RunRecord;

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

function launch(mode: PermissionMode, start: AgentLaunch["start"]) {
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
    });
  });
  return result;
}

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

beforeEach(() => vi.restoreAllMocks());
afterEach(() => vi.restoreAllMocks());

describe.each<PermissionMode>(["plan", "accept-edits"])("mode %s", (mode) => {
  it("starts at once and shows the Started toast; Open run dispatches the run id", async () => {
    setup();
    const start = vi.fn().mockResolvedValue(RUN);
    const opened = vi.fn();
    window.addEventListener(OPEN_RUN_EVENT, opened);
    const result = launch(mode, start);
    expect(start).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    await expect(result).resolves.toBe(RUN);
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
    if (how === "cancel") fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    else fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await expect(result).resolves.toBeNull();
    expect(start).not.toHaveBeenCalled();
  });

  it("start() rejecting shows the error in the dialog with Retry", async () => {
    setup();
    const start = vi.fn().mockRejectedValueOnce(new Error("engine busy")).mockResolvedValueOnce(RUN);
    const result = launch(mode, start);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await settle();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("engine busy")).toHaveAttribute("role", "alert");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await expect(result).resolves.toBe(RUN);
    expect(start).toHaveBeenCalledTimes(2);
  });
});
