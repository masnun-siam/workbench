import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialog } from "./Dialog";
import { Tooltip, TOOLTIP_DELAY_MS, LONG_PRESS_MS } from "./Tooltip";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("Tooltip", () => {
  it("shows on hover after a delay, with role tooltip and aria-describedby", () => {
    render(
      <Tooltip content="Full text">
        <button>Hover me</button>
      </Tooltip>,
    );
    const btn = screen.getByText("Hover me");
    fireEvent.mouseEnter(btn);
    expect(screen.queryByRole("tooltip")).toBeNull();
    act(() => vi.advanceTimersByTime(TOOLTIP_DELAY_MS));
    const tip = screen.getByRole("tooltip");
    expect(tip).toHaveTextContent("Full text");
    expect(btn).toHaveAttribute("aria-describedby", tip.id);
    fireEvent.mouseLeave(btn);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("does not show on a focus moved by code before any key press (dialog initial focus)", () => {
    render(
      <Tooltip content="Tip">
        <button>Target</button>
      </Tooltip>,
    );
    fireEvent.pointerDown(document.body);
    const btn = screen.getByText("Target");
    act(() => btn.focus());
    act(() => vi.advanceTimersByTime(TOOLTIP_DELAY_MS));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("shows on focus and on a long-press", () => {
    render(
      <Tooltip content="Tip">
        <button>Target</button>
      </Tooltip>,
    );
    const btn = screen.getByText("Target");
    fireEvent.keyDown(document, { key: "Tab" });
    act(() => btn.focus());
    act(() => vi.advanceTimersByTime(TOOLTIP_DELAY_MS));
    expect(screen.getByRole("tooltip")).toBeInTheDocument();
    act(() => btn.blur());
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.touchStart(btn);
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(screen.getByRole("tooltip")).toBeInTheDocument();
    fireEvent.touchStart(document.body);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("Escape dismisses it without closing the dialog beneath", () => {
    const onClose = vi.fn();
    render(
      <Dialog open onClose={onClose} label="Dialog">
        <input aria-label="Name" />
        <Tooltip content="Tip">
          <button>Inside</button>
        </Tooltip>
      </Dialog>,
    );
    const btn = screen.getByText("Inside");
    fireEvent.mouseEnter(btn);
    act(() => vi.advanceTimersByTime(TOOLTIP_DELAY_MS));
    expect(screen.getByRole("tooltip")).toBeInTheDocument();
    fireEvent.keyDown(btn, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(btn, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
