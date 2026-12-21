// @ui-tokens
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { KeyRound, Pencil, Plus, Trash2 } from "lucide-react";
import { api } from "../api";
import { useAgentEndpoints } from "../lib/agents";
import { useConfirm } from "../lib/confirm";
import type { AgentEndpoint } from "../types";
import { Field } from "./ui/Field";
import { TagInput } from "./ui/TagInput";
import { Callout, SettingsCard, dangerBtn, inputCls, monoInputCls, primaryBtn, secondaryBtn } from "./settings/SettingsParts";

interface Draft {
  /** Set while editing an existing endpoint; the id is fixed once created. */
  id: string | null;
  name: string;
  base_url: string;
  models: string[];
  /** Empty while editing keeps the stored key. */
  api_key: string;
  api_key_set: boolean;
  clear_key: boolean;
}

const EMPTY: Draft = { id: null, name: "", base_url: "", models: [], api_key: "", api_key_set: false, clear_key: false };

/**
 * OpenAI-compatible endpoints opencode runs against (an Ollama, a gateway, any /v1 server).
 * Each endpoint's models become run choices ("opencode · <endpoint>/<model>"). API keys are
 * write-only: the daemon keeps them in config.toml and only says whether one is set.
 */
export function AgentEndpointsCard() {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { data: endpoints = [], isLoading, error: loadErr } = useAgentEndpoints();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["agent-endpoints"] }),
      qc.invalidateQueries({ queryKey: ["engine-models", "opencode"] }),
    ]);

  const edit = (e: AgentEndpoint) =>
    setDraft({ id: e.id, name: e.name, base_url: e.base_url, models: e.models, api_key: "", api_key_set: e.api_key_set, clear_key: false });

  const save = async () => {
    if (!draft) return;
    if (!draft.name.trim()) return setErr("Name is required");
    if (!/^https?:\/\//.test(draft.base_url.trim())) return setErr("Base URL must start with http:// or https://");
    setSaving(true);
    setErr("");
    try {
      if (draft.id) {
        await api.updateAgentEndpoint(draft.id, {
          name: draft.name.trim(),
          base_url: draft.base_url.trim(),
          models: draft.models,
          ...(draft.api_key.trim() ? { api_key: draft.api_key.trim() } : draft.clear_key ? { api_key: "" } : {}),
        });
      } else {
        await api.createAgentEndpoint({
          name: draft.name.trim(),
          base_url: draft.base_url.trim(),
          models: draft.models,
          ...(draft.api_key.trim() ? { api_key: draft.api_key.trim() } : {}),
        });
      }
      await refresh();
      setDraft(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save the endpoint");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (e: AgentEndpoint) => {
    const ok = await confirm({
      title: "Delete endpoint",
      target: e.name,
      body: "Its models disappear from the run pickers. Runs and schedules that use them will fail to start.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteAgentEndpoint(e.id);
      await refresh();
    } catch (er) {
      setErr(er instanceof Error ? er.message : "Could not delete the endpoint");
    }
  };

  return (
    <SettingsCard
      title="Agent endpoints"
      description="OpenAI-compatible endpoints for the opencode agent. Each model becomes a choice when you start a run."
      actions={
        !draft && (
          <button type="button" className={secondaryBtn} onClick={() => setDraft({ ...EMPTY })}>
            <Plus className="h-3.5 w-3.5" aria-hidden /> Add endpoint
          </button>
        )
      }
    >
      {loadErr && <Callout tone="danger">{loadErr instanceof Error ? loadErr.message : "Could not load endpoints"}</Callout>}
      {err && <Callout tone="danger">{err}</Callout>}

      {!isLoading && endpoints.length === 0 && !draft && (
        <p className="text-caption text-fg-muted">No endpoints yet. Add one to run opencode against your own models.</p>
      )}

      <ul className="space-y-2">
        {endpoints.map((e) => (
          <li key={e.id} className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-line bg-surface p-3">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-body font-medium text-fg">{e.name}</span>
                <span className="font-mono text-caption text-fg-muted">{e.id}</span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-caption ${
                    e.api_key_set ? "bg-success/15 text-success" : "bg-raised text-fg-muted"
                  }`}
                >
                  <KeyRound className="h-3 w-3" aria-hidden /> {e.api_key_set ? "Key set" : "No key"}
                </span>
              </div>
              <div className="break-all font-mono text-caption text-fg-muted">{e.base_url}</div>
              <div className="text-caption text-fg-muted">
                {e.models.length > 0 ? e.models.join(", ") : "No models"}
              </div>
            </div>
            <div className="flex gap-2">
              <button type="button" className={secondaryBtn} onClick={() => edit(e)} aria-label={`Edit ${e.name}`}>
                <Pencil className="h-3.5 w-3.5" aria-hidden /> Edit
              </button>
              <button type="button" className={dangerBtn} onClick={() => remove(e)} aria-label={`Delete ${e.name}`}>
                <Trash2 className="h-3.5 w-3.5" aria-hidden /> Delete
              </button>
            </div>
          </li>
        ))}
      </ul>

      {draft && (
        <div className="space-y-3 rounded-lg border border-line bg-surface p-3">
          <h4 className="text-body font-semibold text-fg">{draft.id ? `Edit ${draft.id}` : "New endpoint"}</h4>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Name" help={draft.id ? undefined : "Its id (the part before the slash in a model) comes from the name."}>
              <input
                className={inputCls}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="Local Ollama"
              />
            </Field>
            <Field label="Base URL" help="The server's /v1 root.">
              <input
                className={monoInputCls}
                value={draft.base_url}
                onChange={(e) => setDraft({ ...draft, base_url: e.target.value })}
                placeholder="http://127.0.0.1:11434/v1"
              />
            </Field>
          </div>
          <Field label="Models" help="Press Enter or comma after each model id.">
            <TagInput value={draft.models} onChange={(models) => setDraft({ ...draft, models })} placeholder="gemma4:31b" mono />
          </Field>
          <Field
            label="API key"
            help={
              draft.id && draft.api_key_set
                ? "A key is stored. Type a new one to replace it, or leave empty to keep it."
                : "Stored in config.toml on this machine and never shown again."
            }
          >
            <input
              type="password"
              autoComplete="off"
              className={monoInputCls}
              value={draft.api_key}
              onChange={(e) => setDraft({ ...draft, api_key: e.target.value, clear_key: false })}
              placeholder={draft.api_key_set ? "••••••••" : "sk-…"}
            />
          </Field>
          {draft.id && draft.api_key_set && (
            <label className="inline-flex items-center gap-2 text-caption text-fg-muted">
              <input
                type="checkbox"
                checked={draft.clear_key}
                disabled={draft.api_key.trim() !== ""}
                onChange={(e) => setDraft({ ...draft, clear_key: e.target.checked })}
              />
              Remove the stored key
            </label>
          )}
          <div className="flex gap-2">
            <button type="button" className={primaryBtn} disabled={saving} onClick={save}>
              {draft.id ? "Save endpoint" : "Add endpoint"}
            </button>
            <button
              type="button"
              className={secondaryBtn}
              disabled={saving}
              onClick={() => {
                setDraft(null);
                setErr("");
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </SettingsCard>
  );
}
