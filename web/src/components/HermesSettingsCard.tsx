import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Brain,
  CheckCircle2,
  Key,
  Loader2,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
  XCircle,
} from "lucide-react";
import { api } from "../api";
import type { HermesMemory, HermesSkillEntry, HermesStatus } from "../types";

export function HermesSettingsCard() {
  const qc = useQueryClient();
  const [status, setStatus] = useState<HermesStatus | null>(null);
  const [memory, setMemory] = useState<HermesMemory | null>(null);
  const [soulDraft, setSoulDraft] = useState("");
  const [userDraft, setUserDraft] = useState("");
  const [memoryDraft, setMemoryDraft] = useState("");
  const [skills, setSkills] = useState<HermesSkillEntry[]>([]);
  const [showMemory, setShowMemory] = useState(false);
  const [savingMem, setSavingMem] = useState(false);
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [binOverride, setBinOverride] = useState("");
  const [busyProvider, setBusyProvider] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [clearingMem, setClearingMem] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = async () => {
    try {
      const s = await api.hermesStatus();
      setStatus(s);
      setBinOverride(s.configured_bin_override ?? "");
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Failed to load Hermes status" });
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const loadMemory = async () => {
    try {
      const [m, sk] = await Promise.all([api.hermesGetMemory(), api.hermesListSkills()]);
      setMemory(m);
      setSoulDraft(m.soul_md);
      setUserDraft(m.user_md);
      setMemoryDraft(m.memory_md);
      setSkills(sk);
    } catch {
      // ignore
    }
  };

  const handleSaveMemory = async () => {
    setSavingMem(true);
    setMsg(null);
    try {
      const m = await api.hermesUpdateMemory({
        soul_md: soulDraft,
        user_md: userDraft,
        memory_md: memoryDraft,
      });
      setMemory(m);
      setSoulDraft(m.soul_md);
      setUserDraft(m.user_md);
      setMemoryDraft(m.memory_md);
      setMsg({ ok: true, text: "Saved SOUL.md, USER.md & MEMORY.md (applies on next new chat)" });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Failed to save Hermes memory" });
    } finally {
      setSavingMem(false);
    }
  };

  const handleSaveKey = async (provider: string, apiKey: string | null) => {
    setBusyProvider(provider);
    setMsg(null);
    try {
      const next = await api.hermesUpdateKeys({ provider, api_key: apiKey });
      setStatus(next);
      setKeyDrafts((d) => ({ ...d, [provider]: "" }));
      qc.invalidateQueries({ queryKey: ["hermes-status"] });
      setMsg({
        ok: true,
        text: apiKey
          ? `Saved ${provider} key to ~/.workbench/config.toml (0600) and synced free models`
          : `Cleared stored ${provider} key and refreshed chain`,
      });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Failed to update key" });
    } finally {
      setBusyProvider(null);
    }
  };

  const handleSaveBin = async () => {
    setBusyProvider("__bin");
    setMsg(null);
    try {
      const next = await api.hermesUpdateKeys({ hermes_bin: binOverride.trim() });
      setStatus(next);
      qc.invalidateQueries({ queryKey: ["hermes-status"] });
      setMsg({ ok: true, text: "Updated Hermes binary path" });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Failed to update binary path" });
    } finally {
      setBusyProvider(null);
    }
  };

  const handleSync = async () => {
    setSyncing(true);
    setMsg(null);
    try {
      const next = await api.hermesSync();
      setStatus(next);
      qc.invalidateQueries({ queryKey: ["hermes-status"] });
      setMsg({ ok: true, text: "Synced free-model fallback chain" });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Sync failed" });
    } finally {
      setSyncing(false);
    }
  };

  const handleClearMemory = async () => {
    if (!window.confirm("Clear Hermes persistent memory (MEMORY.md & USER.md) for Workbench front-door?")) return;
    setClearingMem(true);
    setMsg(null);
    try {
      const m = await api.hermesClearMemory();
      setMemory(m);
      setUserDraft(m.user_md);
      setMemoryDraft(m.memory_md);
      setMsg({ ok: true, text: "Cleared Hermes persistent memory" });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Failed to clear memory" });
    } finally {
      setClearingMem(false);
    }
  };

  const chain = status ? [...(status.primary ? [status.primary] : []), ...status.fallbacks] : [];

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            Front-door (Hermes Free Models)
          </h2>
          <p className="mt-0.5 text-[11px] text-zinc-500">
            Zero-thought free-model router across OpenRouter &amp; other providers with automatic rate-limit failover.
          </p>
        </div>
        <button
          onClick={handleSync}
          disabled={syncing}
          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
        >
          {syncing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          Sync free models now
        </button>
      </div>

      {msg && (
        <div
          className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
            msg.ok
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
              : "border-rose-500/30 bg-rose-500/10 text-rose-300"
          }`}
        >
          {msg.ok ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> : <AlertCircle className="h-3.5 w-3.5 shrink-0" />}
          <span className="min-w-0 break-words">{msg.text}</span>
        </div>
      )}

      {/* Runtime & Binary status */}
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span
          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] ${
            status?.installed
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
              : "border-rose-500/30 bg-rose-500/10 text-rose-300"
          }`}
        >
          {status?.installed ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
          {status?.installed ? "Hermes installed" : "Hermes not found"}
        </span>
        <span
          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] ${
            status?.running
              ? "border-sky-500/30 bg-sky-500/10 text-sky-300"
              : "border-zinc-700 bg-zinc-800/70 text-zinc-400"
          }`}
        >
          {status?.running ? `api_server running (:${status.port})` : "api_server idle (starts on demand)"}
        </span>
        {status?.version && <span className="font-mono text-[11px] text-zinc-500">{status.version}</span>}
      </div>

      {/* Optional binary override */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <div className="min-w-0 flex-1">
          <label className="block text-[11px] text-zinc-400">
            Hermes binary path override (optional — auto-detected: <span className="font-mono text-zinc-300">{status?.bin_path || "none"}</span>)
          </label>
          <input
            value={binOverride}
            onChange={(e) => setBinOverride(e.target.value)}
            placeholder="/Users/you/.local/bin/hermes"
            className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder-zinc-600"
          />
        </div>
        <button
          onClick={handleSaveBin}
          disabled={busyProvider === "__bin"}
          className="inline-flex shrink-0 items-center justify-center rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
        >
          Save Path
        </button>
      </div>

      {/* Provider API Keys */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-300">
            <Key className="h-3.5 w-3.5 text-zinc-400" /> Free-Tier Provider API Keys
          </span>
          <span className="text-[10px] text-zinc-500">Stored in ~/.workbench/config.toml (0600) or env vars</span>
        </div>
        <div className="divide-y divide-zinc-800/70 rounded-lg border border-zinc-800 bg-zinc-950/60">
          {(status?.providers ?? []).map((p) => (
            <div key={p.provider} className="flex flex-col gap-2 p-2.5 sm:flex-row sm:items-center">
              <div className="min-w-[11rem]">
                <div className="text-xs font-medium text-zinc-200">{p.label}</div>
                <div className="text-[10px] text-zinc-500">
                  {p.configured ? (
                    <span className="text-emerald-400">
                      configured ({p.source}) {p.masked}
                    </span>
                  ) : (
                    "not configured"
                  )}
                </div>
              </div>
              <input
                type="password"
                value={keyDrafts[p.provider] ?? ""}
                onChange={(e) => setKeyDrafts((d) => ({ ...d, [p.provider]: e.target.value }))}
                placeholder={`Paste ${p.label} API key…`}
                className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-100 placeholder-zinc-600"
              />
              <div className="flex shrink-0 gap-1.5">
                <button
                  onClick={() => void handleSaveKey(p.provider, (keyDrafts[p.provider] ?? "").trim())}
                  disabled={busyProvider === p.provider || !(keyDrafts[p.provider] ?? "").trim()}
                  className="rounded-lg bg-indigo-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
                >
                  Save
                </button>
                {p.source === "config" && (
                  <button
                    onClick={() => void handleSaveKey(p.provider, null)}
                    disabled={busyProvider === p.provider}
                    className="rounded-lg border border-zinc-700 bg-zinc-800 px-2 py-1.5 text-[11px] text-zinc-300 hover:bg-zinc-700 disabled:opacity-40"
                    title="Clear stored key"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
        <p className="text-[11px] text-zinc-500">
          Tip: Workbench only emits <code className="text-zinc-400">:free</code> OpenRouter routes and <code className="text-zinc-400">openrouter/free</code>; setting a $0 credit limit on your OpenRouter key adds an extra safety net.
        </p>
      </div>

      {/* Live Fallback Chain */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-medium text-zinc-300">Active Free-Model Fallback Chain ({chain.length})</span>
          {status?.last_sync_at && (
            <span className="text-[10px] text-zinc-500">
              Last synced: {new Date(status.last_sync_at).toLocaleString()}
            </span>
          )}
        </div>
        {status?.last_sync_error && (
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
            {status.last_sync_error}
          </div>
        )}
        {chain.length === 0 ? (
          <p className="text-[11px] text-zinc-500">
            Add at least one provider API key above and click <strong>Sync free models now</strong>.
          </p>
        ) : (
          <div className="max-h-48 overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-950/60 divide-y divide-zinc-800/60">
            {chain.map((entry, idx) => (
              <div key={`${entry.provider}:${entry.model}`} className="flex items-center gap-2 px-2.5 py-1.5 text-[11px]">
                <span className="w-5 shrink-0 font-mono text-[10px] text-zinc-500">
                  {idx === 0 ? "1°" : `#${idx + 1}`}
                </span>
                <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
                  {entry.provider}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-zinc-200" title={entry.model}>
                  {entry.model}
                </span>
                {entry.context_length && (
                  <span className="shrink-0 font-mono text-[10px] text-zinc-500">
                    {Math.round(entry.context_length / 1000)}k
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Persistent Memory, SOUL & Skills */}
      <div className="border-t border-zinc-800 pt-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            onClick={() => {
              const next = !showMemory;
              setShowMemory(next);
              if (next) void loadMemory();
            }}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-300 hover:text-zinc-100"
          >
            <Brain className="h-3.5 w-3.5 text-indigo-400" />
            {showMemory ? "Hide Identity, Memory & Skills" : "Edit Identity (SOUL.md), Memory & Skills"}
          </button>
          <div className="flex items-center gap-1.5">
            {showMemory && memory && (
              <button
                onClick={handleSaveMemory}
                disabled={savingMem}
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                {savingMem ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
                Save files
              </button>
            )}
            <button
              onClick={handleClearMemory}
              disabled={clearingMem}
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-[11px] text-zinc-300 hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-50"
            >
              <Trash2 className="h-3 w-3" /> Clear memory
            </button>
          </div>
        </div>
        {showMemory && memory && (
          <div className="space-y-3">
            <div>
              <div className="mb-1 flex items-center justify-between font-mono text-[10px] text-zinc-500">
                <span>SOUL.md (injected every turn — keep lean)</span>
                <span>{soulDraft.length} chars</span>
              </div>
              <textarea
                value={soulDraft}
                onChange={(e) => setSoulDraft(e.target.value)}
                rows={5}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 p-2 font-mono text-[11px] text-zinc-200 outline-none focus:border-indigo-500"
              />
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div>
                <div className="mb-1 flex items-center justify-between font-mono text-[10px] text-zinc-500">
                  <span>USER.md</span>
                  <span>{userDraft.length} chars</span>
                </div>
                <textarea
                  value={userDraft}
                  onChange={(e) => setUserDraft(e.target.value)}
                  rows={6}
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 p-2 font-mono text-[11px] text-zinc-200 outline-none focus:border-indigo-500"
                />
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between font-mono text-[10px] text-zinc-500">
                  <span>MEMORY.md (durable facts only)</span>
                  <span>{memoryDraft.length} chars</span>
                </div>
                <textarea
                  value={memoryDraft}
                  onChange={(e) => setMemoryDraft(e.target.value)}
                  rows={6}
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 p-2 font-mono text-[11px] text-zinc-200 outline-none focus:border-indigo-500"
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                <Sparkles className="h-3 w-3 text-emerald-400" />
                Loaded Hermes Skills ({skills.length})
              </div>
              {skills.length === 0 ? (
                <p className="text-[11px] text-zinc-500">No skills found in ~/.workbench/hermes/skills/</p>
              ) : (
                <div className="divide-y divide-zinc-800/60 rounded-lg border border-zinc-800 bg-zinc-950/60">
                  {skills.map((sk) => (
                    <div key={sk.path} className="flex items-start gap-2 px-2.5 py-1.5 text-[11px]">
                      <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                        {sk.name}
                      </span>
                      <span className="min-w-0 flex-1 text-zinc-400">{sk.description || sk.category}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
