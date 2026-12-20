import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { LOCAL_HOST_ID, type HostRecord, type ProjectLocation, type ProjectRecord } from "../types";

/** Project paths of machine-only projects start with this (the project exists on a remote only). */
export const REMOTE_PATH_PREFIX = "hc://";

export const isRemoteOnlyProject = (p: { path?: string | null } | null | undefined): boolean =>
  Boolean(p?.path?.startsWith(REMOTE_PATH_PREFIX));

/** The binary an engine needs on a machine (matches the server's `check_launchable`). */
export function engineBinary(engine: string): string {
  return engine === "hermes" ? "claude" : engine;
}

/** Why a machine cannot start `engine` right now, or null when it can. Mirrors `check_launchable`. */
export function hostBlockReason(host: HostRecord | undefined, engine?: string): string | null {
  if (!host) return "This machine is unknown";
  if (host.id === LOCAL_HOST_ID) return null;
  const name = host.name;
  if (!host.enabled) return `${name} is disabled`;
  if (host.state === "removed" || host.removed) return `${name} was removed from hc`;
  if (host.state !== "connected") return `${name} is offline`;
  const h = host.health;
  // No health yet: the server probes a connected machine before launching, so don't block.
  if (!h) return null;
  if (!h.reachable) return `${name} is not reachable`;
  if (engine) {
    const bin = engineBinary(engine);
    if (h.tools[bin] === false) return `${bin} is not installed on ${name}`;
    if (bin === "claude" && !h.claude_logged_in) return `claude is not logged in on ${name}`;
  }
  return null;
}

export interface HostOption {
  id: string;
  label: string;
  path: string;
  state: "ok" | "offline" | "blocked";
  /** Set when the option is disabled. */
  reason: string | null;
}

/** One option per place the project exists, in `locations` order, with its disabled reason. */
export function hostOptions(
  locations: readonly ProjectLocation[],
  hosts: readonly HostRecord[],
  engine?: string,
): HostOption[] {
  return locations.map((loc) => {
    const host = hosts.find((h) => h.id === loc.host_id);
    const reason = hosts.length === 0 ? null : hostBlockReason(host, engine);
    const offline = Boolean(host && host.id !== LOCAL_HOST_ID && host.state !== "connected");
    return {
      id: loc.host_id,
      label: loc.host_name ?? host?.name ?? "This machine",
      path: loc.path,
      state: offline ? "offline" : reason ? "blocked" : "ok",
      reason,
    };
  });
}

/** The option to preselect: the project default when usable, else the first usable one. */
export function defaultHostId(options: readonly HostOption[], preferred?: string | null): string {
  const usable = options.filter((o) => !o.reason);
  return (
    usable.find((o) => o.id === preferred)?.id ??
    usable[0]?.id ??
    options.find((o) => o.id === preferred)?.id ??
    options[0]?.id ??
    ""
  );
}

export function useHosts() {
  return useQuery({ queryKey: ["hosts"], queryFn: api.listHosts, staleTime: 15_000 });
}

export interface LaunchHost {
  /** More than one location: show the picker. */
  showPicker: boolean;
  options: HostOption[];
  hostId: string;
  setHostId: (id: string) => void;
  /** The `host` field for a create-run / dispatch request; undefined = let the server decide. */
  host: string | undefined;
  /** Single remote location: "on homelab". */
  remoteNote: string | null;
  /** Reason the chosen machine cannot launch (null = fine). */
  blocked: string | null;
}

/** Machine choice for a launch surface bound to a project; `project` null (home directory) has none. */
export function useLaunchHost(project: ProjectRecord | null | undefined, engine?: string): LaunchHost {
  const { data: hosts = [] } = useHosts();
  const locations = project?.locations;
  const options = useMemo(() => hostOptions(locations ?? [], hosts, engine), [locations, hosts, engine]);
  const showPicker = options.length > 1;
  const [picked, setPicked] = useState<string | null>(null);
  const projectId = project?.id;
  useEffect(() => setPicked(null), [projectId]);
  const hostId = useMemo(() => {
    if (picked && options.some((o) => o.id === picked)) return picked;
    return defaultHostId(options, project?.default_host_id);
  }, [picked, options, project?.default_host_id]);
  const chosen = options.find((o) => o.id === hostId);
  const only = options.length === 1 ? options[0] : null;
  return {
    showPicker,
    options,
    hostId,
    setHostId: setPicked,
    host: showPicker ? hostId : undefined,
    remoteNote: only && only.id !== LOCAL_HOST_ID ? `on ${only.label}` : null,
    blocked: showPicker ? (chosen?.reason ?? null) : null,
  };
}
