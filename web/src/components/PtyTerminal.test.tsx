import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.doUnmock("./PtyTerminalImpl");
  vi.resetModules();
});

describe("PtyTerminal (lazy wrapper)", () => {
  it("shows a placeholder, then the implementation with the same props", async () => {
    vi.resetModules();
    vi.doMock("./PtyTerminalImpl", () => ({ default: ({ sessionId }: { sessionId: string }) => <p>xterm {sessionId}</p> }));
    const { PtyTerminal } = await import("./PtyTerminal");
    render(<PtyTerminal sessionId="pty-1" />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading terminal…");
    expect(await screen.findByText("xterm pty-1")).toBeInTheDocument();
  });

  it("a load failure shows an error with Retry, and Retry loads it", async () => {
    vi.resetModules();
    let fail = true;
    vi.doMock("./PtyTerminalImpl", () => {
      if (fail) throw new Error("chunk failed");
      return { default: () => <p>xterm ready</p> };
    });
    const { PtyTerminal } = await import("./PtyTerminal");
    render(<PtyTerminal sessionId="pty-1" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("The terminal could not load.");
    fail = false;
    vi.resetModules();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("xterm ready")).toBeInTheDocument();
  });
});
