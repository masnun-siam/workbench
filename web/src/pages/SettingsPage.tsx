import { useEffect, useState } from "react";
import Select from "../components/Select";
import { AlertCircle, CheckCircle2, Key, Plus, Save, Trash2, XCircle } from "lucide-react";
import { api, getStoredToken, setStoredToken } from "../api";
import type {
  Engine,
  HealthResponse,
  JevUsage,
  PermissionMode,
  WorkbenchSettings,
} from "../types";

interface SettingsPageProps {
  settings: WorkbenchSettings;
  health?: HealthResponse;
  onSaved: () => void;
}

export function SettingsPage({ settings, health, onSaved }: SettingsPageProps) {
  const [form, setForm] = useState<WorkbenchSettings>(settings);
  const [newRoot, setNewRoot] = useState("");
  const [token, setToken] = useState(getStoredToken());
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  const [makeAllowlistText, setMakeAllowlistText] = useState(
    (settings.mcp_make_allowlist ?? []).join(", ")
  );

  const [jevUsage, setJevUsage] = useState<JevUsage | null>(null);
  useEffect(() => {
    api.jevUsage().then(setJevUsage).catch(() => setJevUsage(null));
  }, []);

  useEffect(() => {
    setForm(settings);
    setMakeAllowlistText((settings.mcp_make_allowlist ?? []).join(", "));
  }, [settings]);

  const handleSave = async () => {
    setSaving(true);
    setSavedMsg("");
    setErrorMsg("");
    try {
      setStoredToken(token);
      await api.updateSettings(form);
      onSaved();
      setSavedMsg("Settings saved");
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "Failed to save settings");
    } finally {
      setSaving(false);
    }
  };

  const addRoot = () => {
    const trimmed = newRoot.trim();
    if (!trimmed || form.workspace_roots.includes(trimmed)) return;
    setForm((f) => ({ ...f, workspace_roots: [...f.workspace_roots, trimmed] }));
    setNewRoot("");
  };

  return (
    <div className="mx-auto max-w-4xl space-y-4 p-3 sm:space-y-6 sm:p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-zinc-100">Settings</h1>
          <p className="text-xs text-zinc-400">
            Configure workspace scan roots, agent defaults, Obsidian/Meeting paths, and inspect local CLIs.
          </p>
        </div>
        <button
          onClick={handleSave}
          disabled={saving}
          className="hidden shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50 md:inline-flex"
        >
          <Save className="h-3.5 w-3.5" />
          {saving ? "Saving..." : "Save Settings"}
        </button>
      </div>

      {savedMsg && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
          {savedMsg}
        </div>
      )}

      {errorMsg && (
        <div className="flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span className="min-w-0 break-words">{errorMsg}</span>
        </div>
      )}

      {/* Agent Defaults */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 sm:p-5 space-y-4">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
          Agent Execution Defaults
        </h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <label className="block text-xs text-zinc-400">Default Engine</label>
            <Select
              value={form.default_engine}
              onChange={(e) =>
                setForm({ ...form, default_engine: e.target.value as Engine })
              }
              className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2.5 text-xs text-zinc-100 sm:py-2"
            >
              <option value="claude">Claude Code</option>
              <option value="agy">Antigravity (agy)</option>
            </Select>
          </div>
          <div>
            <label className="block text-xs text-zinc-400">
              Default Permission Mode
            </label>
            <Select
              value={form.default_permission_mode}
              onChange={(e) =>
                setForm({
                  ...form,
                  default_permission_mode: e.target.value as PermissionMode,
                })
              }
              className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2.5 text-xs text-zinc-100 sm:py-2"
            >
              <option value="accept-edits">Accept Edits</option>
              <option value="auto">Auto</option>
              <option value="plan">Plan (Read-only)</option>
            </Select>
          </div>
          <div>
            <label className="block text-xs text-zinc-400">
              Max Parallel Runs
            </label>
            <input
              type="number"
              min={1}
              max={8}
              value={form.max_parallel}
              onChange={(e) =>
                setForm({
                  ...form,
                  max_parallel: Math.max(1, Number(e.target.value) || 1),
                })
              }
              className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2.5 text-xs text-zinc-100 sm:py-2"
            />
          </div>
        </div>
      </div>

      {/* Workspace Scan Roots */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 sm:p-5 space-y-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
          Workspace Scan Roots
        </h2>
        <div className="space-y-2">
          {form.workspace_roots.map((r) => (
            <div
              key={r}
              className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-200"
            >
              <span className="min-w-0 flex-1 truncate" title={r}>
                {r}
              </span>
              <button
                onClick={() =>
                  setForm({
                    ...form,
                    workspace_roots: form.workspace_roots.filter((x) => x !== r),
                  })
                }
                className="shrink-0 p-2.5 text-zinc-500 hover:text-rose-400 md:p-0" aria-label="Remove root"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            value={newRoot}
            onChange={(e) => setNewRoot(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && addRoot()}
            placeholder="/Users/siam/Documents/Projects/..."
            className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder-zinc-600"
          />
          <button
            onClick={addRoot}
            className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs sm:min-h-0 text-zinc-200 hover:bg-zinc-700"
          >
            <Plus className="h-3.5 w-3.5" /> Add Root
          </button>
        </div>
      </div>

      {/* Obsidian & Meeting Manager (Slice 2 Ready) */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 sm:p-5 space-y-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
          Obsidian & Meeting Manager Paths
        </h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="block text-xs text-zinc-400">
              Obsidian Vault Path
            </label>
            <input
              value={form.obsidian_vault_path}
              onChange={(e) =>
                setForm({ ...form, obsidian_vault_path: e.target.value })
              }
              placeholder="/Users/siam/Documents/ObsidianVault"
              className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2.5 font-mono text-xs text-zinc-100 sm:py-2"
            />
          </div>
          <div>
            <label className="block text-xs text-zinc-400">
              Meeting Manager Export Folder
            </label>
            <input
              value={form.meeting_manager_folder}
              onChange={(e) =>
                setForm({ ...form, meeting_manager_folder: e.target.value })
              }
              placeholder="/Users/siam/Documents/ObsidianVault/Meetings"
              className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2.5 font-mono text-xs text-zinc-100 sm:py-2"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs text-zinc-400">
              Quick Notes Obsidian Export Folder (relative to vault)
            </label>
            <input
              value={form.quick_notes_obsidian_inbox ?? "Inbox"}
              onChange={(e) =>
                setForm({ ...form, quick_notes_obsidian_inbox: e.target.value })
              }
              placeholder="Inbox"
              className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2.5 font-mono text-xs text-zinc-100 sm:py-2"
            />
          </div>
        </div>
      </div>

      {/* MCP front door */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 sm:p-5 space-y-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
          MCP Front Door
        </h2>
        <label className="block text-xs text-zinc-400" htmlFor="mcp-allow">
          Make targets that run without confirmation (comma separated)
        </label>
        <input
          id="mcp-allow"
          value={makeAllowlistText}
          onChange={(e) => {
            const text = e.target.value;
            setMakeAllowlistText(text);
            setForm({
              ...form,
              mcp_make_allowlist: text.split(",").map((t) => t.trim()).filter(Boolean),
            });
          }}
          placeholder="build, test, status"
          className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2.5 font-mono text-xs text-zinc-100 placeholder-zinc-600 sm:py-2"
        />
        <p className="text-[11px] text-zinc-500">
          Other make targets require Approve in the Ask chat before they run.
        </p>
      </div>

      {/* jev decisions */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 sm:p-5 space-y-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
          jev decisions
        </h2>
        <label className="flex items-center gap-2 text-xs text-zinc-300">
          <input
            type="checkbox"
            checked={form.jev_enabled ?? true}
            onChange={(e) => setForm({ ...form, jev_enabled: e.target.checked })}
          />
          Use jev for needs-you detection, stuck runs, risk scores and triage hints
        </label>
        <label className="flex items-center gap-2 text-xs text-zinc-300">
          <input
            type="checkbox"
            checked={form.auto_end_idle_sessions ?? true}
            onChange={(e) => setForm({ ...form, auto_end_idle_sessions: e.target.checked })}
          />
          Auto-end idle sessions when jev judges their work finished
        </label>
        <label className="flex items-center gap-2 text-xs text-zinc-300">
          Idle for
          <input
            type="number"
            min={5}
            max={10080}
            value={form.auto_end_idle_minutes ?? 120}
            onChange={(e) => setForm({ ...form, auto_end_idle_minutes: Number(e.target.value) })}
            className="w-24 rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-100"
          />
          minutes before checking (5 to 10080)
        </label>
        <label className="flex items-center gap-2 text-xs text-zinc-300">
          <input
            type="checkbox"
            checked={form.idle_nudge_enabled ?? true}
            onChange={(e) => setForm({ ...form, idle_nudge_enabled: e.target.checked })}
          />
          Nudge idle Claude sessions that are not finished or waiting on you (at most 3 in a row until you write to it)
        </label>
        <label className="flex items-center gap-2 text-xs text-zinc-300">
          Idle for
          <input
            type="number"
            min={1}
            max={1440}
            value={form.idle_nudge_minutes ?? 5}
            onChange={(e) => setForm({ ...form, idle_nudge_minutes: Number(e.target.value) })}
            className="w-24 rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-100"
          />
          minutes before nudging (1 to 1440)
        </label>
        {form.idle_nudge_prompt !== undefined && (
          <textarea
            rows={3}
            value={form.idle_nudge_prompt}
            onChange={(e) => setForm({ ...form, idle_nudge_prompt: e.target.value })}
            className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-100"
          />
        )}
        {jevUsage && (
          <div className="space-y-2 text-xs">
            {!jevUsage.available && (
              <p className="text-amber-400">jev is not on PATH: every feature falls back to its plain heuristic.</p>
            )}
            <p className="text-zinc-400">
              Last 24h: <span className="text-zinc-100">{jevUsage.calls_24h}</span> calls,{" "}
              <span className="text-zinc-100">{jevUsage.cached_24h}</span> from cache,{" "}
              <span className={jevUsage.errors_24h ? "text-rose-400" : "text-zinc-100"}>{jevUsage.errors_24h}</span> errors,{" "}
              <span className="text-zinc-100">{jevUsage.tokens_24h.toLocaleString()}</span> tokens
              {jevUsage.cost_usd_24h > 0 && <>, ~${jevUsage.cost_usd_24h.toFixed(3)}</>}
            </p>
            {jevUsage.last_error && (
              <p className="break-all font-mono text-[11px] text-rose-400/80">Last error: {jevUsage.last_error.error}</p>
            )}
            {jevUsage.by_purpose.length > 0 && (
              <div className="divide-y divide-zinc-800/80 rounded-lg border border-zinc-800 bg-zinc-950">
                {jevUsage.by_purpose.map((p) => (
                  <div key={p.purpose} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 font-mono text-[11px]">
                    <span className="text-zinc-200">{p.purpose}</span>
                    <span className="text-zinc-500">
                      {p.calls} calls · {p.cached} cached{p.errors ? ` · ${p.errors} err` : ""}
                      {p.avg_latency_ms != null ? ` · ${p.avg_latency_ms}ms` : ""}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Tailscale / Remote Auth */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 sm:p-5 space-y-2">
        <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
          <Key className="h-3.5 w-3.5" /> Remote / Tailscale Bearer Token (Optional)
        </h2>
        <p className="text-xs text-zinc-400">
          Only needed when starting the daemon with <code className="text-zinc-300">--host 0.0.0.0</code>. Paste the token from <code className="text-zinc-300">~/.workbench/config.toml</code>.
        </p>
        <input
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="wb_..."
          className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2.5 font-mono text-xs text-zinc-100 sm:py-2"
        />
      </div>

      {/* CLI Health */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 sm:p-5 space-y-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
          Local CLI Tool Diagnostics
        </h2>
        <div className="divide-y divide-zinc-800/80 rounded-lg border border-zinc-800 bg-zinc-950">
          {health?.tools.map((t) => (
            <div
              key={t.name}
              className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                {t.available ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                ) : (
                  <XCircle className="h-4 w-4 shrink-0 text-rose-400" />
                )}
                <span className="shrink-0 font-mono font-semibold text-zinc-100">
                  {t.name}
                </span>
                {t.version && (
                  <span className="truncate font-mono text-[11px] text-zinc-400">
                    {t.version}
                  </span>
                )}
              </div>
              <span
                className="min-w-0 max-w-full break-all font-mono text-[11px] text-zinc-500 md:truncate"
                title={t.path || "not found"}
              >
                {t.path || "not found"}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* Mobile sticky save bar */}
      <div className="sticky bottom-0 -mx-3 border-t border-zinc-800 bg-zinc-950/95 px-3 py-2 backdrop-blur sm:-mx-4 sm:px-4 md:hidden">
        <button
          onClick={handleSave}
          disabled={saving}
          className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
        >
          <Save className="h-4 w-4" />
          {saving ? "Saving..." : "Save Settings"}
        </button>
      </div>
    </div>
  );
}
