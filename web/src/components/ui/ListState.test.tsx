import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EmptyState, ErrorState, NoResults } from "./ListState";
import { ListSkeleton } from "./Skeleton";

describe("list states", () => {
  it("ListSkeleton renders the rows hidden from screen readers, with a status text and reduced-motion pulse", () => {
    render(<ListSkeleton rows={3} />);
    const rows = screen.getByTestId("list-skeleton");
    expect(rows).toHaveAttribute("aria-hidden", "true");
    expect(rows.children).toHaveLength(3);
    expect(rows.children[0]).toHaveClass("motion-safe:animate-pulse");
    expect(screen.getByRole("status")).toHaveTextContent("Loading…");
  });

  it("EmptyState shows title, body and action", () => {
    render(<EmptyState title="No runs yet" body="Start one from Make." action={<button>New run</button>} />);
    expect(screen.getByText("No runs yet")).toBeVisible();
    expect(screen.getByText("Start one from Make.")).toBeVisible();
    expect(screen.getByRole("button", { name: "New run" })).toBeVisible();
  });

  it("NoResults names the query and clears it", () => {
    const onClear = vi.fn();
    render(<NoResults query="flaky" onClear={onClear} />);
    expect(screen.getByText("No results for “flaky”")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("ErrorState shows the message as an alert with Retry, and no Retry without a handler", () => {
    const onRetry = vi.fn();
    const { rerender } = render(<ErrorState message="slackcli did not return JSON" onRetry={onRetry} />);
    expect(screen.getByRole("alert")).toHaveTextContent("slackcli did not return JSON");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    rerender(<ErrorState message="x" />);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });
});
