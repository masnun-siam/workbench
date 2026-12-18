import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SegmentedControl } from "./SegmentedControl";

const OPTIONS = [
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
  { value: "system", label: "System" },
];

function Single() {
  const [v, setV] = useState("system");
  return <SegmentedControl label="Theme" options={OPTIONS} value={v} onChange={setV} />;
}

function Toggles() {
  const [vs, setVs] = useState<string[]>(["dark"]);
  return <SegmentedControl mode="toggle" label="Show" options={OPTIONS} values={vs} onChange={setVs} />;
}

describe("SegmentedControl", () => {
  it("single: a radiogroup where arrows move and select, with a tick on the selected one", () => {
    render(<Single />);
    expect(screen.getByRole("radiogroup", { name: "Theme" })).toBeInTheDocument();
    const system = screen.getByRole("radio", { name: "System" });
    expect(system).toHaveAttribute("aria-checked", "true");
    expect(system.querySelector("svg")).not.toBeNull();
    expect(screen.getByRole("radio", { name: "Dark" }).querySelector("svg")).toBeNull();
    system.focus();
    fireEvent.keyDown(system, { key: "ArrowRight" });
    const dark = screen.getByRole("radio", { name: "Dark" });
    expect(dark).toHaveAttribute("aria-checked", "true");
    expect(dark).toHaveFocus();
    fireEvent.keyDown(dark, { key: "ArrowLeft" });
    expect(screen.getByRole("radio", { name: "System" })).toHaveAttribute("aria-checked", "true");
  });

  it("toggle: aria-pressed buttons, each independent", () => {
    render(<Toggles />);
    const dark = screen.getByRole("button", { name: "Dark" });
    const light = screen.getByRole("button", { name: "Light" });
    expect(dark).toHaveAttribute("aria-pressed", "true");
    expect(light).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(light);
    expect(light).toHaveAttribute("aria-pressed", "true");
    expect(dark).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(dark);
    expect(dark).toHaveAttribute("aria-pressed", "false");
  });

  it("hideCheck omits the tick icon while keeping radiogroup selection", () => {
    function Compact() {
      const [v, setV] = useState("system");
      return <SegmentedControl label="Theme" stretch hideCheck options={OPTIONS} value={v} onChange={setV} />;
    }
    render(<Compact />);
    const system = screen.getByRole("radio", { name: "System" });
    expect(system).toHaveAttribute("aria-checked", "true");
    expect(system.querySelector("svg")).toBeNull();
  });
});
