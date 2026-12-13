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
  "ask 390 dark touch": { findings: ["A-40", "C-54", "G-06"], issue: 7, reason: "3 page control(s) under 44px (e.g. \"history\"); shell header icons also need #6" },
  "ask 390 light touch": { findings: ["A-40", "C-54", "G-06"], issue: 7, reason: "3 page control(s) under 44px (e.g. \"history\"); shell header icons also need #6" },
  "flows 768 dark touch": { findings: ["A-60", "A-67", "G-05"], issue: 7, reason: "11 page control(s) under 32px (e.g. \"Mark done\"); shell header icons also need #6" },
  "flows 1440 dark touch": { findings: ["A-60", "A-67", "G-05"], issue: 7, reason: "11 page control(s) under 32px (e.g. \"Mark done\"); shell header icons also need #6" },
  "flows 768 light touch": { findings: ["A-60", "A-67", "G-05"], issue: 7, reason: "11 page control(s) under 32px (e.g. \"Mark done\"); shell header icons also need #6" },
  "flows 1440 light touch": { findings: ["A-60", "A-67", "G-05"], issue: 7, reason: "11 page control(s) under 32px (e.g. \"Mark done\"); shell header icons also need #6" },
  "home 390 dark touch": { findings: ["A-23", "A-33", "C-54", "G-06"], issue: 7, reason: "19 page control(s) under 44px (e.g. \"Browse Issues\"); shell header icons also need #6" },
  "home 768 dark touch": { findings: ["A-23", "A-33", "A-67", "G-05"], issue: 7, reason: "5 page control(s) under 32px (e.g. \"Refresh Pulse (bypasses 3m PR \"); shell header icons also need #6" },
  "home 1440 dark touch": { findings: ["A-23", "A-33", "A-67", "G-05"], issue: 7, reason: "5 page control(s) under 32px (e.g. \"Refresh Pulse (bypasses 3m PR \"); shell header icons also need #6" },
  "home 390 light touch": { findings: ["A-23", "A-33", "C-54", "G-06"], issue: 7, reason: "19 page control(s) under 44px (e.g. \"Browse Issues\"); shell header icons also need #6" },
  "home 768 light touch": { findings: ["A-23", "A-33", "A-67", "G-05"], issue: 7, reason: "5 page control(s) under 32px (e.g. \"Refresh Pulse (bypasses 3m PR \"); shell header icons also need #6" },
  "home 1440 light touch": { findings: ["A-23", "A-33", "A-67", "G-05"], issue: 7, reason: "5 page control(s) under 32px (e.g. \"Refresh Pulse (bypasses 3m PR \"); shell header icons also need #6" },
  "make 390 dark touch": { findings: ["B-62", "C-54", "G-06"], issue: 8, reason: "2 page control(s) under 44px (e.g. \"Reload\"); shell header icons also need #6" },
  "make 390 light touch": { findings: ["B-62", "C-54", "G-06"], issue: 8, reason: "2 page control(s) under 44px (e.g. \"Reload\"); shell header icons also need #6" },
  "notes 390 dark touch": { findings: ["C-54", "D-26", "G-06"], issue: 10, reason: "8 page control(s) under 44px (e.g. \"Files (1)\"); shell header icons also need #6" },
  "notes 768 dark overflow": { findings: ["G-37", "D-14"], issue: 10, reason: "3-pane layout: toolbar chip rows overflow the 40px-wide pane; also needs #6 (tablet shell)" },
  "notes 768 dark touch": { findings: ["A-67", "D-26", "G-05"], issue: 10, reason: "1 page control(s) under 32px (e.g. \"Rescan folder\"); shell header icons also need #6" },
  "notes 1440 dark touch": { findings: ["A-67", "D-26", "G-05"], issue: 10, reason: "1 page control(s) under 32px (e.g. \"Rescan folder\"); shell header icons also need #6" },
  "notes 390 light touch": { findings: ["C-54", "D-26", "G-06"], issue: 10, reason: "8 page control(s) under 44px (e.g. \"Files (1)\"); shell header icons also need #6" },
  "notes 768 light overflow": { findings: ["G-37", "D-14"], issue: 10, reason: "3-pane layout: toolbar chip rows overflow the 40px-wide pane; also needs #6 (tablet shell)" },
  "notes 768 light touch": { findings: ["A-67", "D-26", "G-05"], issue: 10, reason: "1 page control(s) under 32px (e.g. \"Rescan folder\"); shell header icons also need #6" },
  "notes 1440 light touch": { findings: ["A-67", "D-26", "G-05"], issue: 10, reason: "1 page control(s) under 32px (e.g. \"Rescan folder\"); shell header icons also need #6" },
  "pr-review 390 dark touch": { findings: ["C-54", "G-06"], issue: 9, reason: "7 page control(s) under 44px (e.g. \"workbench\"); shell header icons also need #6" },
  "pr-review 768 dark touch": { findings: ["A-67", "C-54", "G-05"], issue: 9, reason: "5 page control(s) under 32px (e.g. \"Refresh PRs\"); shell header icons also need #6" },
  "pr-review 1440 dark touch": { findings: ["A-67", "C-54", "G-05"], issue: 9, reason: "5 page control(s) under 32px (e.g. \"Refresh PRs\"); shell header icons also need #6" },
  "pr-review 390 light touch": { findings: ["C-54", "G-06"], issue: 9, reason: "7 page control(s) under 44px (e.g. \"workbench\"); shell header icons also need #6" },
  "pr-review 768 light touch": { findings: ["A-67", "C-54", "G-05"], issue: 9, reason: "5 page control(s) under 32px (e.g. \"Refresh PRs\"); shell header icons also need #6" },
  "pr-review 1440 light touch": { findings: ["A-67", "C-54", "G-05"], issue: 9, reason: "5 page control(s) under 32px (e.g. \"Refresh PRs\"); shell header icons also need #6" },
  "projects 390 dark touch": { findings: ["B-06", "C-54", "G-06"], issue: 8, reason: "2 page control(s) under 44px (e.g. \"Scan workspace roots\"); shell header icons also need #6" },
  "projects 768 dark touch": { findings: ["A-67", "B-06", "G-05"], issue: 8, reason: "3 page control(s) under 32px (e.g. \"Scan workspace roots\"); shell header icons also need #6" },
  "projects 1440 dark touch": { findings: ["A-67", "B-06", "G-05"], issue: 8, reason: "3 page control(s) under 32px (e.g. \"Scan workspace roots\"); shell header icons also need #6" },
  "projects 390 light touch": { findings: ["B-06", "C-54", "G-06"], issue: 8, reason: "2 page control(s) under 44px (e.g. \"Scan workspace roots\"); shell header icons also need #6" },
  "projects 768 light touch": { findings: ["A-67", "B-06", "G-05"], issue: 8, reason: "3 page control(s) under 32px (e.g. \"Scan workspace roots\"); shell header icons also need #6" },
  "projects 1440 light touch": { findings: ["A-67", "B-06", "G-05"], issue: 8, reason: "3 page control(s) under 32px (e.g. \"Scan workspace roots\"); shell header icons also need #6" },
  "quick-notes 390 dark axe": { findings: ["A-67", "D-06", "D-10", "D-12", "G-20"], issue: 10, reason: "select-name on page controls; color-contrast (#5) and Needs Attention label-content-name-mismatch (#6) also" },
  "quick-notes 390 dark touch": { findings: ["C-54", "D-05", "G-06"], issue: 10, reason: "9 page control(s) under 44px (e.g. \"New\"); shell header icons also need #6" },
  "quick-notes 768 dark axe": { findings: ["A-67", "D-06", "D-10", "D-12", "G-20"], issue: 10, reason: "button-name, select-name on page controls; color-contrast (#5) and Needs Attention label-content-name-mismatch (#6) also" },
  "quick-notes 768 dark touch": { findings: ["A-67", "D-05", "G-05"], issue: 10, reason: "19 page control(s) under 32px (e.g. \"Select note\"); shell header icons also need #6" },
  "quick-notes 1440 dark axe": { findings: ["A-67", "D-06", "D-10", "D-12", "G-20"], issue: 10, reason: "button-name, select-name on page controls; color-contrast (#5) and Needs Attention label-content-name-mismatch (#6) also" },
  "quick-notes 1440 dark touch": { findings: ["A-67", "D-05", "G-05"], issue: 10, reason: "19 page control(s) under 32px (e.g. \"Select note\"); shell header icons also need #6" },
  "quick-notes 390 light axe": { findings: ["A-67", "D-06", "D-10", "D-12", "G-20"], issue: 10, reason: "select-name on page controls; color-contrast (#5) and Needs Attention label-content-name-mismatch (#6) also" },
  "quick-notes 390 light touch": { findings: ["C-54", "D-05", "G-06"], issue: 10, reason: "9 page control(s) under 44px (e.g. \"New\"); shell header icons also need #6" },
  "quick-notes 768 light axe": { findings: ["A-67", "D-06", "D-10", "D-12", "G-20"], issue: 10, reason: "button-name, select-name on page controls; color-contrast (#5) and Needs Attention label-content-name-mismatch (#6) also" },
  "quick-notes 768 light touch": { findings: ["A-67", "D-05", "G-05"], issue: 10, reason: "19 page control(s) under 32px (e.g. \"Select note\"); shell header icons also need #6" },
  "quick-notes 1440 light axe": { findings: ["A-67", "D-06", "D-10", "D-12", "G-20"], issue: 10, reason: "button-name, select-name on page controls; color-contrast (#5) and Needs Attention label-content-name-mismatch (#6) also" },
  "quick-notes 1440 light touch": { findings: ["A-67", "D-05", "G-05"], issue: 10, reason: "19 page control(s) under 32px (e.g. \"Select note\"); shell header icons also need #6" },
  "runs 390 dark touch": { findings: ["B-28", "B-37", "C-54", "G-06"], issue: 8, reason: "10 page control(s) under 44px (e.g. \"RunsWorkbench Runs (2)\"); shell header icons also need #6" },
  "runs 390 light touch": { findings: ["B-28", "B-37", "C-54", "G-06"], issue: 8, reason: "10 page control(s) under 44px (e.g. \"RunsWorkbench Runs (2)\"); shell header icons also need #6" },
  "settings 390 dark touch": { findings: ["C-54", "D-42", "D-57", "G-06"], issue: 10, reason: "12 page control(s) under 44px (e.g. \"General\"); shell header icons also need #6" },
  "settings 768 dark touch": { findings: ["A-67", "D-42", "D-57", "G-05"], issue: 10, reason: "1 page control(s) under 32px (e.g. \"Remove /home/dev/projects\"); shell header icons also need #6" },
  "settings 390 light touch": { findings: ["C-54", "D-42", "D-57", "G-06"], issue: 10, reason: "12 page control(s) under 44px (e.g. \"General\"); shell header icons also need #6" },
  "settings 768 light touch": { findings: ["A-67", "D-42", "D-57", "G-05"], issue: 10, reason: "1 page control(s) under 32px (e.g. \"Remove /home/dev/projects\"); shell header icons also need #6" },
  "settings 1440 dark touch": { findings: ["A-67", "D-42", "D-57", "G-05"], issue: 10, reason: "1 page control(s) under 32px (e.g. \"Remove /home/dev/projects\"); shell header icons also need #6" },
  "settings 1440 light touch": { findings: ["A-67", "D-42", "D-57", "G-05"], issue: 10, reason: "1 page control(s) under 32px (e.g. \"Remove /home/dev/projects\"); shell header icons also need #6" },
  "skills 390 dark touch": { findings: ["B-59", "C-54", "G-06"], issue: 8, reason: "11 page control(s) under 44px (e.g. \"Refresh from Disk\"); shell header icons also need #6" },
  "skills 390 light touch": { findings: ["B-59", "C-54", "G-06"], issue: 8, reason: "11 page control(s) under 44px (e.g. \"Refresh from Disk\"); shell header icons also need #6" },
  "slack 390 dark touch": { findings: ["C-54", "G-06"], issue: 9, reason: "11 page control(s) under 44px (e.g. \"New Template\"); shell header icons also need #6" },
  "slack 390 light touch": { findings: ["C-54", "G-06"], issue: 9, reason: "11 page control(s) under 44px (e.g. \"New Template\"); shell header icons also need #6" },
  "tasks 390 dark touch": { findings: ["C-54", "G-06"], issue: 9, reason: "5 page control(s) under 44px (e.g. \"workbench\"); shell header icons also need #6" },
  "tasks 768 dark touch": { findings: ["A-67", "C-54", "G-05"], issue: 9, reason: "1 page control(s) under 32px (e.g. \"Refresh\"); shell header icons also need #6" },
  "tasks 1440 dark touch": { findings: ["A-67", "C-54", "G-05"], issue: 9, reason: "1 page control(s) under 32px (e.g. \"Refresh\"); shell header icons also need #6" },
  "tasks 390 light touch": { findings: ["C-54", "G-06"], issue: 9, reason: "5 page control(s) under 44px (e.g. \"workbench\"); shell header icons also need #6" },
  "tasks 768 light touch": { findings: ["A-67", "C-54", "G-05"], issue: 9, reason: "1 page control(s) under 32px (e.g. \"Refresh\"); shell header icons also need #6" },
  "tasks 1440 light touch": { findings: ["A-67", "C-54", "G-05"], issue: 9, reason: "1 page control(s) under 32px (e.g. \"Refresh\"); shell header icons also need #6" },
  "vibexp 390 dark overflow": { findings: ["C-53"], issue: 9, reason: "header selector row is 12px wider than the phone column" },
  "vibexp 390 dark touch": { findings: ["C-54", "G-06"], issue: 9, reason: "14 page control(s) under 44px (e.g. \"workbench\"); shell header icons also need #6" },
  "vibexp 768 dark touch": { findings: ["A-67", "C-54", "G-05"], issue: 9, reason: "1 page control(s) under 32px (e.g. \"Re-match the project by its gi\"); shell header icons also need #6" },
  "vibexp 1440 dark touch": { findings: ["A-67", "C-54", "G-05"], issue: 9, reason: "1 page control(s) under 32px (e.g. \"Re-match the project by its gi\"); shell header icons also need #6" },
  "vibexp 390 light overflow": { findings: ["C-53"], issue: 9, reason: "header selector row is 12px wider than the phone column" },
  "vibexp 390 light touch": { findings: ["C-54", "G-06"], issue: 9, reason: "14 page control(s) under 44px (e.g. \"workbench\"); shell header icons also need #6" },
  "vibexp 768 light touch": { findings: ["A-67", "C-54", "G-05"], issue: 9, reason: "1 page control(s) under 32px (e.g. \"Re-match the project by its gi\"); shell header icons also need #6" },
  "vibexp 1440 light touch": { findings: ["A-67", "C-54", "G-05"], issue: 9, reason: "1 page control(s) under 32px (e.g. \"Re-match the project by its gi\"); shell header icons also need #6" },
};

export function isKnownFailure(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(KNOWN_FAILURES, key);
}

export function knownFailure(key: string): KnownFailure | undefined {
  return isKnownFailure(key) ? KNOWN_FAILURES[key] : undefined;
}
