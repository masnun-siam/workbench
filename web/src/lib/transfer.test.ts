import { describe, expect, it } from "vitest";
import type { HostRecord, ProjectLocation, ProjectTransfer } from "../types";
import { transferCounts, transferMethod, transferSources, transferSummary, transferTargets } from "./transfer";

const host = (id: string, over: Partial<HostRecord> = {}): HostRecord => ({
  id,
  name: id,
  state: "connected",
  enabled: true,
  workspace_roots: [],
  max_parallel: 2,
  removed: false,
  ...over,
});

describe("transfer helpers", () => {
  const locations: ProjectLocation[] = [{ host_id: "h1", host_name: "homelab", path: "/srv/a" }];
  it("sources are the existing locations", () => {
    expect(transferSources(locations)).toEqual([{ id: "h1", label: "homelab" }]);
    expect(transferSources([{ host_id: "local", host_name: null, path: "/a" }])[0].label).toBe("This machine");
  });
  it("targets skip machines that have the project, are offline, disabled or removed", () => {
    const hosts = [
      host("local", { name: "This machine" }),
      host("h1"),
      host("h2"),
      host("h3", { state: "unreachable" }),
      host("h4", { enabled: false }),
      host("h5", { removed: true, state: "removed" }),
    ];
    expect(transferTargets(locations, hosts).map((t) => t.id)).toEqual(["local", "h2"]);
    expect(transferTargets([{ host_id: "local", host_name: null, path: "/a" }], hosts).map((t) => t.id)).toEqual(["h1", "h2"]);
  });
  it("describes the method and the counts", () => {
    expect(transferMethod({ has_remote: true, remote_url: "https://x/y.git" })).toContain("Clone from https://x/y.git");
    expect(transferMethod({ has_remote: false })).toContain("full copy");
    expect(transferCounts({ dirty_files: 2, untracked_files: 0, unpushed_commits: 1 })).toBe("2 changed, 1 unpushed");
    expect(transferCounts({ dirty_files: 0, untracked_files: 0, unpushed_commits: 0 })).toBe("Clean");
  });
  it("summarises a transfer", () => {
    const t = {
      mode: "move",
      status: "done",
      from_host_name: null,
      to_host_name: "homelab",
      source_deleted: true,
    } as ProjectTransfer;
    expect(transferSummary(t)).toBe("Moved this machine to homelab, original deleted");
    expect(transferSummary({ ...t, mode: "copy", status: "failed" })).toBe("Copy this machine to homelab failed");
  });
});
