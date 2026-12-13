import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";

// Proves the jsdom + Testing Library + user-event + jest-dom setup without
// depending on app components that other tasks rewrite.
function Counter() {
  const [n, setN] = useState(0);
  return (
    <button type="button" onClick={() => setN((v) => v + 1)}>
      Clicked {n}
    </button>
  );
}

describe("test harness", () => {
  it("renders, clicks and matches with jest-dom", async () => {
    render(<Counter />);
    const button = screen.getByRole("button", { name: "Clicked 0" });
    await userEvent.click(button);
    expect(button).toHaveTextContent("Clicked 1");
    expect(button).toBeInTheDocument();
  });

  it("starts each test from a clean DOM and storage", () => {
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(localStorage.length).toBe(0);
    localStorage.setItem("leak", "1");
  });

  it("has a matchMedia stub", () => {
    expect(window.matchMedia("(prefers-color-scheme: dark)").matches).toBe(false);
    expect(localStorage.getItem("leak")).toBeNull();
  });
});
