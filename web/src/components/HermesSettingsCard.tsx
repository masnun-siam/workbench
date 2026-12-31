// @ui-tokens
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Brain,
  CheckCircle2,
  Gauge,
  Key,
  Loader2,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  XCircle,
} from "lucide-react";
import { api } from "../api";
import { useConfirm } from "../lib/confirm";
import { Time } from "./ui/Time";
import { IconButton } from "./ui/IconButton";
import { formatNumber } from "../lib/format";
import { SaveHint, SettingsCard, dangerBtn, monoInputCls, primaryBtn, secondaryBtn } from "./settings/SettingsParts";
import type { HermesConfigUpdate, HermesMemory, HermesSkillEntry, HermesStatus } from "../types";

export function HermesSettingsCard() {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [showAllChain, setShowAllChain] = useState(false);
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
  const [monthlyDraft, setMonthlyDraft] = useState("");
  const [dailyDraft, setDailyDraft] = useState("");
  const [savingCaps, setSavingCaps] = useState(false);
  const [customEnabled, setCustomEnabled] = useState(false);
  const [customBaseUrl, setCustomBaseUrl] = useState("");
  const [customModel, setCustomModel] = useState("");
  const [customKey, setCustomKey] = useState("");
  const [customModels, setCustomModels] = useState<string[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [savingCustom, setSavingCustom] = useState(false);
  const [busyProvider, setBusyProvider] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [benchmarking, setBenchmarking] = useState(false);
  const [resettingStats, setResettingStats] = useState(false);
  const [clearingMem, setClearingMem] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = async () => {
    try {
      const s = await api.hermesStatus();
      setStatus(s);
      setBinOverride(s.configured_bin_override ?? "");
      setCustomEnabled(s.custom?.enabled ?? false);
      setCustomBaseUrl(s.custom?.base_url ?? "");
      setCustomModel(s.custom?.model ?? "");
      setMonthlyDraft(String(s.monthly_budget_usd));
      setDailyDraft(String(s.daily_budget_usd));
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
    if (apiKey === null) {
      const ok = await confirm({
        title: "Remove stored key",
        target: provider,
        body: "The key is deleted from ~/.workbench/config.toml. An environment variable, if set, keeps working.",
        confirmLabel: "Remove stored key",
        danger: true,
      });
      if (!ok) return;
    }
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

  const handleUpdateConfig = async (body: HermesConfigUpdate, okText: string) => {
    setSavingCaps(true);
    setMsg(null);
    try {
      const next = await api.hermesUpdateConfig(body);
      setStatus(next);
      setMonthlyDraft(String(next.monthly_budget_usd));
      setDailyDraft(String(next.daily_budget_usd));
      qc.invalidateQueries({ queryKey: ["hermes-status"] });
      setMsg({ ok: true, text: okText });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Failed to update settings" });
    } finally {
      setSavingCaps(false);
    }
  };

  const handleSaveCaps = () => {
    const monthly = Number(monthlyDraft);
    const daily = Number(dailyDraft);
    if (!Number.isFinite(monthly) || monthly < 0 || !Number.isFinite(daily) || daily < 0) {
      setMsg({ ok: false, text: "Spend caps must be non-negative numbers" });
      return;
    }
    void handleUpdateConfig({ monthly_budget_usd: monthly, daily_budget_usd: daily }, "Saved OpenRouter spend caps");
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

  const handleFetchModels = async () => {
    setFetchingModels(true);
    setMsg(null);
    try {
      const ids = await api.hermesCustomModels(customBaseUrl.trim() || undefined);
      setCustomModels(ids);
      setMsg({ ok: true, text: ids.length ? `Fetched ${ids.length} models from the endpoint` : "Endpoint returned no models" });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Failed to fetch models" });
    } finally {
      setFetchingModels(false);
    }
  };

  const handleSaveCustom = async () => {
    setSavingCustom(true);
    setMsg(null);
    try {
      const next = await api.hermesUpdateCustom({
        enabled: customEnabled,
        base_url: customBaseUrl.trim(),
        model: customModel.trim(),
        ...(customKey.trim() ? { api_key: customKey.trim() } : {}),
      });
      setStatus(next);
      setCustomKey("");
      setCustomEnabled(next.custom?.enabled ?? customEnabled);
      setCustomBaseUrl(next.custom?.base_url ?? customBaseUrl);
      setCustomModel(next.custom?.model ?? customModel);
      qc.invalidateQueries({ queryKey: ["hermes-status"] });
      setMsg({ ok: true, text: next.custom?.active ? "Custom endpoint is now the only front-door model" : "Saved custom endpoint settings" });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Failed to save custom endpoint" });
    } finally {
      setSavingCustom(false);
    }
  };

  const handleBenchmark = async () => {
    setBenchmarking(true);
    setMsg(null);
    try {
      const next = await api.hermesBenchmark();
      setStatus(next);
      qc.invalidateQueries({ queryKey: ["hermes-status"] });
      setMsg({ ok: true, text: "Benchmarked synced models and updated speed rankings" });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Benchmark failed" });
    } finally {
      setBenchmarking(false);
    }
  };

  const handleResetStats = async () => {
    setResettingStats(true);
    setMsg(null);
    try {
      const next = await api.hermesResetStats();
      setStatus(next);
      qc.invalidateQueries({ queryKey: ["hermes-status"] });
      setMsg({ ok: true, text: "Reset model telemetry and cooldowns" });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Failed to reset stats" });
    } finally {
      setResettingStats(false);
    }
  };

  const handleClearMemory = async () => {
    const ok = await confirm({
      title: "Clear Hermes memory",
      target: "MEMORY.md and USER.md",
      body: "Everything Hermes remembered about you and your work is deleted. SOUL.md is kept. This cannot be undone.",
      confirmLabel: "Clear memory",
      danger: true,
    });
    if (!ok) return;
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
  const CHAIN_LIMIT = 6;
  const visibleChain = showAllChain ? chain : chain.slice(0, CHAIN_LIMIT);
  const textareaCls =
    "w-full rounded-lg border border-line bg-surface p-2 font-mono text-caption text-fg outline-none focus:border-accent";
  const pill = (ok: boolean) =>
    `inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-caption ${
      ok ? "border-success/30 bg-success/10 text-success" : "border-danger/30 bg-danger/10 text-danger"
    }`;

  return (
    <SettingsCard
      title="Front door (Hermes free models)"
      description="Routes chat across free models from OpenRouter and other providers, failing over when one is rate-limited."
      actions={
        <button onClick={handleSync} disabled={syncing} className={secondaryBtn}>
          {syncing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          Sync free models now
        </button>
      }
    >
      <SaveHint mode="immediate" saved={msg?.ok} />

      {msg && (
        <div
          role={msg.ok ? "status" : "alert"}
          className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-caption ${
            msg.ok ? "border-success/30 bg-success/10 text-success" : "border-danger/30 bg-danger/10 text-danger"
          }`}
        >
          {msg.ok ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> : <AlertCircle className="h-3.5 w-3.5 shrink-0" />}
          <span className="min-w-0 break-words">{msg.text}</span>
        </div>
      )}

      {/* Runtime & binary status */}
      <div className="flex flex-wrap items-center gap-2 text-caption">
        <span className={pill(!!status?.installed)}>
          {status?.installed ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
          {status?.installed ? "Hermes installed" : "Hermes not found"}
        </span>
        <span className="inline-flex items-center gap-1 rounded-full border border-line bg-surface px-2.5 py-0.5 text-caption text-fg-muted">
          {status?.running
            ? `Hermes API server running on port ${status.port}`
            : "Hermes API server idle (starts when you chat)"}
        </span>
        {status?.mcp_tools != null && <span className={pill(true)}>{status.mcp_tools} Workbench tools connected</span>}
        {status?.version && <span className="font-mono text-caption text-fg-muted">{status.version}</span>}
      </div>
      {status?.mcp_error && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-caption text-danger">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 break-words">{status.mcp_error}</span>
        </div>
      )}

      {/* Optional binary override */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <div className="min-w-0 flex-1">
          <label htmlFor="hermes-bin" className="block text-caption font-medium text-fg">
            Hermes binary path (optional)
          </label>
          <input
            id="hermes-bin"
            value={binOverride}
            onChange={(e) => setBinOverride(e.target.value)}
            placeholder={status?.bin_path || "Auto-detected"}
            className={`mt-1 ${monoInputCls}`}
          />
          <p className="mt-1 text-caption text-fg-muted">
            Leave empty to use the detected path
            {status?.bin_path ? (
              <>
                : <span className="font-mono text-fg">{status.bin_path}</span>
              </>
            ) : (
              "."
            )}
          </p>
        </div>
        <button onClick={handleSaveBin} disabled={busyProvider === "__bin"} className={secondaryBtn}>
          Save path
        </button>
      </div>

      {/* Provider API keys */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <span className="inline-flex items-center gap-1.5 text-body font-medium text-fg">
            <Key className="h-3.5 w-3.5 text-fg-muted" /> Free-tier provider API keys
          </span>
          <span className="text-caption text-fg-muted">Stored in ~/.workbench/config.toml (0600) or env vars</span>
        </div>
        <div className="divide-y divide-line rounded-lg border border-line bg-surface">
          {(status?.providers ?? []).map((p) => {
            const draft = (keyDrafts[p.provider] ?? "").trim();
            return (
              <div key={p.provider} className="flex flex-col gap-2 p-2.5 sm:flex-row sm:items-center">
                <div className="min-w-[11rem]">
                  <div className="text-body font-medium text-fg">{p.label}</div>
                  <div className={`text-caption ${p.configured ? "text-success" : "text-fg-muted"}`}>
                    {p.configured ? `Configured (${p.source}) ${p.masked}` : "Not configured"}
                  </div>
                </div>
                <input
                  type="password"
                  value={keyDrafts[p.provider] ?? ""}
                  onChange={(e) => setKeyDrafts((d) => ({ ...d, [p.provider]: e.target.value }))}
                  placeholder={`Paste ${p.label} API key…`}
                  aria-label={`${p.label} API key`}
                  className={`min-w-0 flex-1 ${monoInputCls}`}
                />
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    onClick={() => void handleSaveKey(p.provider, draft)}
                    disabled={busyProvider === p.provider || !draft}
                    title={draft ? undefined : "Paste a key first"}
                    className={primaryBtn}
                  >
                    Save
                  </button>
                  <span className="hit-target inline-flex items-center justify-center">
                    {p.source === "config" && (
                      <IconButton
                        label="Remove stored key"
                        tone="danger"
                        onClick={() => void handleSaveKey(p.provider, null)}
                        disabled={busyProvider === p.provider}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden />
                      </IconButton>
                    )}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
        <p className="text-caption text-fg-muted">
          Use a key from an account without billing enabled for free-tier providers (Gemini, NVIDIA, Groq, Cerebras);
          otherwise calls may be charged.
        </p>
        <p className="text-caption text-fg-muted">
          Token Harbor: set a $0 key spend cap in the Token Harbor dashboard as a backstop. Workbench only routes
          its <code className="text-fg">:free</code> models and models covered by your plan.
        </p>
        <p className="text-caption text-fg-muted">
          OpenRouter: paid models are only used while spend stays under the hard caps below; setting a credit limit on
          the OpenRouter key adds an extra safety net.
        </p>
      </div>

      {/* Custom OpenAI-compatible endpoint: replaces the free-model chain */}
      <div className="space-y-2">
        <span className="text-body font-medium text-fg">Custom endpoint (OpenAI-compatible)</span>
        <label className="flex items-center gap-2 text-caption text-fg">
          <input
            type="checkbox"
            checked={customEnabled}
            onChange={(e) => setCustomEnabled(e.target.checked)}
          />
          Use a custom endpoint as the only front-door model (no fallback to the free chain)
        </label>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1">
            <label htmlFor="custom-base-url" className="block text-caption font-medium text-fg">
              Base URL
            </label>
            <input
              id="custom-base-url"
              value={customBaseUrl}
              onChange={(e) => setCustomBaseUrl(e.target.value)}
              placeholder="https://api.example.com/v1"
              className={`mt-1 ${monoInputCls}`}
            />
          </div>
          <div className="min-w-0 flex-1">
            <label htmlFor="custom-model" className="block text-caption font-medium text-fg">
              Model
            </label>
            <input
              id="custom-model"
              value={customModel}
              onChange={(e) => setCustomModel(e.target.value)}
              placeholder="model id"
              list="custom-models"
              className={`mt-1 ${monoInputCls}`}
            />
            {customModels.length > 0 && (
              <datalist id="custom-models">
                {customModels.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <label htmlFor="custom-api-key" className="block text-caption font-medium text-fg">
              API key (optional)
            </label>
            <input
              id="custom-api-key"
              type="password"
              value={customKey}
              onChange={(e) => setCustomKey(e.target.value)}
              placeholder={status?.custom?.key_configured ? "Stored — leave blank to keep" : "Leave blank for keyless local servers"}
              className={`mt-1 ${monoInputCls}`}
            />
          </div>
          <button onClick={() => void handleFetchModels()} disabled={fetchingModels || !customBaseUrl.trim()} className={secondaryBtn}>
            {fetchingModels ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            Fetch models
          </button>
          <button onClick={() => void handleSaveCustom()} disabled={savingCustom} className={primaryBtn}>
            Save endpoint
          </button>
        </div>
        {status?.custom?.warning && (
          <p className="rounded-lg border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-caption text-warning">
            {status.custom.warning}
          </p>
        )}
        <p className="text-caption text-fg-muted">
          The server appends <code className="text-fg">/v1</code> if missing and fetches model ids from{" "}
          <code className="text-fg">GET /models</code> using the stored key. The key is stored in{" "}
          <code className="text-fg">~/.workbench/config.toml</code> (0600). The model must support tools; a failure
          surfaces as an error instead of falling back.
        </p>
      </div>

      {/* OpenRouter hard spend caps + free-provider safety */}
      <div className="space-y-2">
        <span className="text-body font-medium text-fg">OpenRouter spend caps (hard)</span>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <div>
            <label htmlFor="hermes-monthly-cap" className="block text-caption font-medium text-fg">
              Monthly cap (USD)
            </label>
            <input
              id="hermes-monthly-cap"
              type="number"
              min="0"
              step="0.5"
              value={monthlyDraft}
              onChange={(e) => setMonthlyDraft(e.target.value)}
              className={`mt-1 w-32 ${monoInputCls}`}
            />
            {status && (
              <p className="mt-1 text-caption tabular-nums text-fg-muted">Spent ${status.monthly_spend_usd.toFixed(2)}</p>
            )}
          </div>
          <div>
            <label htmlFor="hermes-daily-cap" className="block text-caption font-medium text-fg">
              Daily cap (USD, UTC day)
            </label>
            <input
              id="hermes-daily-cap"
              type="number"
              min="0"
              step="0.1"
              value={dailyDraft}
              onChange={(e) => setDailyDraft(e.target.value)}
              className={`mt-1 w-32 ${monoInputCls}`}
            />
            {status && (
              <p className="mt-1 text-caption tabular-nums text-fg-muted">Spent ${status.daily_spend_usd.toFixed(2)}</p>
            )}
          </div>
          <button onClick={handleSaveCaps} disabled={savingCaps} className={secondaryBtn}>
            Save caps
          </button>
        </div>
        <p className="text-caption text-fg-muted">
          When either cap is reached, no paid OpenRouter model is used, even if every free model is cooling. Models
          priced above $1.00 in / $4.00 out per 1M tokens are never used.
        </p>
        <label className="flex items-center gap-2 text-caption text-fg">
          <input
            type="checkbox"
            checked={!!status?.allow_gemini_pro}
            disabled={savingCaps || !status}
            onChange={(e) =>
              void handleUpdateConfig(
                { allow_gemini_pro: e.target.checked },
                e.target.checked ? "Gemini Pro allowed in the free lineup" : "Gemini Pro excluded from the free lineup",
              )
            }
          />
          Allow Gemini Pro in the free lineup (off by default; can be rate-limited or billed on some accounts)
        </label>
      </div>

      {/* Live fallback chain */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-body font-medium text-fg">Active free-model chain ({chain.length})</span>
            {status?.last_sync_at && (
              <span className="text-caption text-fg-muted">
                Synced <Time value={status.last_sync_at} />
              </span>
            )}
          </div>
          {chain.length > 0 && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleBenchmark}
                disabled={benchmarking || syncing}
                className={secondaryBtn}
                title="Probe synced models directly (max_tokens=16) to measure TTFT and speed"
              >
                {benchmarking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Gauge className="h-3.5 w-3.5" />}
                Benchmark models
              </button>
              <button
                type="button"
                onClick={handleResetStats}
                disabled={resettingStats || benchmarking}
                className={secondaryBtn}
                title="Clear observed latency stats and cooldowns"
              >
                {resettingStats ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
                Reset stats
              </button>
            </div>
          )}
        </div>
        {status?.last_sync_error && (
          <div className="rounded-lg border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-caption text-warning">
            {status.last_sync_error}
          </div>
        )}
        {chain.length === 0 ? (
          <p className="text-caption text-fg-muted">
            Add at least one provider API key above and click <strong>Sync free models now</strong>.
          </p>
        ) : (
          <>
            <div className="rounded-lg border border-line bg-surface">
              <div className="flex items-center gap-2 border-b border-line px-2.5 py-1 text-caption text-fg-muted">
                <span className="w-6 shrink-0">Rank</span>
                <span className="min-w-0 flex-1">Provider, tier &amp; model</span>
                <span className="shrink-0">TTFT / Speed / Health</span>
              </div>
              <ol className="divide-y divide-line">
                {visibleChain.map((entry, idx) => {
                  const st = entry.stats;
                  const tier = entry.tier ?? "balanced";
                  const tierCls =
                    tier === "fast"
                      ? "bg-success/10 text-success"
                      : tier === "strong"
                        ? "bg-warning/10 text-warning"
                        : "bg-accent/10 text-accent";
                  const ttftText =
                    st?.avg_ttft_ms != null
                      ? st.avg_ttft_ms >= 1000
                        ? `${(st.avg_ttft_ms / 1000).toFixed(1)}s`
                        : `${Math.round(st.avg_ttft_ms)}ms`
                      : "—";
                  const tpsText = st?.avg_tps != null ? `${Math.round(st.avg_tps)} t/s` : null;
                  const okPct = st?.success_rate != null ? `${Math.round(st.success_rate * 100)}%` : null;
                  return (
                    <li
                      key={`${entry.provider}:${entry.model}`}
                      className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 text-caption"
                    >
                      <span className="w-6 shrink-0 font-mono text-fg-muted">#{idx + 1}</span>
                      <span className="rounded bg-raised px-1.5 py-0.5 font-mono text-caption text-accent">
                        {entry.provider}
                      </span>
                      <span className={`rounded px-1.5 py-0.5 font-mono text-caption ${tierCls}`}>{tier}</span>
                      <span className="min-w-0 flex-1 truncate font-mono text-fg" title={entry.model}>
                        {entry.model}
                      </span>
                      <div className="flex shrink-0 items-center gap-2 font-mono text-fg-muted">
                        {st?.in_cooldown && (
                          <span className="rounded bg-danger/10 px-1.5 py-0.5 text-danger" title="Temporarily cooled down after stall/error">
                            cooldown
                          </span>
                        )}
                        <span title={st ? `EMA TTFT over ${st.sample_count} samples` : "No samples yet"}>{ttftText}</span>
                        {tpsText && <span title="EMA output speed">{tpsText}</span>}
                        {okPct && <span title="Rolling success rate">{okPct}</span>}
                        {!st && entry.context_length ? (
                          <span>{formatNumber(entry.context_length)}</span>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </div>
            {chain.length > CHAIN_LIMIT && (
              <button type="button" onClick={() => setShowAllChain((v) => !v)} className={secondaryBtn}>
                {showAllChain ? "Show fewer" : `Show all ${chain.length}`}
              </button>
            )}
          </>
        )}
      </div>

      {/* Persistent memory, SOUL & skills */}
      <div className="space-y-3 border-t border-line pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            onClick={() => {
              const next = !showMemory;
              setShowMemory(next);
              if (next) void loadMemory();
            }}
            className="control inline-flex items-center gap-1.5 text-body font-medium text-fg hover:text-accent"
          >
            <Brain className="h-3.5 w-3.5 text-accent" />
            {showMemory ? "Hide identity, memory and skills" : "Edit identity (SOUL.md), memory and skills"}
          </button>
          {showMemory && memory && (
            <button onClick={handleSaveMemory} disabled={savingMem} className={primaryBtn}>
              {savingMem ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
              Save files
            </button>
          )}
        </div>
        {showMemory && memory && (
          <div className="space-y-3">
            <div>
              <div className="mb-1 flex items-center justify-between font-mono text-caption text-fg-muted">
                <span>SOUL.md (injected every turn — keep lean)</span>
                <span>{soulDraft.length} chars</span>
              </div>
              <textarea value={soulDraft} onChange={(e) => setSoulDraft(e.target.value)} rows={5} className={textareaCls} />
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div>
                <div className="mb-1 flex items-center justify-between font-mono text-caption text-fg-muted">
                  <span>USER.md</span>
                  <span>{userDraft.length} chars</span>
                </div>
                <textarea value={userDraft} onChange={(e) => setUserDraft(e.target.value)} rows={6} className={textareaCls} />
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between font-mono text-caption text-fg-muted">
                  <span>MEMORY.md (durable facts only)</span>
                  <span>{memoryDraft.length} chars</span>
                </div>
                <textarea value={memoryDraft} onChange={(e) => setMemoryDraft(e.target.value)} rows={6} className={textareaCls} />
              </div>
            </div>
            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-1.5 text-caption font-medium text-fg-muted">
                <Sparkles className="h-3 w-3 text-success" />
                Loaded Hermes skills ({skills.length})
              </div>
              {skills.length === 0 ? (
                <p className="text-caption text-fg-muted">No skills found in ~/.workbench/hermes/skills/</p>
              ) : (
                <div className="divide-y divide-line rounded-lg border border-line bg-surface">
                  {skills.map((sk) => (
                    <div key={sk.path} className="flex items-start gap-2 px-2.5 py-1.5 text-caption">
                      <span className="shrink-0 rounded bg-raised px-1.5 py-0.5 font-mono text-caption text-success">
                        {sk.name}
                      </span>
                      <span className="min-w-0 flex-1 text-fg-muted">{sk.description || sk.category}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3 border-t border-line pt-3">
          <button onClick={handleClearMemory} disabled={clearingMem} className={dangerBtn}>
            <Trash2 className="h-3.5 w-3.5" aria-hidden /> Clear memory
          </button>
          <span className="text-caption text-fg-muted">Deletes MEMORY.md and USER.md. Saves immediately.</span>
        </div>
      </div>
    </SettingsCard>
  );
}
