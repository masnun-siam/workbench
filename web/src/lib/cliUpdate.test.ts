import { describe, expect, it } from "vitest";
import type { CliToolStatus } from "../types";
import { cliHealthState, isOutdated, upgradeCommand } from "./cliUpdate";

const brew = (over: Partial<NonNullable<CliToolStatus["brew"]>> = {}) => ({
  name: "gh",
  cask: false,
  installed_version: "2.106.1",
  latest_version: "2.107.0",
  pinned: false,
  ...over,
});

describe("cliUpdate", () => {
  it("builds a formula upgrade command", () => {
    expect(upgradeCommand({ name: "gh", available: true, brew: brew() })).toBe("brew upgrade gh");
  });

  it("builds a cask upgrade command", () => {
    const t = { name: "agy", available: true, brew: brew({ name: "antigravity-cli", cask: true }) };
    expect(upgradeCommand(t)).toBe("brew upgrade --cask antigravity-cli");
  });

  it("is not outdated when up to date, pinned, or not from brew", () => {
    expect(isOutdated({ name: "gh", available: true, brew: brew({ latest_version: null }) })).toBe(false);
    expect(isOutdated({ name: "gh", available: true, brew: brew({ pinned: true }) })).toBe(false);
    expect(isOutdated({ name: "hc", available: true })).toBe(false);
    expect(upgradeCommand({ name: "hc", available: true })).toBeNull();
  });

  it("ranks missing over outdated for the sidebar dot", () => {
    const outdated = { name: "gh", available: true, brew: brew() };
    expect(cliHealthState([outdated]).tone).toBe("warning");
    expect(cliHealthState([outdated, { name: "jev", available: false }])).toEqual({ missing: 1, outdated: 1, tone: "danger" });
    expect(cliHealthState([{ name: "hc", available: true }]).tone).toBe("ok");
  });
});
