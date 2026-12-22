import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../api";
import { ToastProvider } from "../lib/toast";
import type { BlubirdPluginStatus } from "../types";
import { BlubirdPluginUpdate } from "./BlubirdPluginUpdate";

const current: BlubirdPluginStatus = {
  installed_version: "1.11.0",
  latest_version: "1.11.0",
  update_available: false,
  check_error: null,
};
const outdated: BlubirdPluginStatus = { ...current, installed_version: "1.10.0", update_available: true };

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <BlubirdPluginUpdate />
      </ToastProvider>
    </QueryClientProvider>,
  );

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("updates and then reads as up to date", async () => {
  vi.spyOn(api, "blubirdPlugin").mockResolvedValue(outdated);
  const update = vi.spyOn(api, "updateBlubirdPlugin").mockResolvedValue(current);
  show();
  await screen.findByText("Installed: 1.10.0");
  fireEvent.click(screen.getByRole("button", { name: "Update" }));
  await screen.findByText("blubird 1.11.0 is up to date");
  expect(update).toHaveBeenCalledTimes(1);
});

it("shows a failed update and keeps the prompt", async () => {
  vi.spyOn(api, "blubirdPlugin").mockResolvedValue(outdated);
  vi.spyOn(api, "updateBlubirdPlugin").mockRejectedValue(new Error("no access"));
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Update" }));
  await screen.findByText(/no access/);
  screen.getByRole("button", { name: "Update" });
});
