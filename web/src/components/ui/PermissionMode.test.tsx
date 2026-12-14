import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { PERMISSION_MODES } from "../../lib/permissionMode";
import type { PermissionMode } from "../../types";
import { PermissionModeChip } from "./PermissionModeChip";
import { PermissionModeSelect } from "./PermissionModeSelect";

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

// jsdom has no scrollIntoView; Select scrolls the active option into view.
beforeAll(() => {
  Element.prototype.scrollIntoView ??= vi.fn();
});

describe("permission modes", () => {
  it("has the four modes with their labels and a help line each", () => {
    expect(PERMISSION_MODES.map((m) => [m.value, m.label])).toEqual([
      ["accept-edits", "Accept edits"],
      ["auto", "Auto"],
      ["plan", "Plan"],
      ["bypass", "Bypass permissions"],
    ]);
    for (const m of PERMISSION_MODES) expect(m.help.length).toBeGreaterThan(10);
  });

  it('has no "YOLO" anywhere in ui/ or lib/', () => {
    const src = resolve(__dirname, "..", "..");
    const hits = [...files(join(src, "components", "ui")), ...files(join(src, "lib"))].filter(
      (f) => !f.endsWith(".test.tsx") && !f.endsWith(".test.ts") && /YOLO/.test(readFileSync(f, "utf8")),
    );
    expect(hits).toEqual([]);
  });

  it.each<[PermissionMode, string]>([
    ["auto", "text-warning"],
    ["plan", "text-fg-muted"],
    ["accept-edits", "text-fg-muted"],
  ])("chip for %s uses %s with an icon and its label", (mode, cls) => {
    render(<PermissionModeChip mode={mode} />);
    const label = PERMISSION_MODES.find((m) => m.value === mode)!.label;
    const chip = screen.getByText(label);
    expect(chip).toHaveClass(cls);
    expect(chip.querySelector("svg")).not.toBeNull();
  });

  it("renders no chip for bypass", () => {
    const { container } = render(<PermissionModeChip mode="bypass" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("the select shows each help line and emits the PermissionMode value unchanged", () => {
    const onChange = vi.fn();
    render(<PermissionModeSelect value="plan" onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Permission mode" }));
    for (const m of PERMISSION_MODES) expect(screen.getByText(m.help)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("option", { name: /Bypass permissions/ }));
    expect(onChange).toHaveBeenCalledWith("bypass");
  });
});
