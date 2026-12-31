import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { api } from "../api";
import type { MailAccountConfig, MailConfig } from "../types";
import { MailAccountsCard } from "./MailAccountsCard";

vi.mock("../lib/confirm", () => ({ useConfirm: () => async () => true }));

const account: MailAccountConfig = {
  name: "work",
  email: "ann@example.com",
  display_name: "Ann",
  default: true,
  login: "ann",
  auth: "login",
  password_command: "rbw get work",
  raw_password: false,
  imap: { host: "imap.example.com", port: 993, security: "tls" },
  smtp: { host: "smtp.example.com", port: 587, security: "starttls" },
  mailboxes: { sent: "Sent", drafts: "", trash: "", archive: "" },
  save_copy: true,
};
const config = (accounts: MailAccountConfig[], problem: string | null = null): MailConfig => ({
  version: "3.0.0",
  problem,
  config_path: "/h/.config/himalaya/config.toml",
  accounts,
});

function show(c: MailConfig) {
  vi.spyOn(api, "mailConfig").mockResolvedValue(c);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MailAccountsCard />
    </QueryClientProvider>,
  );
}

const type = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(api, "checkMailAccount").mockResolvedValue({
    account: "work",
    ok: false,
    backends: [
      { backend: "imap", ok: true, error: null },
      { backend: "smtp", ok: false, error: "Secret command error" },
    ],
  });
});
afterEach(() => vi.restoreAllMocks());

it("adds an account, using the address as login, then tests it", async () => {
  show(config([]));
  const save = vi.spyOn(api, "saveMailAccount").mockResolvedValue(config([account]));
  await screen.findByText(/No accounts yet/);
  fireEvent.click(screen.getByRole("button", { name: /Add account/ }));
  type(/^Name/, "work");
  type(/^Email/, "ann@example.com");
  type(/^Password command/, "rbw get work");
  type(/^IMAP server/, "imap.example.com");
  type(/^SMTP server/, "smtp.example.com");
  fireEvent.click(screen.getByRole("button", { name: /Add account/ }));

  await screen.findByText(/SMTP failed: Secret command error/);
  expect(screen.getByText(/IMAP signed in/)).toBeTruthy();
  const [name, body] = save.mock.calls[0];
  expect(name).toBe("work");
  expect(body).toMatchObject({
    login: "ann@example.com",
    password_command: "rbw get work",
    imap: { host: "imap.example.com", port: 993, security: "tls" },
  });
  expect(body).not.toHaveProperty("rawPassword");
  expect(screen.queryByText("New account")).toBeNull();
});

it("edits an account without losing its other settings", async () => {
  show(config([account]));
  const save = vi.spyOn(api, "saveMailAccount").mockResolvedValue(config([account]));
  fireEvent.click(await screen.findByRole("button", { name: "Edit work" }));
  type(/^Sender name/, "Ann B");
  fireEvent.click(screen.getByRole("button", { name: "Save account" }));
  await waitFor(() => expect(save).toHaveBeenCalled());
  const { name: _n, raw_password: _r, ...rest } = account;
  expect(save.mock.calls[0]).toEqual(["work", expect.objectContaining({ ...rest, display_name: "Ann B" })]);
});

it("keeps the form open with the server's reason when a save is refused", async () => {
  show(config([account]));
  vi.spyOn(api, "saveMailAccount").mockRejectedValue(new Error("Password command is required, on one line"));
  fireEvent.click(await screen.findByRole("button", { name: "Edit work" }));
  type(/^Password command/, "");
  fireEvent.click(screen.getByRole("button", { name: "Save account" }));
  await screen.findByText(/Password command is required/);
  expect(screen.getByText("Edit work")).toBeTruthy();
});

it("warns about a missing Himalaya and a password in the clear", async () => {
  show(config([{ ...account, raw_password: true, password_command: "" }], "Himalaya is not installed"));
  await screen.findByText("Himalaya is not installed");
  expect(screen.getByText(/password in the clear/)).toBeTruthy();
});

it("deletes after confirming", async () => {
  show(config([account]));
  const del = vi.spyOn(api, "deleteMailAccount").mockResolvedValue(config([]));
  fireEvent.click(await screen.findByRole("button", { name: "Delete work" }));
  await screen.findByText(/No accounts yet/);
  expect(del).toHaveBeenCalledWith("work");
});
