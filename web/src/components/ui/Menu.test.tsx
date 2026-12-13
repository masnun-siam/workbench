import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Dialog } from "./Dialog";
import { Menu, type MenuItem } from "./Menu";

function items(spies: Record<string, () => void> = {}): MenuItem[] {
  return [
    { label: "Rename", onSelect: spies.rename ?? vi.fn() },
    { label: "Archive", onSelect: spies.archive ?? vi.fn(), disabled: true },
    { label: "Duplicate", onSelect: spies.duplicate ?? vi.fn() },
    { label: "Delete", onSelect: spies.delete ?? vi.fn(), danger: true },
  ];
}

const trigger = () => screen.getByRole("button", { name: "More actions" });

function openMenu() {
  trigger().focus();
  fireEvent.click(trigger());
}

describe("Menu", () => {
  it("has a menu trigger with aria-haspopup, aria-expanded and the hit-target size", () => {
    render(<Menu label="More actions" trigger="⋯" items={items()} />);
    expect(trigger()).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
    expect(trigger()).toHaveClass("hit-target");
    openMenu();
    expect(trigger()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByRole("menuitem")).toHaveLength(4);
    expect(screen.getByRole("menuitem", { name: "Archive" })).toHaveAttribute("aria-disabled", "true");
  });

  it("arrows, Home and End move focus over enabled items", () => {
    render(<Menu label="More actions" trigger="⋯" items={items()} />);
    openMenu();
    const [rename, , duplicate, del] = screen.getAllByRole("menuitem");
    expect(rename).toHaveFocus();
    fireEvent.keyDown(rename, { key: "ArrowDown" });
    expect(duplicate).toHaveFocus();
    fireEvent.keyDown(duplicate, { key: "End" });
    expect(del).toHaveFocus();
    fireEvent.keyDown(del, { key: "ArrowDown" });
    expect(rename).toHaveFocus();
    fireEvent.keyDown(rename, { key: "ArrowUp" });
    expect(del).toHaveFocus();
    fireEvent.keyDown(del, { key: "Home" });
    expect(rename).toHaveFocus();
  });

  it("Enter and Space activate, close and return focus; a disabled item does nothing", () => {
    const rename = vi.fn();
    const archive = vi.fn();
    const duplicate = vi.fn();
    render(<Menu label="More actions" trigger="⋯" items={items({ rename, archive, duplicate })} />);
    openMenu();
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Rename" }), { key: "Enter" });
    expect(rename).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger()).toHaveFocus();
    openMenu();
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Duplicate" }), { key: " " });
    expect(duplicate).toHaveBeenCalledTimes(1);
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Archive" }));
    expect(archive).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });

  it("Escape closes the menu only, not an enclosing Dialog, and returns focus to the trigger", () => {
    const onClose = vi.fn();
    render(
      <Dialog open onClose={onClose} label="Note">
        <Menu label="More actions" trigger="⋯" items={items()} />
      </Dialog>,
    );
    openMenu();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(trigger()).toHaveFocus();
  });

  it("an outside press closes it", () => {
    render(<Menu label="More actions" trigger="⋯" items={items()} />);
    openMenu();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
