/**
 * Spec cells that fail today, each with the audit finding(s) behind it and the
 * issue that fixes it (epic #1 Decisions D17). `shell.spec.ts` expects these cells
 * to fail, and fails the run when a listed cell passes, so the table cannot go
 * stale: the pull request that fixes a cell deletes its line here. #11 checks the
 * table is empty at close-out.
 *
 * Key: `"<tab> <viewport> <theme> <check>"`, e.g. `"runs 768 dark overflow"`.
 * This file is created by #3; other tasks only delete lines from it.
 */
export interface KnownFailure {
  /** Audit finding IDs from docs/ux-audit-2026-12-13.md, e.g. `["G-1"]`. */
  findings: string[];
  /** The issue (#5–#10) whose pull request fixes this cell. */
  issue: number;
  /** One line: why it fails today. */
  reason: string;
}

export type CheckName = "overflow" | "touch" | "axe";
/** Also `contrast`: `e2e/theme.spec.ts`'s axe color-contrast cells (#5); page-caused ones are listed here too (D17). */
export type CellCheck = CheckName | "contrast";

export function cellKey(tab: string, viewport: string, theme: string, check: CellCheck): string {
  return `${tab} ${viewport} ${theme} ${check}`;
}

export const KNOWN_FAILURES: Record<string, KnownFailure> = {
};

export function isKnownFailure(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(KNOWN_FAILURES, key);
}

export function knownFailure(key: string): KnownFailure | undefined {
  return isKnownFailure(key) ? KNOWN_FAILURES[key] : undefined;
}
