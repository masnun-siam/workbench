// @ui-tokens
import { MapPin } from "lucide-react";
import { HostBadge } from "./HostBadge";
import { Time } from "./ui/Time";
import { useHosts } from "../lib/hosts";
import { LOCAL_HOST_ID, type ProjectRecord } from "../types";

/** Where a project exists: machine, path, last scan. */
export function ProjectLocations({ project }: { project: ProjectRecord }) {
  const { data: hosts = [] } = useHosts();
  const locations = project.locations ?? [];
  if (locations.length === 0) return null;
  return (
    <section aria-labelledby="project-locations-heading" className="mt-2">
      <h3 id="project-locations-heading" className="flex items-center gap-1.5 text-body font-semibold text-fg">
        <MapPin className="h-4 w-4 text-accent" aria-hidden /> Locations
      </h3>
      <ul className="mt-1 space-y-1">
        {locations.map((loc) => {
          const host = hosts.find((h) => h.id === loc.host_id);
          const offline = loc.host_id !== LOCAL_HOST_ID && host && host.state !== "connected";
          return (
            <li key={loc.host_id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption">
              {loc.host_name ? (
                <HostBadge hostName={loc.host_name} hostState={offline ? "offline" : "connected"} />
              ) : (
                <span className="font-medium text-fg">This machine</span>
              )}
              <span className="min-w-0 truncate font-mono text-fg-muted" title={loc.path}>
                {loc.path}
              </span>
              {loc.last_scanned_at && (
                <span className="text-fg-muted">
                  scanned <Time value={loc.last_scanned_at} />
                </span>
              )}
              {project.default_host_id === loc.host_id && <span className="text-fg-muted">default</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
