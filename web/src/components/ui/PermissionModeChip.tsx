// @ui-tokens
import { Lock, ShieldAlert, ShieldOff, SquarePen } from "lucide-react";
import type { PermissionMode } from "../../types";
import { permissionModeInfo } from "../../lib/permissionMode";
import { Tooltip } from "./Tooltip";

const STYLE: Record<PermissionMode, { cls: string; Icon: typeof Lock }> = {
  "accept-edits": { cls: "border-line bg-raised text-fg-muted", Icon: SquarePen },
  plan: { cls: "border-line bg-raised text-fg-muted", Icon: Lock },
  auto: { cls: "border-warning/40 bg-warning/10 text-warning", Icon: ShieldAlert },
  bypass: { cls: "border-danger/40 bg-danger/10 text-danger", Icon: ShieldOff },
};

/** Permission mode as icon and text, never colour alone (FR-9): amber for Auto, red for Bypass. */
export function PermissionModeChip({ mode }: { mode: PermissionMode }) {
  const { cls, Icon } = STYLE[mode] ?? STYLE.plan;
  const info = permissionModeInfo(mode);
  const chip = (
    <span
      tabIndex={info?.help ? 0 : undefined}
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-caption font-medium ${cls}`}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
      {info?.label ?? mode}
    </span>
  );
  // FR-16/G-23: the mode's help is meaning, so it is a Tooltip (hover, focus and long-press), not a title.
  return info?.help ? <Tooltip content={info.help}>{chip}</Tooltip> : chip;
}
