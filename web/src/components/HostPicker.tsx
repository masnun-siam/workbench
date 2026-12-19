// @ui-tokens
import { Field } from "./ui/Field";
import Select from "./Select";
import { type LaunchHost } from "../lib/hosts";

/** Machine picker for a launch surface; renders nothing unless the project exists on more than one machine. */
export function HostPicker({
  launch,
  className = "",
  compact = false,
}: {
  launch: LaunchHost;
  className?: string;
  /** A bare select (no label) for dense control bars; the reason shows as its tooltip. */
  compact?: boolean;
}) {
  if (!launch.showPicker) return null;
  const chosen = launch.options.find((o) => o.id === launch.hostId);
  const options = launch.options.map((o) => (
    <option key={o.id} value={o.id} disabled={Boolean(o.reason)} data-hint={o.reason ?? o.path}>
      {o.label}
      {o.state === "offline" ? " (offline)" : ""}
    </option>
  ));
  if (compact) {
    return (
      <Select
        aria-label="Machine"
        title={launch.blocked ?? chosen?.path}
        value={launch.hostId}
        onChange={(e) => launch.setHostId(e.target.value)}
        className={`rounded-lg border bg-surface px-2.5 text-caption font-medium ${
          launch.blocked ? "border-danger/50 text-danger" : "border-line text-fg"
        } ${className}`}
      >
        {options}
      </Select>
    );
  }
  return (
    <Field
      label="Machine"
      className={className}
      error={launch.blocked}
      help={!launch.blocked && chosen ? chosen.path : undefined}
    >
      <Select
        value={launch.hostId}
        onChange={(e) => launch.setHostId(e.target.value)}
        className="w-full rounded-lg border border-line bg-surface px-3 text-body text-fg"
      >
        {options}
      </Select>
    </Field>
  );
}

/** Single remote location: a small "on homelab" note. */
export function HostNote({ launch }: { launch: LaunchHost }) {
  if (!launch.remoteNote) return null;
  return <p className="text-caption text-fg-muted">Runs {launch.remoteNote}</p>;
}
