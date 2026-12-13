import { useRef, useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Dialog, useDialogLayer } from "./Dialog";
import { TOOLTIP_DELAY_MS } from "./Tooltip";

function Harness({
  withField = true,
  withFocusRef = false,
  variant,
  viewKey,
  footer,
  onClose: onCloseSpy,
}: {
  withField?: boolean;
  withFocusRef?: boolean;
  variant?: "modal" | "drawer" | "sheet";
  viewKey?: string;
  footer?: React.ReactNode;
  onClose?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const close = () => {
    onCloseSpy?.();
    setOpen(false);
  };
  return (
    <div>
      <button onClick={() => setOpen(true)}>Open</button>
      <button onClick={() => setOpen(false)} data-testid="outside-close">
        outside
      </button>
      <Dialog open={open} onClose={close} label="Edit thing" initialFocusRef={withFocusRef ? ref : undefined} variant={variant} viewKey={viewKey} footer={footer}>
        {withField && <input aria-label="Name" />}
        <button ref={ref}>Second</button>
        <button>Last</button>
      </Dialog>
    </div>
  );
}

function openIt() {
  const opener = screen.getByText("Open");
  opener.focus();
  fireEvent.click(opener);
  return opener;
}

function escape(target: Element = document.activeElement ?? document.body) {
  fireEvent.keyDown(target, { key: "Escape" });
}

describe("Dialog", () => {
  it("opened from the keyboard, its Close button does not pop a tooltip, so one Escape closes it", () => {
    vi.useFakeTimers();
    try {
      render(<Harness withField={false} />);
      fireEvent.keyDown(document, { key: "Enter" });
      openIt();
      expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
      act(() => vi.advanceTimersByTime(TOOLTIP_DELAY_MS + 50));
      expect(screen.queryByRole("tooltip")).toBeNull();
      escape();
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("has role dialog, aria-modal and is labelled by its heading", () => {
    render(<Harness />);
    openIt();
    const dialog = screen.getByRole("dialog", { name: "Edit thing" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAttribute("aria-labelledby");
  });

  it("focuses initialFocusRef, else the first field, else the close button", () => {
    const { unmount } = render(<Harness withFocusRef />);
    openIt();
    expect(screen.getByText("Second")).toHaveFocus();
    unmount();

    const second = render(<Harness />);
    openIt();
    expect(screen.getByLabelText("Name")).toHaveFocus();
    second.unmount();

    render(<Harness withField={false} />);
    openIt();
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
  });

  it("traps Tab: last wraps to first and Shift+Tab from first wraps to last", () => {
    render(<Harness />);
    openIt();
    const dialog = screen.getByRole("dialog");
    const close = screen.getByRole("button", { name: "Close" });
    const last = screen.getByText("Last");
    last.focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(close).toHaveFocus();
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(last).toHaveFocus();
  });

  it("makes every other body child inert, except the toast region, and restores it on close", () => {
    const toast = document.createElement("div");
    toast.setAttribute("data-toast-region", "");
    document.body.appendChild(toast);
    const alreadyInert = document.createElement("div");
    alreadyInert.setAttribute("inert", "");
    document.body.appendChild(alreadyInert);
    const { container } = render(<Harness />);
    openIt();
    expect(container).toHaveAttribute("inert");
    expect(toast).not.toHaveAttribute("inert");
    expect(screen.getByRole("dialog").closest("[inert]")).toBeNull();
    escape();
    expect(container).not.toHaveAttribute("inert");
    expect(alreadyInert).toHaveAttribute("inert");
    toast.remove();
    alreadyInert.remove();
  });

  it.each(["escape", "backdrop", "close button", "open=false"])("returns focus to the opener on %s", (how) => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    const opener = openIt();
    if (how === "escape") escape();
    if (how === "backdrop") fireEvent.mouseDown(document.querySelector("[data-dialog-layer]")!);
    if (how === "close button") fireEvent.click(screen.getByRole("button", { name: "Close" }));
    if (how === "open=false") fireEvent.click(screen.getByTestId("outside-close"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opener).toHaveFocus();
    if (how !== "open=false") expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closing an outer dialog while an inner one is open keeps the page inert under the inner one", () => {
    function Nested() {
      const [outer, setOuter] = useState(true);
      const [inner, setInner] = useState(false);
      return (
        <>
          <button onClick={() => setOuter(false)} data-testid="close-outer">x</button>
          <Dialog open={outer} onClose={() => setOuter(false)} label="Outer">
            <button onClick={() => setInner(true)}>Open inner</button>
          </Dialog>
          <Dialog open={inner} onClose={() => setInner(false)} label="Inner">
            <input aria-label="Inner field" />
          </Dialog>
        </>
      );
    }
    const { container } = render(<Nested />);
    fireEvent.click(screen.getByText("Open inner"));
    expect(container).toHaveAttribute("inert");
    // The outer one closes first (as a viewKey change would do).
    fireEvent.click(screen.getByTestId("close-outer"));
    expect(screen.getByRole("dialog", { name: "Inner" })).toBeInTheDocument();
    expect(container).toHaveAttribute("inert");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(container).not.toHaveAttribute("inert");
  });

  it("does not close on a press inside the panel", () => {
    render(<Harness />);
    openIt();
    fireEvent.mouseDown(screen.getByRole("dialog"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("returns focus to a disabled opener once it is enabled again", async () => {
    function Busy() {
      const [open, setOpen] = useState(false);
      const [busy, setBusy] = useState(false);
      return (
        <main>
          <button disabled={busy} onClick={() => setOpen(true)}>
            Launch
          </button>
          <button onClick={() => setBusy(false)}>Finish</button>
          <Dialog
            open={open}
            onClose={() => {
              setBusy(true);
              setOpen(false);
            }}
            label="Confirm launch"
          >
            <button>Go</button>
          </Dialog>
        </main>
      );
    }
    render(<Busy />);
    const opener = screen.getByText("Launch");
    opener.focus();
    fireEvent.click(opener);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.activeElement).not.toBe(document.body);
    fireEvent.click(screen.getByText("Finish"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(opener).toHaveFocus();
  });

  it("falls back to no focus (without throwing) when the opener is gone", () => {
    function Gone() {
      const [open, setOpen] = useState(false);
      const [showOpener, setShowOpener] = useState(true);
      return (
        <>
          {showOpener && <button onClick={() => setOpen(true)}>Open</button>}
          <Dialog
            open={open}
            onClose={() => setOpen(false)}
            label="x"
          >
            <button onClick={() => setShowOpener(false)}>Remove opener</button>
          </Dialog>
        </>
      );
    }
    render(<Gone />);
    openIt();
    fireEvent.click(screen.getByText("Remove opener"));
    expect(() => escape()).not.toThrow();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it("closes when viewKey changes after open (C-49)", () => {
    const onClose = vi.fn();
    const { rerender } = render(<Harness viewKey="runs" onClose={onClose} />);
    openIt();
    rerender(<Harness viewKey="runs" onClose={onClose} />);
    expect(onClose).not.toHaveBeenCalled();
    rerender(<Harness viewKey="home" onClose={onClose} />);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("renders the variants: centred modal, right drawer, sheet with a sticky phone footer", () => {
    const { unmount } = render(<Harness variant="drawer" />);
    openIt();
    expect(document.querySelector("[data-dialog-layer]")).toHaveClass("justify-end");
    expect(screen.getByRole("dialog")).toHaveClass("border-l");
    unmount();

    const modal = render(<Harness variant="modal" />);
    openIt();
    expect(document.querySelector("[data-dialog-layer]")).toHaveClass("sm:items-center", "justify-center");
    modal.unmount();

    render(<Harness variant="sheet" footer={<button>Save</button>} />);
    openIt();
    expect(document.querySelector("[data-dialog-footer]")).toHaveClass("max-sm:sticky", "max-sm:bottom-0");
  });
});

function Inner({ open, onEscape }: { open: boolean; onEscape: () => void }) {
  const { isTop } = useDialogLayer(open, { onEscape, modal: false });
  return <span data-testid="inner-top">{String(isTop)}</span>;
}

function Layered({ onInner, onOuter }: { onInner: () => void; onOuter: () => void }) {
  const [outer, setOuter] = useState(true);
  const [inner, setInner] = useState(false);
  return (
    <Dialog
      open={outer}
      onClose={() => {
        onOuter();
        setOuter(false);
      }}
      label="Outer"
    >
      <button onClick={() => setInner(true)}>Open inner</button>
      <Inner
        open={inner}
        onEscape={() => {
          onInner();
          setInner(false);
        }}
      />
    </Dialog>
  );
}

describe("useDialogLayer", () => {
  it("Escape closes only the innermost layer, then the dialog; isTop follows", () => {
    const onInner = vi.fn();
    const onOuter = vi.fn();
    render(<Layered onInner={onInner} onOuter={onOuter} />);
    expect(screen.getByTestId("inner-top")).toHaveTextContent("false");
    fireEvent.click(screen.getByText("Open inner"));
    expect(screen.getByTestId("inner-top")).toHaveTextContent("true");
    escape();
    expect(onInner).toHaveBeenCalledTimes(1);
    expect(onOuter).not.toHaveBeenCalled();
    expect(screen.getByTestId("inner-top")).toHaveTextContent("false");
    escape();
    expect(onOuter).toHaveBeenCalledTimes(1);
  });

  it("stops other Escape handlers while a layer is open, and removes its listener when closed", () => {
    const pageHandler = vi.fn();
    window.addEventListener("keydown", pageHandler);
    const onEscape = vi.fn();
    function One({ open }: { open: boolean }) {
      useDialogLayer(open, { onEscape });
      return null;
    }
    const { rerender } = render(<One open />);
    escape(document.body);
    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(pageHandler).not.toHaveBeenCalled();
    rerender(<One open={false} />);
    escape(document.body);
    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(pageHandler).toHaveBeenCalledTimes(1);
    window.removeEventListener("keydown", pageHandler);
  });

  it("a non-modal layer sets no inert", () => {
    function Pop() {
      useDialogLayer(true, { onEscape: () => {}, modal: false });
      return <p>pop</p>;
    }
    const { container } = render(<Pop />);
    act(() => {});
    expect(container).not.toHaveAttribute("inert");
  });
});
