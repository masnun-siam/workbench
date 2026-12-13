import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { UnlockScreen } from "./UnlockScreen";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  localStorage.clear();
});

describe("UnlockScreen", () => {
  it("has a labelled password field, a hidden username and help naming make url", () => {
    render(<UnlockScreen onUnlocked={() => {}} />);
    const input = screen.getByLabelText("Bearer token");
    expect(input).toHaveAttribute("autocomplete", "current-password");
    expect(input).toHaveAttribute("type", "password");
    expect(document.querySelector('input[autocomplete="username"]')).not.toBeNull();
    expect(screen.getByText(/make url/)).toBeInTheDocument();
    expect(screen.getByText(/Connect\s+Android/)).toBeInTheDocument();
  });

  it("toggles show/hide", async () => {
    render(<UnlockScreen onUnlocked={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Show token" }));
    expect(screen.getByLabelText("Bearer token")).toHaveAttribute("type", "text");
  });

  it("shows Token rejected on 401 and keeps the typed value", async () => {
    globalThis.fetch = vi.fn(async () => new Response("", { status: 401 })) as typeof fetch;
    const onUnlocked = vi.fn();
    render(<UnlockScreen onUnlocked={onUnlocked} />);
    await userEvent.type(screen.getByLabelText("Bearer token"), "wrong");
    await userEvent.click(screen.getByRole("button", { name: "Unlock" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Token rejected");
    expect(screen.getByLabelText("Bearer token")).toHaveValue("wrong");
    expect(onUnlocked).not.toHaveBeenCalled();
  });

  it("says the server is unreachable on a network error", async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;
    render(<UnlockScreen onUnlocked={() => {}} />);
    await userEvent.type(screen.getByLabelText("Bearer token"), "x");
    await userEvent.click(screen.getByRole("button", { name: "Unlock" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Cannot reach Workbench");
  });

  it("stores the token and unlocks on success", async () => {
    globalThis.fetch = vi.fn(async () => new Response("{}", { status: 200 })) as typeof fetch;
    const onUnlocked = vi.fn();
    render(<UnlockScreen onUnlocked={onUnlocked} />);
    await userEvent.type(screen.getByLabelText("Bearer token"), "good");
    await userEvent.click(screen.getByRole("button", { name: "Unlock" }));
    await vi.waitFor(() => expect(onUnlocked).toHaveBeenCalled());
    expect(localStorage.getItem("workbench_bearer_token")).toBe("good");
  });
});
