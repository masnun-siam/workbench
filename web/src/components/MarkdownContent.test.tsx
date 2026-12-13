import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MarkdownContent } from "./MarkdownContent";
import { QuickNoteMarkdown } from "./quick-notes/QuickNoteMarkdown";

const MD = ["# One", "## Two", "### Three", "#### Four", "##### Five", "###### Six"].join("\n\n");

function levels(container: HTMLElement) {
  return Array.from(container.querySelectorAll("h1, h2, h3, h4, h5, h6")).map((h) => [h.tagName, h.textContent]);
}

const DEMOTED = [
  ["H2", "One"],
  ["H3", "Two"],
  ["H4", "Three"],
  ["H5", "Four"],
  ["H6", "Five"],
  ["H6", "Six"],
];

describe("rendered markdown headings are demoted one level (D14)", () => {
  it("MarkdownContent", () => {
    const { container } = render(<MarkdownContent content={MD} />);
    expect(levels(container)).toEqual(DEMOTED);
    expect(container.querySelector("h1")).toBeNull();
  });

  it("QuickNoteMarkdown", () => {
    const { container } = render(<QuickNoteMarkdown content={MD} />);
    expect(levels(container)).toEqual(DEMOTED);
    expect(container.querySelector("h1")).toBeNull();
  });
});
