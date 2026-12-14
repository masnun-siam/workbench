import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StatusBadge } from "./StatusBadge";
import { RUN_FILTERS, runDisplayState } from "../lib/runDisplayState";

describe("StatusBadge", () => {
  it.each([
    ["running", undefined, false, "Live"],
    ["waiting_for_input", undefined, false, "Needs you"],
    ["interactive", "blocked", false, "Needs you"],
    ["handed_off", "working", true, "Needs you"],
    ["completed", undefined, false, "Done"],
    ["failed", undefined, false, "Failed"],
    ["cancelled", undefined, false, "Cancelled"],
  ] as const)("%s / %s / pending=%s shows %s with the raw status in the tooltip", (status, activity, pending, label) => {
    render(<StatusBadge status={status} activity={activity} hasPendingQuestion={pending} />);
    const badge = screen.getByText(label);
    expect(badge.getAttribute("title")).toContain(status.replace(/_/g, " "));
    expect(badge.querySelector("svg")).not.toBeNull();
    // Same state as the filter chip that would list this run.
    const state = runDisplayState({ status, activity, hasPendingQuestion: pending });
    expect(RUN_FILTERS.find((f) => f.id === state)?.label).toBe(label);
  });

  it.each([
    ["interactive", "idle"],
    ["interactive", "done"],
    ["handed_off", "idle"],
  ] as const)("an open terminal %s / %s shows Idle, not Done", (status, activity) => {
    render(<StatusBadge status={status} activity={activity} />);
    expect(screen.getByText("Idle").getAttribute("title")).toContain(activity);
    expect(screen.queryByText("Done")).toBeNull();
  });

  it("Cancelled and Done differ in colour and icon", () => {
    const { container } = render(
      <>
        <StatusBadge status="completed" />
        <StatusBadge status="cancelled" />
      </>,
    );
    const [done, cancelled] = Array.from(container.querySelectorAll("span[data-state]"));
    expect(done.className).not.toBe(cancelled.className);
    expect(done.querySelector("svg")?.getAttribute("class")).not.toBe(cancelled.querySelector("svg")?.getAttribute("class"));
  });

  it.each([
    ["succeeded", "Done"],
    ["lost", "Failed"],
    ["running", "Live"],
  ])("renders the Make job status %s as %s", (status, label) => {
    render(<StatusBadge status={status} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });
});
