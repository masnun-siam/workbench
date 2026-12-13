// @ui-tokens
import { useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { api } from "../api";
import type { VaultRagStatus, WorkbenchSettings } from "../types";
import { Switch } from "./ui/Switch";
import { Field } from "./ui/Field";
import { formatTime, formatNumber } from "../lib/format";
import { Callout, SaveHint, SettingsCard, monoInputCls, secondaryBtn } from "./settings/SettingsParts";

interface Props {
  form: WorkbenchSettings;
  setForm: (next: WorkbenchSettings) => void;
}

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
  const busy = reindexing || !!status?.syncing;
  return (
    <SettingsCard title="Vault search" description="Lets the front door search your Obsidian notes by meaning and keyword.">
      <Switch
        label="Index the Obsidian vault"
        description="Needed for Search contents in Notes and for front-door vault search."
        checked={form.vault_rag_enabled ?? true}
        onChange={(v) => setForm({ ...form, vault_rag_enabled: v })}
      />
      <SaveHint mode="bar" />

      <div className="space-y-1 rounded-lg border border-line bg-surface px-3 py-2 text-caption text-fg">
        {err && <div className="text-danger">{err}</div>}
        {!status && !err && <div className="text-fg-muted">Loading status...</div>}
        {status && (
          <>
            <div>
              {formatNumber(status.notes)} notes, {formatNumber(status.chunks)} chunks indexed
              {status.chunks_without_vectors > 0 && (
                <span className="text-warning"> ({formatNumber(status.chunks_without_vectors)} without vectors yet)</span>
              )}
            </div>
            <div>
              Ollama{" "}
              <span className={status.ollama_reachable ? "text-success" : "text-danger"}>
                {status.ollama_reachable ? "reachable" : "not reachable"}
              </span>
              , model <span className="font-mono">{status.model}</span>{" "}
              <span className={status.model_available ? "text-success" : "text-warning"}>
                {status.model_available ? "ready" : "not pulled"}
              </span>
              {!status.model_available && status.ollama_reachable && (
                <span className="text-fg-muted"> (run: ollama pull {status.model})</span>
              )}
            </div>
            <div className="text-fg-muted">
              Last run:{" "}
              {lastRun
                ? `${formatTime(lastRun.finished_at)}, ${(lastRun.duration_ms / 1000).toFixed(1)}s, ${formatNumber(lastRun.files_indexed)} files indexed, ${formatNumber(lastRun.files_removed)} removed, ${formatNumber(lastRun.chunks_embedded)} chunks embedded`
                : "not yet"}
            </div>
            {(lastRun?.error || status.last_error) && (
              <div className="text-warning">{lastRun?.error || status.last_error}</div>
            )}
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={reindex} disabled={busy} className={secondaryBtn}>
          <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} aria-hidden />
          Reindex
        </button>
        {busy && (
          <span className="inline-flex items-center gap-1 text-caption text-fg-muted" role="status">
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> Indexing the vault…
          </span>
        )}
        <SaveHint mode="immediate" />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Embedding model (Ollama)" help="Changing the model re-embeds the whole vault.">
          <input
            value={form.vault_rag_model ?? "embeddinggemma"}
            onChange={(e) => setForm({ ...form, vault_rag_model: e.target.value })}
            placeholder="embeddinggemma"
            className={monoInputCls}
          />
        </Field>
        <Field label="Ollama URL">
          <input
            value={form.vault_rag_ollama_url ?? "http://127.0.0.1:11434"}
            onChange={(e) => setForm({ ...form, vault_rag_ollama_url: e.target.value })}
            placeholder="http://127.0.0.1:11434"
            className={monoInputCls}
          />
        </Field>
        <Field
          className="sm:col-span-2"
          label="Excluded vault folders"
          help="Comma separated, relative to the vault."
        >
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
            className={monoInputCls}
          />
        </Field>
        {(form.vault_rag_exclude ?? []).length > 0 && (
          <ul className="flex flex-wrap gap-1.5 sm:col-span-2" aria-label="Excluded folders">
            {(form.vault_rag_exclude ?? []).map((f) => (
              <li key={f} className="rounded-full border border-line bg-surface px-2 py-0.5 font-mono text-caption text-fg">
                {f}
              </li>
            ))}
          </ul>
        )}
      </div>
      <Switch
        label="Also let the Hermes front door search the vault"
        checked={form.vault_rag_hermes ?? false}
        onChange={(v) => setForm({ ...form, vault_rag_hermes: v })}
      />
      <Callout tone="warning">
        Hermes models run in the cloud, so note excerpts leave this machine when this is on.
      </Callout>
      <SaveHint mode="bar" />
    </SettingsCard>
  );
}
