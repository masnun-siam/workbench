import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Switch } from "./Switch";

function Controlled({ disabled = false }: { disabled?: boolean }) {
  const [on, setOn] = useState(false);
  return <Switch checked={on} onChange={setOn} label="Notifications" description="Ping me" disabled={disabled} />;
}

describe("Switch", () => {
  it("is a labelled switch with aria-checked, a visible label and the hit-target class", () => {
    render(<Controlled />);
    const sw = screen.getByRole("switch", { name: "Notifications" });
    expect(sw).toHaveAttribute("aria-checked", "false");
    expect(sw).toHaveClass("hit-target");
    expect(screen.getByText("Notifications")).toBeVisible();
    expect(sw).toHaveAccessibleDescription("Ping me");
  });

  it("toggles on click, Space and Enter", () => {
    render(<Controlled />);
    const sw = screen.getByRole("switch");
    fireEvent.click(sw);
    expect(sw).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(sw, { key: " " });
    expect(sw).toHaveAttribute("aria-checked", "false");
    fireEvent.keyDown(sw, { key: "Enter" });
    expect(sw).toHaveAttribute("aria-checked", "true");
  });

  it("does nothing when disabled", () => {
    const onChange = vi.fn();
    render(<Switch checked={false} onChange={onChange} label="Off" disabled />);
    const sw = screen.getByRole("switch");
    fireEvent.click(sw);
    fireEvent.keyDown(sw, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();
  });
});
