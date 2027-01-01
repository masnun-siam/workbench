// @ui-tokens
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { ProxyPanel } from "./CoordinatorProxyPanel";
import { Dialog } from "./ui/Dialog";
import type { RunProxyView, RunRecord } from "../types";

export const runProxyKey = (runId: string) => ["run-proxy", runId] as const;

/** Front-door chats and proxy sessions never have a proxy of their own. */
export function canHaveProxy(run: Pick<RunRecord, "mode">) {
  return run.mode !== "frontdoor" && run.mode !== "proxy";
}

/** Proxy state of a run, polled while its session is live. */
export function useRunProxy(runId: string, opts: { enabled: boolean; live: boolean }) {
  return useQuery({
    queryKey: runProxyKey(runId),
    queryFn: () => api.runProxy(runId),
    enabled: opts.enabled,
    refetchInterval: opts.live ? 3000 : false,
    refetchIntervalInBackground: false,
  });
}

/** What the open question card says about the proxy; null when it has no part in it. */
export function proxyCardNote(view?: RunProxyView): { deciding: boolean; text: string } | null {
  if (!view?.active || view.kind !== "run") return null;
  const q = view.question;
  switch (q?.state) {
    case undefined:
    case "asking":
      return { deciding: true, text: "Proxy is deciding… You can still answer first." };
    case "held":
      return { deciding: false, text: `Held for you${q?.reason ? `: ${q.reason}` : ""}` };
    case "timed_out":
      return { deciding: false, text: "Held for you: proxy timed out" };
    case "failed":
      return { deciding: false, text: `Held for you${q?.reason ? `: ${q.reason}` : ""}` };
    default:
      return null;
  }
}

/** The decisions popup of a run: what its proxy decided, with attach and detach. */
export function RunProxyDialog({
  run,
  open,
  onClose,
  onOpenPty,
}: {
  run: RunRecord;
  open: boolean;
  onClose: () => void;
  onOpenPty?: (ptyId: string) => void;
}) {
  const { data: view, error, isLoading } = useRunProxy(run.id, { enabled: open, live: open });
  const coordinator = view?.kind === "coordinator";
  return (
    <Dialog open={open} onClose={onClose} label="Proxy decisions" className="sm:max-w-2xl!" viewKey={run.id}>
      <div className="min-h-0 overflow-y-auto p-3 sm:p-4">
        <ProxyPanel
          view={view}
          loadError={error}
          isLoading={isLoading}
          queryKey={runProxyKey(run.id)}
          target={run.title}
          asker={coordinator ? "coordinator" : "run"}
          detachLabel="Detach proxy"
          layout="list"
          onAttach={() => api.attachRunProxy(run.id)}
          onDetach={() => api.detachRunProxy(run.id)}
          onDelete={(id) => (coordinator ? api.deleteCoordinatorProxy(id) : api.deleteRunProxy(id))}
          onOpenPty={
            onOpenPty &&
            ((id) => {
              onClose();
              onOpenPty(id);
            })
          }
        />
      </div>
    </Dialog>
  );
}
