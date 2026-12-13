import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConfirmProvider, useConfirm, type ConfirmOptions } from "./confirm";

let confirmFn: (o: ConfirmOptions) => Promise<boolean>;
function Grab() {
  confirmFn = useConfirm();
  return <button>Opener</button>;
}

function setup() {
  return render(
    <ConfirmProvider>
      <Grab />
    </ConfirmProvider>,
  );
}

function ask(opts: Partial<ConfirmOptions> = {}) {
  let result!: Promise<boolean>;
  act(() => {
    result = confirmFn({ title: "Delete schedule", target: "Nightly build", body: "It stops running.", ...opts });
  });
  return result;
}

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

const confirmBtn = (name: RegExp | string = "Confirm") => screen.getByRole("button", { name });

describe("confirm()", () => {
  it("shows title, target and body; resolves true only after onConfirm resolved and the dialog closed", async () => {
    setup();
    let finish!: () => void;
    const onConfirm = vi.fn(() => new Promise<void>((r) => (finish = r)));
    const result = ask({ onConfirm });
    expect(screen.getByRole("dialog", { name: "Delete schedule" })).toBeInTheDocument();
    expect(screen.getByText("Nightly build")).toBeVisible();
    expect(screen.getByText("It stops running.")).toBeVisible();
    let resolved: boolean | undefined;
    void result.then((v) => (resolved = v));
    fireEvent.click(confirmBtn());
    await settle();
    expect(resolved).toBeUndefined();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    finish();
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(resolved).toBe(true);
  });

  it.each(["cancel", "escape", "backdrop"])("resolves false on %s without calling onConfirm", async (how) => {
    setup();
    const onConfirm = vi.fn();
    const result = ask({ onConfirm });
    if (how === "cancel") fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    if (how === "escape") fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    if (how === "backdrop") fireEvent.mouseDown(document.querySelector("[data-dialog-layer]")!);
    await expect(result).resolves.toBe(false);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("two presses in the same tick call onConfirm once; the button is disabled with a pending label", async () => {
    setup();
    const onConfirm = vi.fn(() => new Promise<void>(() => {}));
    void ask({ onConfirm });
    const btn = confirmBtn();
    act(() => {
      btn.click();
      btn.click();
      fireEvent.keyDown(screen.getByText("Nightly build"), { key: "Enter" });
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(btn).toBeDisabled();
    expect(btn).toHaveTextContent("Working…");
  });

  it("shows the server error as plain text, stays open, and Retry calls onConfirm again once per press", async () => {
    setup();
    const onConfirm = vi
      .fn()
      .mockRejectedValueOnce(new Error("<b>409</b> schedule is running"))
      .mockResolvedValueOnce(undefined);
    const result = ask({ onConfirm });
    fireEvent.click(confirmBtn());
    await settle();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("<b>409</b> schedule is running");
    expect(alert.querySelector("b")).toBeNull();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await settle();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.click(confirmBtn("Retry"));
    await expect(result).resolves.toBe(true);
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });

  it("after an error, Cancel and Escape still resolve false", async () => {
    setup();
    const result = ask({ onConfirm: vi.fn().mockRejectedValue(new Error("nope")) });
    fireEvent.click(confirmBtn());
    await settle();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await expect(result).resolves.toBe(false);
  });

  it("requireTick: Confirm is disabled until the tick is checked, and again when unticked", () => {
    setup();
    void ask({ requireTick: "I understand this cannot be undone" });
    const tick = screen.getByLabelText("I understand this cannot be undone");
    expect(confirmBtn()).toBeDisabled();
    fireEvent.click(tick);
    expect(confirmBtn()).toBeEnabled();
    fireEvent.click(tick);
    expect(confirmBtn()).toBeDisabled();
  });

  it("not danger: Confirm is the default button, takes focus, and Enter activates it", async () => {
    setup();
    const onConfirm = vi.fn();
    const result = ask({ onConfirm });
    expect(confirmBtn()).toHaveFocus();
    fireEvent.keyDown(screen.getByText("Nightly build"), { key: "Enter" });
    await expect(result).resolves.toBe(true);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("danger: Cancel is the default and takes focus, Enter cancels, the danger button is last and has an icon", async () => {
    setup();
    const onConfirm = vi.fn();
    const result = ask({ onConfirm, danger: true, confirmLabel: "Delete" });
    const cancel = screen.getByRole("button", { name: "Cancel" });
    const del = confirmBtn("Delete");
    expect(cancel).toHaveFocus();
    expect(del.querySelector("svg")).not.toBeNull();
    expect(del.className).toContain("bg-danger");
    const buttons = screen.getAllByRole("button");
    expect(buttons[buttons.length - 1]).toBe(del);
    fireEvent.keyDown(screen.getByText("Nightly build"), { key: "Enter" });
    await expect(result).resolves.toBe(false);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("a second confirm() waits until the first closes", async () => {
    setup();
    const first = ask({ title: "First" });
    const second = ask({ title: "Second" });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByRole("dialog", { name: "First" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await expect(first).resolves.toBe(false);
    expect(screen.getByRole("dialog", { name: "Second" })).toBeInTheDocument();
    fireEvent.click(confirmBtn());
    await expect(second).resolves.toBe(true);
  });

  it("two Cancel presses in one tick answer only the open confirmation, not the queued one", async () => {
    setup();
    const first = ask({ title: "First" });
    const second = ask({ title: "Second" });
    const cancel = screen.getByRole("button", { name: "Cancel" });
    act(() => {
      cancel.click();
      cancel.click();
    });
    await expect(first).resolves.toBe(false);
    expect(screen.getByRole("dialog", { name: "Second" })).toBeInTheDocument();
    fireEvent.click(confirmBtn());
    await expect(second).resolves.toBe(true);
  });

  it("unmounting the provider while open resolves false", async () => {
    const { unmount } = setup();
    const result = ask();
    unmount();
    await expect(result).resolves.toBe(false);
  });
});
