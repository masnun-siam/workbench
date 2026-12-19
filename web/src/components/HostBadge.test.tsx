import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { HostBadge } from "./HostBadge";

describe("HostBadge", () => {
  it("renders nothing for the hub", () => {
    const { container } = render(<HostBadge hostName={null} hostState={null} />);
    expect(container).toBeEmptyDOMElement();
  });
  it("shows the machine name", () => {
    render(<HostBadge hostName="homelab" hostState="connected" />);
    expect(screen.getByText("homelab")).toBeInTheDocument();
    expect(screen.queryByText("offline")).toBeNull();
  });
  it("marks an offline machine", () => {
    const { container } = render(<HostBadge hostName="homelab" hostState="offline" />);
    expect(screen.getByText("offline")).toBeInTheDocument();
    expect(container.querySelector("[data-offline='true']")).not.toBeNull();
  });
});
