import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { IconButton } from "./IconButton";
import { TOOLTIP_DELAY_MS } from "./Tooltip";

describe("IconButton", () => {
  it("uses its label as the accessible name and the tooltip, and has the hit-target size", () => {
    vi.useFakeTimers();
    const onClick = vi.fn();
    render(
      <IconButton label="Delete note" onClick={onClick}>
        <svg aria-hidden />
      </IconButton>,
    );
    const btn = screen.getByRole("button", { name: "Delete note" });
    expect(btn).toHaveClass("hit-target");
    fireEvent.mouseEnter(btn);
    act(() => vi.advanceTimersByTime(TOOLTIP_DELAY_MS));
    expect(screen.getByRole("tooltip")).toHaveTextContent("Delete note");
    // The tooltip repeats the name, so it is not also a description.
    expect(btn).not.toHaveAttribute("aria-describedby");
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("disabled: no click", () => {
    const onClick = vi.fn();
    render(
      <IconButton label="Run" onClick={onClick} disabled>
        <svg aria-hidden />
      </IconButton>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(onClick).not.toHaveBeenCalled();
  });
});

// @ts-expect-error label is required
export const missingLabel = <IconButton>x</IconButton>;
