import { LOCAL_HOST_ID, type HostRecord, type ProjectLocation, type ProjectTransfer, type TransferPreview } from "../types";

export interface TransferEnd {
  id: string;
  label: string;
}

/** Where the project can be copied from: each place it exists. */
export function transferSources(locations: readonly ProjectLocation[]): TransferEnd[] {
  return locations.map((l) => ({ id: l.host_id, label: l.host_name ?? "This machine" }));
}

/** Where it can be copied to: connected, enabled machines (and the hub) with no checkout yet. */
export function transferTargets(locations: readonly ProjectLocation[], hosts: readonly HostRecord[]): TransferEnd[] {
  const has = new Set(locations.map((l) => l.host_id));
  return hosts
    .filter((h) => !has.has(h.id))
    .filter((h) => h.id === LOCAL_HOST_ID || (h.enabled && h.state === "connected" && !h.removed))
    .map((h) => ({ id: h.id, label: h.id === LOCAL_HOST_ID ? "This machine" : h.name }));
}

export const transferFinished = (t: Pick<ProjectTransfer, "status">): boolean => t.status === "done" || t.status === "failed";

/** One line on how the copy will be made. */
export function transferMethod(p: Pick<TransferPreview, "has_remote" | "remote_url">): string {
  return p.has_remote
    ? `Clone from ${p.remote_url}, then carry your local work`
    : "No remote: full copy of the folder including .git";
}

/** "2 changed, 1 untracked, 3 unpushed" (zero counts are left out). */
export function transferCounts(p: Pick<TransferPreview, "dirty_files" | "untracked_files" | "unpushed_commits">): string {
  const parts = [
    p.dirty_files > 0 ? `${p.dirty_files} changed` : null,
    p.untracked_files > 0 ? `${p.untracked_files} untracked` : null,
    p.unpushed_commits > 0 ? `${p.unpushed_commits} unpushed` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "Clean";
}

/** Past tense summary of a transfer for the Locations list. */
export function transferSummary(t: ProjectTransfer): string {
  const verb = t.mode === "move" ? "Moved" : "Copied";
  const from = t.from_host_name ?? "this machine";
  const to = t.to_host_name ?? "this machine";
  if (t.status === "done") return `${verb} ${from} to ${to}${t.source_deleted ? ", original deleted" : ""}`;
  if (t.status === "failed") return `${t.mode === "move" ? "Move" : "Copy"} ${from} to ${to} failed`;
  return `${t.mode === "move" ? "Moving" : "Copying"} ${from} to ${to}`;
}
