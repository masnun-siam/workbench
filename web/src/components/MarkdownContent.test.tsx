import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ToastProvider } from "../lib/toast";
import { MarkdownContent } from "./MarkdownContent";
import { QuickNoteMarkdown } from "./quick-notes/QuickNoteMarkdown";

vi.mock("../lib/shiki", () => ({
  LANGUAGES: { typescript: () => Promise.resolve({ default: [] }) },
  highlightCode: vi.fn(async (code: string) => code.split("\n").map((l) => [{ content: l, color: "#ff0000" }])),
}));
vi.mock("./MermaidBlock", () => ({
  MermaidBlock: ({ chart }: { chart: string }) => <div data-testid="mermaid">{chart}</div>,
}));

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

describe("code blocks (D-28)", () => {
  it("shows the language label, highlights, and copies the code", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const { container } = render(
      <ToastProvider>
        <MarkdownContent content={"```ts\nconst a = 1;\n```"} />
      </ToastProvider>,
    );
    expect(screen.getByText("ts")).toBeTruthy();
    await waitFor(() => expect(container.querySelector("code span[style]")).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("const a = 1;"));
  });
});

describe("Mermaid toolbar (D-28)", () => {
  it("offers Copy source and Expand", () => {
    render(
      <ToastProvider>
        <MarkdownContent content={"```mermaid\ngraph TD; A-->B\n```"} />
      </ToastProvider>,
    );
    expect(screen.getByRole("button", { name: /Copy source/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Expand/ }));
    expect(screen.getAllByTestId("mermaid")).toHaveLength(2);
  });
});

describe("empty links (C-36)", () => {
  it("does not render an anchor without accessible text", () => {
    const { container } = render(
      <MarkdownContent content={"[](https://redirect.github.com/x) and [named](https://example.com)"} />,
    );
    const anchors = Array.from(container.querySelectorAll("a"));
    expect(anchors.map((a) => a.textContent)).toEqual(["named"]);
  });

  it("keeps an image-only link", () => {
    const { container } = render(<MarkdownContent content={"[![logo](https://example.com/a.png)](https://example.com)"} />);
    expect(container.querySelectorAll("a")).toHaveLength(1);
  });
});
