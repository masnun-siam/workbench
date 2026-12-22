// @ui-tokens
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpCircle } from "lucide-react";
import { api } from "../api";
import { useToast } from "../lib/toast";

const KEY = ["blubird-plugin"];

/** Blubird plugin version line; turns into an update prompt when the global install is behind the marketplace. */
export function BlubirdPluginUpdate({ onlyOutdated = false, className = "" }: { onlyOutdated?: boolean; className?: string }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: KEY, queryFn: () => api.blubirdPlugin(), staleTime: 30 * 60_000, retry: false });

  const check = useMutation({
    mutationFn: () => api.blubirdPlugin(true),
    onSuccess: (s) => qc.setQueryData(KEY, s),
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not check for updates"),
  });
  const update = useMutation({
    mutationFn: api.updateBlubirdPlugin,
    onSuccess: (s) => {
      qc.setQueryData(KEY, s);
      void qc.invalidateQueries({ queryKey: ["skills"] });
      void qc.invalidateQueries({ queryKey: ["skills-meta"] });
      void qc.invalidateQueries({ queryKey: ["skill-detail"] });
      toast.info(`blubird updated to ${s.installed_version}. New sessions use it.`);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not update blubird"),
  });

  if (!data?.installed_version) return null;

  if (!data.update_available) {
    if (onlyOutdated) return null;
    return (
      <div className={`flex flex-wrap items-center gap-2 text-caption text-fg-muted ${className}`}>
        <span>
          {data.check_error
            ? `Could not check for blubird updates: ${data.check_error}`
            : `blubird ${data.installed_version} is up to date`}
        </span>
        <button
          type="button"
          onClick={() => check.mutate()}
          disabled={check.isPending}
          className="control rounded-md px-2 font-medium text-fg hover:bg-line disabled:opacity-50"
        >
          {check.isPending ? "Checking…" : "Check for updates"}
        </button>
      </div>
    );
  }

  return (
    <div className={`flex flex-wrap items-center gap-3 rounded-lg border border-accent/30 bg-accent/10 px-3 py-2 ${className}`}>
      <ArrowUpCircle className="h-4 w-4 shrink-0 text-accent" aria-hidden />
      <div className="min-w-0 flex-1 basis-48">
        <div className="text-body font-medium text-fg">blubird {data.latest_version} is available</div>
        <div className="text-caption text-fg-muted">Installed: {data.installed_version}</div>
      </div>
      <button
        type="button"
        onClick={() => update.mutate()}
        disabled={update.isPending}
        className="control shrink-0 rounded-lg bg-accent px-3 text-caption font-semibold text-surface hover:bg-accent/90 disabled:opacity-50"
      >
        {update.isPending ? "Updating…" : "Update"}
      </button>
    </div>
  );
}
