// @ui-tokens
import Select from "../Select";
import type { PermissionMode } from "../../types";
import { PERMISSION_MODES } from "../../lib/permissionMode";

/** The shared permission-mode picker (FR-9): each option shows its help line. */
export function PermissionModeSelect({
  value,
  onChange,
  className = "",
  id,
  "aria-label": ariaLabel = "Permission mode",
  disabled,
}: {
  value: PermissionMode;
  onChange: (mode: PermissionMode) => void;
  className?: string;
  id?: string;
  "aria-label"?: string;
  disabled?: boolean;
}) {
  return (
    <Select
      id={id}
      value={value}
      disabled={disabled}
      aria-label={ariaLabel}
      onChange={(e) => onChange(e.target.value as PermissionMode)}
      className={className}
    >
      {PERMISSION_MODES.map((m) => (
        <option key={m.value} value={m.value} data-hint={m.help}>
          {m.label}
        </option>
      ))}
    </Select>
  );
}
