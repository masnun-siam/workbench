import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Tabs } from "./Tabs";

function Controlled() {
  const [v, setV] = useState("general");
  return (
    <Tabs
      label="Settings sections"
      value={v}
      onChange={setV}
      tabs={[
        { id: "general", label: "General" },
        { id: "agents", label: "Agents" },
        { id: "slack", label: "Slack" },
      ]}
    >
      <p>Panel {v}</p>
    </Tabs>
  );
}

describe("Tabs", () => {
  it("has tablist, tabs with aria-selected and a tabpanel labelled by the selected tab", () => {
    render(<Controlled />);
    expect(screen.getByRole("tablist", { name: "Settings sections" })).toBeInTheDocument();
    const general = screen.getByRole("tab", { name: "General" });
    expect(general).toHaveAttribute("aria-selected", "true");
    expect(general).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("tab", { name: "Agents" })).toHaveAttribute("tabindex", "-1");
    expect(screen.getByRole("tabpanel", { name: "General" })).toHaveTextContent("Panel general");
  });

  it("arrows, Home and End move focus without activating; Enter and Space activate", () => {
    render(<Controlled />);
    const [general, agents, slack] = screen.getAllByRole("tab");
    general.focus();
    fireEvent.keyDown(general, { key: "ArrowRight" });
    expect(agents).toHaveFocus();
    expect(general).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(agents, { key: "End" });
    expect(slack).toHaveFocus();
    fireEvent.keyDown(slack, { key: "ArrowRight" });
    expect(general).toHaveFocus();
    fireEvent.keyDown(general, { key: "ArrowLeft" });
    expect(slack).toHaveFocus();
    fireEvent.keyDown(slack, { key: "Home" });
    expect(general).toHaveFocus();
    fireEvent.keyDown(general, { key: "ArrowRight" });
    fireEvent.keyDown(agents, { key: "Enter" });
    expect(agents).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Panel agents");
    fireEvent.keyDown(agents, { key: "ArrowRight" });
    fireEvent.keyDown(slack, { key: " " });
    expect(slack).toHaveAttribute("aria-selected", "true");
  });
});
