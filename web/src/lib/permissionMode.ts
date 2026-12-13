import type { PermissionMode } from "../types";

export interface PermissionModeInfo {
  value: PermissionMode;
  label: string;
  /** One line under the option: what the agent may do without asking. */
  help: string;
  /** auto and bypass act without asking; launches in them are confirmed (FR-8, FR-9). */
  risky: boolean;
}

/** The four permission modes, in the order the selects show them (FR-9). */
export const PERMISSION_MODES: readonly PermissionModeInfo[] = [
  { value: "accept-edits", label: "Accept edits", help: "Edits files without asking; asks before running commands.", risky: false },
  { value: "auto", label: "Auto", help: "Decides on its own which actions need your approval.", risky: true },
  { value: "plan", label: "Plan", help: "Read-only: explores and proposes a plan, changes nothing.", risky: false },
  { value: "bypass", label: "Bypass permissions", help: "Runs every tool and command without asking.", risky: true },
];

export function permissionModeInfo(mode: string): PermissionModeInfo | undefined {
  return PERMISSION_MODES.find((m) => m.value === mode);
}

export function isRiskyMode(mode: string): boolean {
  return permissionModeInfo(mode)?.risky ?? false;
}
