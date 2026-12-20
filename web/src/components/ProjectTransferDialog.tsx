// @ui-tokens
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Trash2 } from "lucide-react";
import { api } from "../api";
import { useHosts } from "../lib/hosts";
import { useConfirm } from "../lib/confirm";
import { transferCounts, transferFinished, transferMethod, transferSources, transferTargets } from "../lib/transfer";
import { type ProjectRecord, type ProjectTransfer, type TransferMode } from "../types";
import { Dialog } from "./ui/Dialog";
import { Field } from "./ui/Field";
import Select from "./Select";

const BTN = "control inline-flex items-center justify-center gap-1 rounded-lg border px-2.5 text-caption font-medium";
const BTN_PLAIN = `${BTN} border-line bg-raised text-fg hover:bg-line disabled:opacity-50`;
const BTN_PRIMARY = `${BTN} border-transparent bg-accent text-surface hover:bg-accent/90 disabled:opacity-50`;
const INPUT = "control w-full rounded-lg border border-line bg-surface px-3 font-mono text-body text-fg";

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Copy / move a project's checkout to another machine, then watch the transfer. */
export function ProjectTransferDialog({
  project,
  open,
  onClose,
  onChanged,
}: {
  project: ProjectRecord;
  open: boolean;
  onClose: () => void;
  /** Called when a transfer finishes or the original is deleted (projects / locations changed). */
  onChanged: () => void;
}) {
  const { data: hosts = [] } = useHosts();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const locations = useMemo(() => project.locations ?? [], [project.locations]);
  const sources = transferSources(locations);
  const targets = transferTargets(locations, hosts);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [dest, setDest] = useState<string | null>(null);
  const [transferId, setTransferId] = useState<string | null>(null);
  const [starting, setStarting] = useState<TransferMode | null>(null);
  const [error, setError] = useState("");

  // Reset when opened for another project; keep the picks valid while hosts load.
  useEffect(() => {
    if (!open) return;
    setTransferId(null);
    setDest(null);
    setError("");
  }, [open, project.id]);
  const fromId = sources.some((s) => s.id === from) ? from : (sources[0]?.id ?? "");
  const toId = targets.some((t) => t.id === to) ? to : (targets[0]?.id ?? "");
  const debouncedDest = useDebounced(dest, 500);

  const previewQ = useQuery({
    queryKey: ["transfer-preview", project.id, fromId, toId, debouncedDest ?? ""],
    queryFn: () => api.transferPreview(project.id, fromId, toId, debouncedDest || undefined),
    enabled: open && !transferId && Boolean(fromId) && Boolean(toId),
    staleTime: 0,
    gcTime: 0,
  });
  const preview = previewQ.data;

  const transferQ = useQuery({
    queryKey: ["transfer", transferId],
    queryFn: () => api.getTransfer(transferId as string),
    enabled: open && Boolean(transferId),
    refetchInterval: (q) => (q.state.data && transferFinished(q.state.data) ? false : 1500),
  });
  const transfer: ProjectTransfer | undefined = transferQ.data;
  const finished = Boolean(transfer && transferFinished(transfer));
  const doneNotified = useRef<string | null>(null);
  useEffect(() => {
    if (transfer && finished && doneNotified.current !== transfer.id) {
      doneNotified.current = transfer.id;
      void qc.invalidateQueries({ queryKey: ["transfers", project.id] });
      onChanged();
    }
  }, [transfer, finished, qc, project.id, onChanged]);

  const start = async (mode: TransferMode) => {
    setStarting(mode);
    setError("");
    try {
      const t = await api.startTransfer(project.id, { from: fromId, to: toId, dest_path: dest ?? preview?.dest_path, mode });
      setTransferId(t.id);
      void qc.invalidateQueries({ queryKey: ["transfers", project.id] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start the transfer");
    } finally {
      setStarting(null);
    }
  };

  const deleteOriginal = () => {
    if (!transfer) return;
    void confirm({
      title: "Delete the original",
      target: transfer.source_path,
      body: `The copy at ${transfer.dest_path} stays. This removes the original folder and everything in it, including ignored files such as .env.`,
      confirmLabel: "Delete original",
      danger: true,
      onConfirm: async () => {
        await api.deleteTransferSource(transfer.id);
        await transferQ.refetch();
        void qc.invalidateQueries({ queryKey: ["transfers", project.id] });
        onChanged();
      },
    });
  };

  const blocked = !preview || preview.blockers.length > 0;
  const noTargets = targets.length === 0;
  const destValue = dest ?? preview?.dest_path ?? "";

  return (
    <Dialog
      open={open}
      onClose={onClose}
      label="Copy or move to machine"
      variant="modal"
      footer={
        transferId ? (
          <button type="button" onClick={onClose} className={BTN_PLAIN}>
            Close
          </button>
        ) : (
          <>
            <button type="button" onClick={onClose} className={BTN_PLAIN}>
              Cancel
            </button>
            <button
              type="button"
              disabled={blocked || starting !== null || previewQ.isFetching}
              onClick={() => void start("copy")}
              className={BTN_PLAIN}
            >
              Copy
            </button>
            <button
              type="button"
              disabled={blocked || starting !== null || previewQ.isFetching || Boolean(preview?.move_blocker)}
              title={preview?.move_blocker ?? "Copy, verify, make the machine the default, then offer to delete the original"}
              onClick={() => void start("move")}
              className={BTN_PRIMARY}
            >
              Move
            </button>
          </>
        )
      }
    >
      <div className="space-y-3 p-4">
        <p className="text-body text-fg">
          <span className="font-semibold">{project.name}</span>
        </p>
        {!transferId && (
          <>
            {noTargets ? (
              <p className="text-body text-fg-muted">
                Every connected machine already has this project. Add one with <code className="font-mono">hc machine add</code>.
              </p>
            ) : (
              <>
                <div className="grid gap-3 sm:grid-cols-[1fr_auto_1fr] sm:items-end">
                  <Field label="From">
                    <Select
                      value={fromId}
                      onChange={(e) => setFrom(e.target.value)}
                      className="w-full rounded-lg border border-line bg-surface px-3 text-body text-fg"
                    >
                      {sources.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <ArrowRight className="mb-2 hidden h-4 w-4 text-fg-muted sm:block" aria-hidden />
                  <Field label="To">
                    <Select
                      value={toId}
                      onChange={(e) => setTo(e.target.value)}
                      className="w-full rounded-lg border border-line bg-surface px-3 text-body text-fg"
                    >
                      {targets.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
                <Field label="Destination folder" help="Must not exist or must be empty.">
                  <input value={destValue} onChange={(e) => setDest(e.target.value)} className={INPUT} spellCheck={false} />
                </Field>
                {previewQ.isError && (
                  <div role="alert" className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-caption text-danger">
                    {previewQ.error instanceof Error ? previewQ.error.message : "Could not preview the transfer"}
                  </div>
                )}
                {preview && (
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg border border-line bg-raised px-3 py-2 text-caption">
                    <dt className="text-fg-muted">Branch</dt>
                    <dd className="text-fg">{preview.branch ?? "detached HEAD"}</dd>
                    <dt className="text-fg-muted">Local work</dt>
                    <dd className="text-fg">{transferCounts(preview)}</dd>
                    <dt className="text-fg-muted">Method</dt>
                    <dd className="min-w-0 break-words text-fg">{transferMethod(preview)}</dd>
                    <dt className="text-fg-muted">Skipped</dt>
                    <dd className="text-fg">Generated folders (node_modules, target, dist, .venv, ...)</dd>
                  </dl>
                )}
                {preview && preview.blockers.length > 0 && (
                  <ul role="alert" className="space-y-1 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-caption text-danger">
                    {preview.blockers.map((b) => (
                      <li key={b}>{b}</li>
                    ))}
                  </ul>
                )}
                {preview?.move_blocker && preview.blockers.length === 0 && (
                  <p className="text-caption text-warning">Move is unavailable: {preview.move_blocker}.</p>
                )}
              </>
            )}
            {error && (
              <div role="alert" className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-caption text-danger">
                {error}
              </div>
            )}
          </>
        )}
        {transfer && (
          <div className="space-y-2" aria-live="polite">
            <p className="text-body text-fg">
              {transfer.status === "done" && "Done"}
              {transfer.status === "failed" && "Failed"}
              {(transfer.status === "queued" || transfer.status === "running") && (transfer.step ?? "Starting")}
              <span className="text-fg-muted">
                {" "}
                · {transfer.mode === "move" ? "Move" : "Copy"} to {transfer.to_host_name ?? "this machine"}
              </span>
            </p>
            <p className="break-all font-mono text-caption text-fg-muted">{transfer.dest_path}</p>
            {transfer.error && (
              <div role="alert" className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-caption text-danger">
                {transfer.error}
              </div>
            )}
            {transfer.warnings.length > 0 && (
              <ul className="space-y-1 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-caption text-warning">
                {transfer.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            )}
            <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-raised p-2 font-mono text-caption text-fg-muted">
              {transfer.log || "Waiting..."}
            </pre>
            {transfer.status === "done" && transfer.mode === "move" && (
              <div className="flex flex-wrap items-center gap-2">
                {transfer.source_deleted ? (
                  <span className="text-caption text-fg-muted">The original was deleted.</span>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={!transfer.source_deletable}
                      title={transfer.source_deletable ? undefined : (transfer.delete_blocker ?? "The original cannot be deleted")}
                      onClick={deleteOriginal}
                      className={`${BTN} border-danger/40 bg-danger/10 text-danger hover:bg-danger/20 disabled:opacity-50`}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden /> Delete original at {transfer.source_path}
                    </button>
                    {!transfer.source_deletable && (
                      <span className="text-caption text-fg-muted">{transfer.delete_blocker}</span>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}

