import { describe, expect, it } from "vitest";
import { defaultHostId, engineBinary, hostBlockReason, hostOptions, isRemoteOnlyProject } from "./hosts";
import type { HostRecord, ProjectLocation } from "../types";

const hub: HostRecord = {
  id: "local", name: "This machine", state: "connected", enabled: true, workspace_roots: [], max_parallel: 4, removed: false,
};
const health = (over: Partial<NonNullable<HostRecord["health"]>> = {}) => ({
  state: "connected", reachable: true, tools: { claude: true, opencode: false, git: true }, claude_logged_in: true,
  skills_dir: true, checked_at: "2026-12-19T00:00:00Z", ...over,
});
const lab = (over: Partial<HostRecord> = {}): HostRecord => ({
  id: "h1", name: "homelab", state: "connected", enabled: true, workspace_roots: [], max_parallel: 2, removed: false,
  health: health(), ...over,
});
const locs: ProjectLocation[] = [
  { host_id: "local", host_name: null, path: "/Users/me/app" },
  { host_id: "h1", host_name: "homelab", path: "/home/me/app" },
];

describe("hostBlockReason", () => {
  it("never blocks the hub", () => expect(hostBlockReason(hub, "claude")).toBeNull());
  it("allows a healthy machine", () => expect(hostBlockReason(lab(), "claude")).toBeNull());
  it("blocks disabled, offline and removed machines", () => {
    expect(hostBlockReason(lab({ enabled: false }), "claude")).toBe("homelab is disabled");
    expect(hostBlockReason(lab({ state: "unreachable" }), "claude")).toBe("homelab is offline");
    expect(hostBlockReason(lab({ state: "removed", removed: true }), "claude")).toBe("homelab was removed from hc");
  });
  it("blocks a machine missing the engine tool", () => {
    expect(hostBlockReason(lab(), "opencode")).toBe("opencode is not installed on homelab");
  });
  it("blocks claude when not logged in, but not other engines", () => {
    const h = lab({ health: health({ claude_logged_in: false, tools: { claude: true, qwen: true } }) });
    expect(hostBlockReason(h, "claude")).toBe("claude is not logged in on homelab");
    expect(hostBlockReason(h, "qwen")).toBeNull();
  });
  it("blocks an unreachable probe", () => {
    expect(hostBlockReason(lab({ health: health({ reachable: false }) }), "claude")).toBe("homelab is not reachable");
  });
  it("does not block a connected machine with no health yet", () => {
    expect(hostBlockReason(lab({ health: null }), "claude")).toBeNull();
  });
});

describe("hostOptions / defaultHostId", () => {
  it("labels the hub and carries reasons", () => {
    const opts = hostOptions(locs, [hub, lab({ state: "unreachable" })], "claude");
    expect(opts.map((o) => [o.label, o.reason, o.state])).toEqual([
      ["This machine", null, "ok"],
      ["homelab", "homelab is offline", "offline"],
    ]);
  });
  it("preselects the project default when usable", () => {
    const opts = hostOptions(locs, [hub, lab()], "claude");
    expect(defaultHostId(opts, "h1")).toBe("h1");
    expect(defaultHostId(opts, null)).toBe("local");
  });
  it("falls back to a usable option when the default is disabled", () => {
    const opts = hostOptions(locs, [hub, lab({ enabled: false })], "claude");
    expect(defaultHostId(opts, "h1")).toBe("local");
  });
});

describe("helpers", () => {
  it("detects remote-only projects", () => {
    expect(isRemoteOnlyProject({ path: "hc://homelab/home/me/x" })).toBe(true);
    expect(isRemoteOnlyProject({ path: "/Users/me/x" })).toBe(false);
  });
  it("maps engines to binaries", () => expect(engineBinary("qwen")).toBe("qwen"));
});
