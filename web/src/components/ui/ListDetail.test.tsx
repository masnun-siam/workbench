import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CollapsiblePane, DetailNotFound, ListDetail } from "./ListDetail";

const list = <ul><li>Item one</li></ul>;
const detail = <p>Detail body</p>;

describe("ListDetail", () => {
  it("below 1024px shows the list without a selection and the detail with one", () => {
    const { rerender } = render(
      <ListDetail list={list} detail={detail} hasSelection={false} onBack={() => {}} listLabel="runs" />,
    );
    // Visibility is by class (jsdom has no layout): `hidden` below lg, `lg:flex` from 1024px.
    const listPane = screen.getByRole("region", { name: "runs" });
    const detailPane = screen.getByRole("region", { name: "Details" });
    expect(listPane.className).not.toMatch(/(^|\s)hidden(\s|$)/);
    expect(detailPane.className).toMatch(/(^|\s)hidden(\s|$)/);
    expect(detailPane.className).toContain("lg:flex");
    expect(screen.queryByRole("button", { name: /back/i })).toBeNull();

    rerender(<ListDetail list={list} detail={detail} hasSelection onBack={() => {}} listLabel="runs" />);
    expect(screen.getByRole("region", { name: "runs" }).className).toMatch(/(^|\s)hidden(\s|$)/);
    expect(screen.getByRole("region", { name: "runs" }).className).toContain("lg:flex");
    expect(screen.getByRole("region", { name: "Details" }).className).not.toMatch(/(^|\s)hidden(\s|$)/);
  });

  it("Back calls onBack", () => {
    const onBack = vi.fn();
    render(<ListDetail list={list} detail={detail} hasSelection onBack={onBack} listLabel="runs" />);
    fireEvent.click(screen.getByRole("button", { name: "Back to runs" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("collapsible: collapses to a strip with \"Show ‹label›\" and remembers it per device", () => {
    const { unmount } = render(
      <ListDetail list={list} detail={detail} hasSelection={false} onBack={() => {}} listLabel="flows" collapsible={{ key: "flows" }} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Hide flows" }));
    expect(screen.queryByText("Item one")).toBeNull();
    expect(localStorage.getItem("wb.pane.flows")).toBe("1");
    // The detail fills the space at every width while the list is collapsed.
    expect(screen.getByRole("region", { name: "Details" }).className).not.toMatch(/(^|\s)hidden(\s|$)/);
    unmount();

    render(
      <ListDetail list={list} detail={detail} hasSelection={false} onBack={() => {}} listLabel="flows" collapsible={{ key: "flows" }} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Show flows" }));
    expect(screen.getByText("Item one")).toBeInTheDocument();
    expect(localStorage.getItem("wb.pane.flows")).toBeNull();
  });

  it("without collapsible there is no collapse control", () => {
    render(<ListDetail list={list} detail={detail} hasSelection={false} onBack={() => {}} listLabel="runs" />);
    expect(screen.queryByRole("button", { name: /hide runs/i })).toBeNull();
  });

  it("storage unavailable: expanded, and collapsing still works", () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    render(
      <ListDetail list={list} detail={detail} hasSelection={false} onBack={() => {}} listLabel="prs" collapsible={{ key: "prs" }} />,
    );
    expect(screen.getByText("Item one")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Hide prs" }));
    expect(screen.getByRole("button", { name: "Show prs" })).toBeInTheDocument();
    get.mockRestore();
    set.mockRestore();
  });
});

describe("CollapsiblePane", () => {
  it("collapses to a 40px strip and back, stored per device", () => {
    render(
      <CollapsiblePane id="pr-files" label="file tree" side="left" width={240}>
        <p>Files</p>
      </CollapsiblePane>,
    );
    expect(screen.getByRole("region", { name: "file tree" })).toHaveStyle({ width: "240px" });
    fireEvent.click(screen.getByRole("button", { name: "Hide file tree" }));
    expect(screen.queryByText("Files")).toBeNull();
    expect(localStorage.getItem("wb.pane.pr-files")).toBe("1");
    fireEvent.click(screen.getByRole("button", { name: "Show file tree" }));
    expect(screen.getByText("Files")).toBeInTheDocument();
  });

  it("starts collapsed when stored so", () => {
    localStorage.setItem("wb.pane.comments", "1");
    render(
      <CollapsiblePane id="comments" label="comments" side="right" width={300}>
        <p>Thread</p>
      </CollapsiblePane>,
    );
    expect(screen.queryByText("Thread")).toBeNull();
    expect(screen.getByRole("button", { name: "Show comments" })).toBeInTheDocument();
  });
});

describe("DetailNotFound", () => {
  it("names what is missing and goes back to the list", () => {
    const onBack = vi.fn();
    render(<DetailNotFound what="Run" id="r-404" onBack={onBack} />);
    expect(screen.getByText("Run not found")).toBeInTheDocument();
    expect(screen.getByText("r-404")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to list" }));
    expect(onBack).toHaveBeenCalled();
  });
});
