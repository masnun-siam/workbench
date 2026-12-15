import type { CliToolStatus } from "../types";

/** A brew tool with a newer version that `brew upgrade` can install (pinned ones are left alone). */
export function isOutdated(t: CliToolStatus): boolean {
  return !!(t.available && t.brew?.latest_version && !t.brew.pinned);
}

/** The command that upgrades just this tool: `brew upgrade gh` or `brew upgrade --cask antigravity-cli`. */
export function upgradeCommand(t: CliToolStatus): string | null {
  if (!isOutdated(t) || !t.brew) return null;
  return `brew upgrade ${t.brew.cask ? "--cask " : ""}${t.brew.name}`;
}

/** Sidebar dot: red when anything is missing, amber when anything is outdated, green otherwise. */
export function cliHealthState(tools: CliToolStatus[]): { missing: number; outdated: number; tone: "danger" | "warning" | "ok" } {
  const missing = tools.filter((t) => !t.available).length;
  const outdated = tools.filter(isOutdated).length;
  return { missing, outdated, tone: missing ? "danger" : outdated ? "warning" : "ok" };
}
