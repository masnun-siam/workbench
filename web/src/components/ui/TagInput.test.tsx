import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TagInput, splitTerms } from "./TagInput";

function Controlled({ initial = [] as string[], max }: { initial?: string[]; max?: number }) {
  const [v, setV] = useState(initial);
  return (
    <>
      <TagInput value={v} onChange={setV} max={max} placeholder="Add term" />
      <output data-testid="value">{JSON.stringify(v)}</output>
    </>
  );
}
const value = () => JSON.parse(screen.getByTestId("value").textContent ?? "[]");
const input = () => screen.getByRole("textbox");

describe("TagInput", () => {
  it("splits on commas and newlines, keeps spaces inside a term", () => {
    expect(splitTerms("Claude Code, Workbench\nTailscale,,")).toEqual(["Claude Code", "Workbench", "Tailscale"]);
  });

  it("adds a chip on Enter and on comma; space stays in the term", () => {
    render(<Controlled />);
    fireEvent.change(input(), { target: { value: "Claude Code" } });
    fireEvent.keyDown(input(), { key: " " });
    fireEvent.keyDown(input(), { key: "Enter" });
    fireEvent.change(input(), { target: { value: "Frontdoor" } });
    fireEvent.keyDown(input(), { key: "," });
    expect(value()).toEqual(["Claude Code", "Frontdoor"]);
    expect(input()).toHaveValue("");
  });

  it("removes with the × button and with Backspace on an empty input", () => {
    render(<Controlled initial={["a", "b", "c"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove b" }));
    expect(value()).toEqual(["a", "c"]);
    fireEvent.keyDown(input(), { key: "Backspace" });
    expect(value()).toEqual(["a"]);
  });

  it("drops case-insensitive duplicates", () => {
    render(<Controlled initial={["Workbench"]} />);
    fireEvent.change(input(), { target: { value: "workbench" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(value()).toEqual(["Workbench"]);
    expect(input()).toHaveValue("");
  });

  it("splits a paste into chips", () => {
    render(<Controlled />);
    fireEvent.paste(input(), { clipboardData: { getData: () => "Workbench, Frontdoor\nTailscale" } });
    expect(value()).toEqual(["Workbench", "Frontdoor", "Tailscale"]);
  });

  it("commits leftover text on blur", () => {
    render(<Controlled />);
    fireEvent.change(input(), { target: { value: "Hermes" } });
    fireEvent.blur(input());
    expect(value()).toEqual(["Hermes"]);
  });

  it("shows a counter and stops at max", () => {
    render(<Controlled initial={["a"]} max={2} />);
    expect(screen.getByText("1 / 2")).toBeInTheDocument();
    fireEvent.paste(input(), { clipboardData: { getData: () => "b, c" } });
    expect(value()).toEqual(["a", "b"]);
    expect(input()).toBeDisabled();
  });
});
