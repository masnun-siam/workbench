import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SlackMrkdwnPreview } from "./SlackMrkdwnPreview";

describe("SlackMrkdwnPreview", () => {
  it("renders bold, italic, strike and code", () => {
    const { container } = render(<SlackMrkdwnPreview text="*b* _i_ ~s~ `c`" />);
    expect(container.querySelector("strong")).toHaveTextContent("b");
    expect(container.querySelector("em")).toHaveTextContent("i");
    expect(container.querySelector("s")).toHaveTextContent("s");
    expect(container.querySelector("code")).toHaveTextContent("c");
  });

  it("resolves mentions through people and shows @here", () => {
    render(<SlackMrkdwnPreview text="<!here> ping <@U1>" people={[{ id: "U1", label: "Ada", kind: "person" }]} />);
    expect(screen.getByText("@here")).toBeInTheDocument();
    expect(screen.getByText("@Ada")).toBeInTheDocument();
  });

  it("shows links with their label and emoji for known shortcodes", () => {
    render(<SlackMrkdwnPreview text="<https://x.io|site> :tada: :nope:" />);
    expect(screen.getByRole("link", { name: "site" })).toHaveAttribute("href", "https://x.io");
    expect(screen.getByText(/🎉/)).toBeInTheDocument();
    expect(screen.getByText(/:nope:/)).toBeInTheDocument();
  });

  it("renders :no_entry: and :white_large_square: instead of the literal shortcode", () => {
    render(<SlackMrkdwnPreview text=":no_entry: blocked :white_large_square: todo :white_check_mark: done" />);
    expect(screen.getByText(/⛔/)).toBeInTheDocument();
    expect(screen.getByText(/⬜/)).toBeInTheDocument();
    expect(screen.queryByText(/:no_entry:/)).toBeNull();
  });

  it("shows each {{name}} as a named chip", () => {
    render(<SlackMrkdwnPreview text="Hello {{yesterday}} and {{date}}" />);
    expect(screen.getByText("yesterday")).toBeInTheDocument();
    expect(screen.getByText("date")).toBeInTheDocument();
  });

  it("shows user-group mentions as @handle", () => {
    render(<SlackMrkdwnPreview text="cc <!subteam^S1> and <!subteam^S2|@ops>" people={[{ id: "S1", label: "@backend", kind: "group" }]} />);
    expect(screen.getByText("@backend")).toBeInTheDocument();
    expect(screen.getByText("@ops")).toBeInTheDocument();
  });
});
