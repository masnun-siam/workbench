import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider, useToast, type ToastApi } from "./toast";

let api: ToastApi;
function Grab() {
  api = useToast();
  return <div id="app-content">app</div>;
}

function setup() {
  render(
    <ToastProvider>
      <Grab />
    </ToastProvider>,
  );
}

/** Let pending promise callbacks run under fake timers. */
async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("toasts", () => {
  it("renders in a region outside the app root, info as status and error as alert", () => {
    setup();
    act(() => {
      api.info("Saved");
      api.error("Failed to save");
    });
    const region = document.querySelector("[data-toast-region]")!;
    expect(region.parentElement).toBe(document.body);
    expect(region.contains(document.getElementById("app-content"))).toBe(false);
    expect(screen.getByRole("status")).toHaveTextContent("Saved");
    expect(screen.getByRole("alert")).toHaveTextContent("Failed to save");
  });

  it("shows at most 3; the rest wait and appear as others leave", () => {
    setup();
    act(() => {
      for (const n of [1, 2, 3, 4]) api.error(`e${n}`);
    });
    expect(screen.getAllByRole("alert")).toHaveLength(3);
    expect(screen.queryByText("e4")).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "Dismiss" })[0]);
    expect(screen.getByText("e4")).toBeInTheDocument();
  });

  it("info auto-dismisses after 3.2 s and runs its action", () => {
    setup();
    const onClick = vi.fn();
    act(() => {
      api.info("Started", { label: "Open run", onClick });
    });
    act(() => vi.advanceTimersByTime(3100));
    expect(screen.getByText("Started")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open run" }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Started")).toBeNull();

    act(() => {
      api.info("Bye");
    });
    act(() => vi.advanceTimersByTime(3200));
    expect(screen.queryByText("Bye")).toBeNull();
  });

  it("hover and keyboard focus pause the timer", () => {
    setup();
    act(() => {
      api.info("Hold");
    });
    const toast = screen.getByRole("status");
    fireEvent.mouseEnter(toast);
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.getByText("Hold")).toBeInTheDocument();
    fireEvent.mouseLeave(toast);
    fireEvent.focus(screen.getByRole("button", { name: "Dismiss" }));
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.getByText("Hold")).toBeInTheDocument();
    fireEvent.blur(screen.getByRole("button", { name: "Dismiss" }));
    act(() => vi.advanceTimersByTime(3200));
    expect(screen.queryByText("Hold")).toBeNull();
  });

  it("error stays until dismissed, and Retry calls the retry once and dismisses", async () => {
    setup();
    const retry = vi.fn().mockResolvedValue(undefined);
    act(() => {
      api.error("Cancel failed", retry);
    });
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await flush();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("undo stays 8 s; Undo calls onUndo once (a second press is ignored) and dismisses on success", async () => {
    setup();
    let resolveUndo!: () => void;
    const onUndo = vi.fn(() => new Promise<void>((r) => (resolveUndo = r)));
    act(() => {
      api.undo({ message: "Archived", onUndo });
    });
    act(() => vi.advanceTimersByTime(7900));
    expect(screen.getByText("Archived")).toBeInTheDocument();
    const undo = screen.getByRole("button", { name: "Undo" });
    fireEvent.click(undo);
    fireEvent.click(undo);
    expect(onUndo).toHaveBeenCalledTimes(1);
    resolveUndo();
    await flush();
    expect(screen.queryByText("Archived")).toBeNull();

    act(() => {
      api.undo({ message: "Gone", onUndo: vi.fn() });
    });
    act(() => vi.advanceTimersByTime(8000));
    expect(screen.queryByText("Gone")).toBeNull();
  });

  it("onUndo rejecting turns the toast into an error with Retry that calls onUndo again", async () => {
    setup();
    const onUndo = vi.fn().mockRejectedValueOnce(new Error("server down")).mockResolvedValueOnce(undefined);
    act(() => {
      api.undo({ message: "Deleted", onUndo });
    });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await flush();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Undo failed: server down");
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await flush();
    expect(onUndo).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("useToast outside the provider throws a clear error", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<Grab />)).toThrow(/ToastProvider/);
    spy.mockRestore();
  });
});
