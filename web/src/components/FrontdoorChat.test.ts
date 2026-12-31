import { describe, expect, it } from "vitest";
import { humanizeToolName } from "../lib/humanizeToolName";
import { parseWorkbenchActions, hermesNeedsSetup } from "./FrontdoorChat";
import type { HermesStatus } from "../types";

describe("hermesNeedsSetup", () => {
  const status = (over: Partial<HermesStatus> = {}): HermesStatus => ({
    installed: true,
    bin_path: "/usr/bin/hermes",
    configured_bin_override: null,
    version: null,
    running: false,
    mcp_tools: null,
    mcp_error: null,
    port: 18642,
    last_sync_at: null,
    last_sync_error: null,
    primary: null,
    fallbacks: [],
    providers: [{ provider: "openrouter", label: "OpenRouter", configured: false, source: "none", masked: "" }],
    paid_enabled: false,
    monthly_spend_usd: 0,
    monthly_budget_usd: 0,
    daily_spend_usd: 0,
    daily_budget_usd: 0,
    tokenharbor: { configured: false, plan_name: null, plan_used_pct: null, plan_exhausted: false, free_used_pct: null, free_exhausted: false, free_disabled: false, reset_at: null, free_cooldown_until: null, pass_cooldown_until: null },
    tokenharbor_enabled: false,
    allow_gemini_pro: false,
    custom: { enabled: false, active: false, base_url: null, model: null, key_configured: false, warning: null },
    ...over,
  });

  it("shows setup when no provider key and no active custom endpoint", () => {
    expect(hermesNeedsSetup("hermes", status())).toBe(true);
  });

  it("hides setup when an active custom endpoint replaces the free chain", () => {
    expect(hermesNeedsSetup("hermes", status({ custom: { enabled: true, active: true, base_url: "http://localhost:8080/v1", model: "muse", key_configured: true, warning: null } }))).toBe(false);
  });

  it("hides setup when a provider key is configured", () => {
    expect(hermesNeedsSetup("hermes", status({ providers: [{ provider: "groq", label: "Groq", configured: true, source: "config", masked: "•••" }] }))).toBe(false);
  });

  it("shows setup when the binary is missing, even with a custom endpoint", () => {
    expect(hermesNeedsSetup("hermes", status({ installed: false, custom: { enabled: true, active: true, base_url: "http://localhost:8080/v1", model: "muse", key_configured: true, warning: null } }))).toBe(true);
  });

  it("never shows setup for Claude or unknown status", () => {
    expect(hermesNeedsSetup("claude", status())).toBe(false);
    expect(hermesNeedsSetup("hermes", undefined)).toBe(false);
  });
});

describe("humanizeToolName", () => {
  it("drops the mcp prefix and spells the name out", () => {
    expect(humanizeToolName("mcp__workbench__prs_list")).toBe("Prs list");
    expect(humanizeToolName("mcp__github__get-issue")).toBe("Get issue");
    expect(humanizeToolName("Bash")).toBe("Bash");
    expect(humanizeToolName("mcp__x")).toBe("X");
  });
});

describe("parseWorkbenchActions", () => {
  it("extracts valid workbench-actions blocks and strips the raw fence", () => {
    const md = [
      "Alice is waiting on PR #42.",
      "",
      "```workbench-actions",
      JSON.stringify([
        { label: "Open PR #42", kind: "navigate", href: "/?tab=pr-review&project=p1&pr=42" },
        { label: "Send reply", kind: "prompt", prompt: "Send reply to D1" },
        { label: "Edit reply", kind: "prefill", prompt: "Send reply to D1: thanks!" },
        { label: "Broken", kind: "navigate" },
      ]),
      "```",
    ].join("\n");
    const { cleanText, actions } = parseWorkbenchActions(md);
    expect(cleanText).toBe("Alice is waiting on PR #42.");
    expect(actions).toHaveLength(3);
    expect(actions[0]).toEqual({
      label: "Open PR #42",
      kind: "navigate",
      href: "/?tab=pr-review&project=p1&pr=42",
      prompt: undefined,
    });
    expect(actions[2].kind).toBe("prefill");
  });

  it("extracts valid workbench actions emitted inside a plain ```json fence", () => {
    const md = [
      "Slack catch-up — one person is waiting on you.",
      "",
      "```json",
      JSON.stringify([
        { label: "Open Slack", kind: "navigate", href: "/?tab=slack" },
        { label: "Send reply", kind: "prompt", prompt: "Send this Slack reply to D093NEMNNLB: Hi" },
        { label: "Edit reply", kind: "prefill", prompt: "Send this Slack reply to D093NEMNNLB: " },
      ]),
      "```",
    ].join("\n");
    const { cleanText, actions } = parseWorkbenchActions(md);
    expect(cleanText).toBe("Slack catch-up — one person is waiting on you.");
    expect(actions).toHaveLength(3);
    expect(actions[0]).toEqual({ label: "Open Slack", kind: "navigate", href: "/?tab=slack", prompt: undefined });
    expect(actions[1].kind).toBe("prompt");
    expect(actions[2].kind).toBe("prefill");
  });

  it("leaves unrelated ```json blocks untouched", () => {
    const md = [
      "Here is the payload:",
      "",
      "```json",
      JSON.stringify([
        { label: "Open Slack", kind: "navigate", href: "/?tab=slack", extra: 123 },
      ]),
      "```",
    ].join("\n");
    const { cleanText, actions } = parseWorkbenchActions(md);
    expect(actions).toHaveLength(0);
    expect(cleanText).toBe(md);
  });

  it("supports bare fences, CRLF, and wrapped { actions } in workbench-actions", () => {
    const md = [
      "Done.",
      "",
      "```workbench-actions\r",
      JSON.stringify({
        actions: [{ label: "Open PR", kind: "navigate", href: "/?tab=pr-review" }],
      }) + "\r",
      "```",
    ].join("\n");
    const { cleanText, actions } = parseWorkbenchActions(md);
    expect(cleanText).toBe("Done.");
    expect(actions).toEqual([{ label: "Open PR", kind: "navigate", href: "/?tab=pr-review", prompt: undefined }]);
  });
});
