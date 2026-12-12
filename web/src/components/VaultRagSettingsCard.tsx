import { useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { api } from "../api";
import type { VaultRagStatus, WorkbenchSettings } from "../types";

interface Props {
  form: WorkbenchSettings;
  setForm: (next: WorkbenchSettings) => void;
}

const inputCls =
  "mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2.5 font-mono text-xs text-zinc-100 sm:py-2";

/** Vault RAG: index status, Reindex button and the vault_rag_* settings. */
export function VaultRagSettingsCard({ form, setForm }: Props) {
  const [status, setStatus] = useState<VaultRagStatus | null>(null);
  const [err, setErr] = useState("");
  const [reindexing, setReindexing] = useState(false);
  const [excludeText, setExcludeText] = useState((form.vault_rag_exclude ?? []).join(", "));

  const refresh = () =>
    api
      .vaultRagStatus()
      .then((s) => {
        setStatus(s);
        setErr("");
      })
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)));

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, []);

  const reindex = async () => {
    setReindexing(true);
    try {
      await api.vaultRagReindex();
      await refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setReindexing(false);
    }
  };

  const lastRun = status?.last_run;
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 sm:p-5 space-y-3">
      <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
        Vault search (notes_search)
      </h2>
      <label className="flex items-center gap-2 text-xs text-zinc-300">
        <input
          type="checkbox"
          checked={form.vault_rag_enabled ?? true}
          onChange={(e) => setForm({ ...form, vault_rag_enabled: e.target.checked })}
        />
        Index the Obsidian vault so the front door can search it by meaning and keyword
      </label>

      <div className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-300 space-y-1">
        {err && <div className="text-red-400">{err}</div>}
        {!status && !err && <div className="text-zinc-500">Loading status...</div>}
        {status && (
          <>
            <div>
              {status.notes} notes, {status.chunks} chunks indexed
              {status.chunks_without_vectors > 0 && (
                <span className="text-amber-400"> ({status.chunks_without_vectors} without vectors yet)</span>
              )}
              {status.syncing && (
                <span className="ml-2 inline-flex items-center gap-1 text-zinc-400">
                  <Loader2 className="h-3 w-3 animate-spin" /> indexing
                </span>
              )}
            </div>
            <div>
              Ollama{" "}
              <span className={status.ollama_reachable ? "text-emerald-400" : "text-red-400"}>
                {status.ollama_reachable ? "reachable" : "not reachable"}
              </span>
              , model <span className="font-mono">{status.model}</span>{" "}
              <span className={status.model_available ? "text-emerald-400" : "text-amber-400"}>
                {status.model_available ? "ready" : "not pulled"}
              </span>
              {!status.model_available && status.ollama_reachable && (
                <span className="text-zinc-500"> (run: ollama pull {status.model})</span>
              )}
            </div>
            <div className="text-zinc-500">
              Last run:{" "}
              {lastRun
                ? `${new Date(lastRun.finished_at).toLocaleString()}, ${(lastRun.duration_ms / 1000).toFixed(1)}s, ${lastRun.files_indexed} files indexed, ${lastRun.files_removed} removed, ${lastRun.chunks_embedded} chunks embedded`
                : "not yet"}
            </div>
            {(lastRun?.error || status.last_error) && (
              <div className="text-amber-400">{lastRun?.error || status.last_error}</div>
            )}
          </>
        )}
      </div>
      <button
        type="button"
        onClick={reindex}
        disabled={reindexing || status?.syncing}
        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 px-3 py-1.5 text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
      >
        <RefreshCw className={`h-3.5 w-3.5 ${reindexing || status?.syncing ? "animate-spin" : ""}`} />
        Reindex
      </button>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="block text-xs text-zinc-400">Embedding model (Ollama)</label>
          <input
            value={form.vault_rag_model ?? "embeddinggemma"}
            onChange={(e) => setForm({ ...form, vault_rag_model: e.target.value })}
            placeholder="embeddinggemma"
            className={inputCls}
          />
          <p className="mt-1 text-[11px] text-zinc-500">Changing the model re-embeds the whole vault.</p>
        </div>
        <div>
          <label className="block text-xs text-zinc-400">Ollama URL</label>
          <input
            value={form.vault_rag_ollama_url ?? "http://127.0.0.1:11434"}
            onChange={(e) => setForm({ ...form, vault_rag_ollama_url: e.target.value })}
            placeholder="http://127.0.0.1:11434"
            className={inputCls}
          />
        </div>
        <div className="sm:col-span-2">
          <label className="block text-xs text-zinc-400">Excluded vault folders (comma separated, relative)</label>
          <input
            value={excludeText}
            onChange={(e) => {
              const text = e.target.value;
              setExcludeText(text);
              setForm({
                ...form,
                vault_rag_exclude: text.split(",").map((t) => t.trim()).filter(Boolean),
              });
            }}
            placeholder="Journal/Private, Archive"
            className={inputCls}
          />
        </div>
      </div>
      <label className="flex items-center gap-2 text-xs text-zinc-300">
        <input
          type="checkbox"
          checked={form.vault_rag_hermes ?? false}
          onChange={(e) => setForm({ ...form, vault_rag_hermes: e.target.checked })}
        />
        Also let the Hermes front door search the vault (its models run in the cloud, so note excerpts leave this machine)
      </label>
      <p className="text-[11px] text-zinc-500">Save settings below to apply changes.</p>
    </div>
  );
}
