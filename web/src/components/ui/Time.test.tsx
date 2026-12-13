import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Time, TICK_MS } from "./Time";
import { LONG_PRESS_MS, TOOLTIP_DELAY_MS } from "./Tooltip";

const ORIGINAL_TZ = process.env.TZ;

beforeEach(() => {
  process.env.TZ = "Asia/Dhaka";
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 13, 20, 0, 0));
});
afterEach(() => {
  vi.useRealTimers();
  process.env.TZ = ORIGINAL_TZ;
});

describe("<Time>", () => {
  it("renders a <time dateTime> with the relative text", () => {
    const d = new Date(2026, 11, 13, 19, 55, 0);
    render(<Time value={d} />);
    const el = screen.getByText("5m ago");
    expect(el.tagName).toBe("TIME");
    expect(el).toHaveAttribute("datetime", d.toISOString());
  });

  it("shows the full form on hover and on keyboard focus", () => {
    render(<Time value={new Date(2026, 11, 13, 18, 29, 7)} />);
    const el = screen.getByText("1h ago");
    fireEvent.mouseEnter(el);
    act(() => vi.advanceTimersByTime(TOOLTIP_DELAY_MS));
    expect(screen.getByRole("tooltip")).toHaveTextContent("13 Dec 2026, 18:29:07 (Asia/Dhaka)");
    expect(el).toHaveAttribute("aria-describedby", screen.getByRole("tooltip").id);
    fireEvent.mouseLeave(el);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.keyDown(document, { key: "Tab" });
    act(() => el.focus());
    act(() => vi.advanceTimersByTime(TOOLTIP_DELAY_MS));
    expect(screen.getByRole("tooltip")).toBeInTheDocument();
  });

  it("shows the full form after a long-press on touch, not after a tap", () => {
    render(<Time value={new Date(2026, 11, 13, 18, 29, 7)} />);
    const el = screen.getByText("1h ago");
    fireEvent.touchStart(el);
    fireEvent.touchEnd(el);
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.touchStart(el);
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(screen.getByRole("tooltip")).toHaveTextContent("18:29:07");
  });

  it("refreshes the relative text on the shared 30 s tick", () => {
    render(
      <>
        <Time value={new Date(2026, 11, 13, 19, 59, 20)} />
        <Time value={new Date(2026, 11, 13, 19, 58, 20)} />
      </>,
    );
    expect(screen.getByText("just now")).toBeInTheDocument();
    expect(screen.getByText("1m ago")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(TICK_MS));
    expect(screen.queryByText("just now")).toBeNull();
    expect(screen.getAllByText("1m ago")).toHaveLength(1);
    expect(screen.getByText("2m ago")).toBeInTheDocument();
  });

  it("renders — for an invalid date", () => {
    render(<Time value="nope" />);
    expect(screen.getByText("—")).toBeInTheDocument();
  });
});
