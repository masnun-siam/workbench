import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import Select from "../components/Select";
import { HermesSettingsCard } from "../components/HermesSettingsCard";
import { AndroidUpdatesCard } from "../components/AndroidUpdatesCard";
import { VaultRagSettingsCard } from "../components/VaultRagSettingsCard";
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  Key,
  Loader2,
  Mic,
  NotebookPen,
  Plus,
  Save,
  SlidersHorizontal,
  Stethoscope,
  Trash2,
  Undo2,
  Workflow,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { api, getStoredToken, setStoredToken } from "../api";
import { dictationManager } from "../lib/dictationManager";
import type {
  DictationMode,
  DictationProviderId,
  DictationSettings,
  DictationStatusResponse,
  Engine,
  HealthResponse,
  JevUsage,
  PermissionMode,
  WorkbenchSettings,
} from "../types";

const DEFAULT_DICTATION: DictationSettings = {
  provider: "deepgram",
  mode: "streaming",
  model: "nova-3",
  base_url: "",
  language: "en",
  smart_format: true,
  keyterms: [],
};

type SectionId = "general" | "notes" | "assistant" | "automation" | "dictation" | "remote" | "diagnostics";

interface SectionDef {
  id: SectionId;
  label: string;
  icon: LucideIcon;
  description: string;
  /** Settings keys edited in this section, used to flag unsaved changes in the nav. */
  keys: (keyof WorkbenchSettings)[];
}

const SECTIONS: SectionDef[] = [
  {
    id: "general",
    label: "General",
    icon: SlidersHorizontal,
    description: "Agent defaults and the folders Workbench scans for projects.",
    keys: ["default_engine", "default_permission_mode", "max_parallel", "workspace_roots"],
  },
  {
    id: "dictation",
    label: "Voice dictation",
    icon: Mic,
    description: "Speech-to-text provider, mode and API key.",
    keys: ["dictation"],
  },
  {
    id: "notes",
    label: "Notes & vault",
    icon: NotebookPen,
    description: "Obsidian and Meeting Manager paths, and semantic vault search.",
    keys: [
      "obsidian_vault_path",
      "meeting_manager_folder",
      "quick_notes_obsidian_inbox",
      "vault_rag_enabled",
      "vault_rag_model",
      "vault_rag_ollama_url",
      "vault_rag_exclude",
      "vault_rag_hermes",
    ],
  },
  {
    id: "assistant",
    label: "Front door",
    icon: Bot,
    description: "The Ask chat: Hermes free-model routing and MCP permissions.",
    keys: ["mcp_make_allowlist"],
  },
  {
    id: "automation",
    label: "Automation",
    icon: Workflow,
    description: "jev decisions and what happens to idle sessions.",
    keys: [
      "jev_enabled",
      "auto_end_idle_sessions",
      "auto_end_idle_minutes",
      "idle_nudge_enabled",
      "idle_nudge_minutes",
      "idle_nudge_prompt",
    ],
  },
  {
    id: "remote",
    label: "Remote access",
    icon: Key,
    description: "Bearer token for reaching the daemon over Tailscale or the LAN.",
    keys: [],
  },
  {
    id: "diagnostics",
    label: "Diagnostics",
    icon: Stethoscope,
    description: "Local CLI tools Workbench depends on.",
    keys: [],
  },
];

const SECTION_STORAGE_KEY = "workbench.settings.section";

function loadSection(): SectionId {
  try {
    const v = localStorage.getItem(SECTION_STORAGE_KEY);
    if (v && SECTIONS.some((s) => s.id === v)) return v as SectionId;
  } catch {
    /* storage unavailable */
  }
  return "general";
}

const inputCls =
  "mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2.5 text-xs text-zinc-100 placeholder-zinc-600 disabled:cursor-not-allowed disabled:opacity-50 sm:py-2";
const monoInputCls = `${inputCls} font-mono`;

interface SettingsPageProps {
  settings: WorkbenchSettings;
  health?: HealthResponse;
  onSaved: () => void;
}

export function SettingsPage({ settings, health, onSaved }: SettingsPageProps) {
  const qc = useQueryClient();
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [section, setSectionState] = useState<SectionId>(loadSection);
  const [form, setForm] = useState<WorkbenchSettings>(settings);
  const [baseline, setBaseline] = useState<WorkbenchSettings>(settings);
  const [newRoot, setNewRoot] = useState("");
  const [token, setToken] = useState(getStoredToken());
  const [savedToken, setSavedToken] = useState(getStoredToken());
  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  const [makeAllowlistText, setMakeAllowlistText] = useState(
    (settings.mcp_make_allowlist ?? []).join(", ")
  );

  const dictation: DictationSettings = form.dictation ?? DEFAULT_DICTATION;
  const [keytermsText, setKeytermsText] = useState(
    (settings.dictation?.keyterms ?? []).join(", ")
  );
  const [dictationStatus, setDictationStatus] = useState<DictationStatusResponse | null>(null);
  const [dictationApiKeyInput, setDictationApiKeyInput] = useState("");
  const [savingDictationKey, setSavingDictationKey] = useState(false);
  const [testingDictation, setTestingDictation] = useState(false);
  const [dictationTestMsg, setDictationTestMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [jevUsage, setJevUsage] = useState<JevUsage | null>(null);
  useEffect(() => {
    api.jevUsage().then(setJevUsage).catch(() => setJevUsage(null));
    api.getDictationStatus().then(setDictationStatus).catch(() => setDictationStatus(null));
  }, []);

  const resetFromSettings = useCallback((s: WorkbenchSettings) => {
    setForm(s);
    setBaseline(s);
    setMakeAllowlistText((s.mcp_make_allowlist ?? []).join(", "));
    setKeytermsText((s.dictation?.keyterms ?? []).join(", "));
  }, []);

  useEffect(() => {
    resetFromSettings(settings);
  }, [settings, resetFromSettings]);

  const setSection = (id: SectionId) => {
    setSectionState(id);
    scrollRef.current?.scrollTo({ top: 0 });
    try {
      localStorage.setItem(SECTION_STORAGE_KEY, id);
    } catch {
      /* storage unavailable */
    }
  };

  const changedKeys = useMemo(() => {
    const keys = new Set<string>([...Object.keys(form), ...Object.keys(baseline)]);
    const out = new Set<string>();
    for (const k of keys) {
      const a = form[k as keyof WorkbenchSettings];
      const b = baseline[k as keyof WorkbenchSettings];
      if (JSON.stringify(a) !== JSON.stringify(b)) out.add(k);
    }
    return out;
  }, [form, baseline]);

  const tokenDirty = token !== savedToken;
  const keyDirty = dictationApiKeyInput.trim() !== "";
  const dirty = changedKeys.size > 0 || tokenDirty || keyDirty;

  const sectionDirty = (s: SectionDef) => {
    if (s.id === "remote") return tokenDirty;
    if (s.id === "dictation" && keyDirty) return true;
    return s.keys.some((k) => changedKeys.has(k));
  };

  const setDictation = (patch: Partial<DictationSettings>) => {
    setForm((f) => ({
      ...f,
      dictation: {
        ...(f.dictation ?? DEFAULT_DICTATION),
        ...patch,
      },
    }));
  };

  const handleSave = useCallback(async () => {
    setSaving(true);
    setSavedFlash(false);
    setErrorMsg("");
    try {
      setStoredToken(token);
      setSavedToken(token);
      await api.updateSettings(form);
      setBaseline(form);
      if (dictationApiKeyInput.trim()) {
        const nextStatus = await api.updateDictationSecret(
          dictation.provider,
          dictationApiKeyInput.trim()
        );
        setDictationStatus(nextStatus);
        dictationManager.setCachedMode(nextStatus.mode);
        setDictationApiKeyInput("");
      } else {
        api
          .getDictationStatus()
          .then((nextStatus) => {
            setDictationStatus(nextStatus);
            dictationManager.setCachedMode(nextStatus.mode);
          })
          .catch(() => {});
      }
      qc.invalidateQueries({ queryKey: ["dictation-status"] });
      onSaved();
      setSavedFlash(true);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "Failed to save settings");
    } finally {
      setSaving(false);
    }
  }, [token, form, dictationApiKeyInput, dictation.provider, qc, onSaved]);

  const handleDiscard = () => {
    resetFromSettings(baseline);
    setToken(savedToken);
    setDictationApiKeyInput("");
    setDictationTestMsg(null);
    setErrorMsg("");
  };

  useEffect(() => {
    if (!savedFlash) return;
    const t = window.setTimeout(() => setSavedFlash(false), 2500);
    return () => window.clearTimeout(t);
  }, [savedFlash]);

  // Cmd/Ctrl+S saves while the settings page is visible.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "s") return;
      if (!rootRef.current || rootRef.current.offsetParent === null) return;
      e.preventDefault();
      if (dirty && !saving) void handleSave();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dirty, saving, handleSave]);

  const handleSaveDictationKey = async (apiKey: string | null) => {
    setSavingDictationKey(true);
    setDictationTestMsg(null);
    try {
      const nextStatus = await api.updateDictationSecret(dictation.provider, apiKey);
      setDictationStatus(nextStatus);
      setDictationApiKeyInput("");
      qc.invalidateQueries({ queryKey: ["dictation-status"] });
      setDictationTestMsg({
        ok: true,
        text: apiKey ? "API key saved to ~/.workbench/config.toml (0600)" : "Stored API key cleared",
      });
    } catch (e) {
      setDictationTestMsg({
        ok: false,
        text: e instanceof Error ? e.message : "Failed to update API key",
      });
    } finally {
      setSavingDictationKey(false);
    }
  };

  const handleTestDictation = async () => {
    setTestingDictation(true);
    setDictationTestMsg(null);
    try {
      const res = await api.testDictation({
        provider: dictation.provider,
        mode: dictation.mode ?? "streaming",
        model: dictation.model,
        base_url: dictation.base_url,
        language: dictation.language,
        smart_format: dictation.smart_format,
        keyterms: dictation.keyterms,
        api_key: dictationApiKeyInput.trim() || undefined,
      });
      setDictationTestMsg({
        ok: res.ok,
        text: res.ok ? res.message || "Connection succeeded" : res.error || "Connection failed",
      });
    } catch (e) {
      setDictationTestMsg({
        ok: false,
        text: e instanceof Error ? e.message : "Test failed",
      });
    } finally {
      setTestingDictation(false);
    }
  };

  const addRoot = () => {
    const trimmed = newRoot.trim();
    if (!trimmed || form.workspace_roots.includes(trimmed)) return;
    setForm((f) => ({ ...f, workspace_roots: [...f.workspace_roots, trimmed] }));
    setNewRoot("");
  };

  const current = SECTIONS.find((s) => s.id === section) ?? SECTIONS[0];
  const isOpenAI = dictation.provider === "openai_compatible";
  const effectiveMode: DictationMode = isOpenAI ? "batch" : (dictation.mode ?? "streaming");
  const providerKey = dictationStatus?.keys?.[dictation.provider];

  const renderSection = () => {
    switch (section) {
      case "general":
        return (
          <>
            <Card title="Agent defaults" description="Used when starting a run without picking these explicitly.">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <Field label="Default engine">
                  <Select
                    value={form.default_engine}
                    onChange={(e) => setForm({ ...form, default_engine: e.target.value as Engine })}
                    className={inputCls}
                  >
                    <option value="claude">Claude Code</option>
                    <option value="agy">Antigravity (agy)</option>
                  </Select>
                </Field>
                <Field label="Default permission mode">
                  <Select
                    value={form.default_permission_mode}
                    onChange={(e) =>
                      setForm({ ...form, default_permission_mode: e.target.value as PermissionMode })
                    }
                    className={inputCls}
                  >
                    <option value="accept-edits">Accept Edits</option>
                    <option value="auto">Auto</option>
                    <option value="plan">Plan (Read-only)</option>
                    <option value="bypass">Bypass (YOLO)</option>
                  </Select>
                </Field>
                <Field label="Max parallel runs" hint="1 to 8">
                  <input
                    type="number"
                    min={1}
                    max={8}
                    value={form.max_parallel}
                    onChange={(e) =>
                      setForm({ ...form, max_parallel: Math.max(1, Number(e.target.value) || 1) })
                    }
                    className={inputCls}
                  />
                </Field>
              </div>
            </Card>

            <Card title="Workspace scan roots" description="Folders searched for git repositories on the Projects page.">
              {form.workspace_roots.length > 0 ? (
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
                          setForm({ ...form, workspace_roots: form.workspace_roots.filter((x) => x !== r) })
                        }
                        className="shrink-0 p-2.5 text-zinc-500 hover:text-rose-400 md:p-0"
                        aria-label={`Remove ${r}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-zinc-500">No roots yet.</p>
              )}
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  value={newRoot}
                  onChange={(e) => setNewRoot(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && addRoot()}
                  placeholder="/Users/you/Projects"
                  aria-label="New scan root"
                  className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder-zinc-600"
                />
                <button
                  onClick={addRoot}
                  disabled={!newRoot.trim()}
                  className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs text-zinc-200 hover:bg-zinc-700 disabled:opacity-40 sm:min-h-0"
                >
                  <Plus className="h-3.5 w-3.5" /> Add root
                </button>
              </div>
            </Card>
          </>
        );

      case "dictation":
        return (
          <>
            <Card
              title="Transcription"
              actions={
                dictationStatus && (
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                      dictationStatus.configured
                        ? "bg-emerald-500/15 text-emerald-300"
                        : "bg-amber-500/15 text-amber-300"
                    }`}
                  >
                    {dictationStatus.configured
                      ? `Ready · ${dictationStatus.mode === "batch" ? "one request" : "streaming"}`
                      : "API key required"}
                  </span>
                )
              }
            >
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field label="Provider">
                  <Select
                    value={dictation.provider}
                    onChange={(e) => {
                      const nextProv = e.target.value as DictationProviderId;
                      setDictation({
                        provider: nextProv,
                        model: nextProv === "deepgram" ? "nova-3" : "gpt-4o-transcribe",
                        base_url: nextProv === "deepgram" ? "" : "https://api.openai.com/v1",
                      });
                      setDictationTestMsg(null);
                    }}
                    className={inputCls}
                  >
                    <option value="deepgram">Deepgram</option>
                    <option value="openai_compatible">OpenAI-compatible (OpenAI / Groq / local Whisper)</option>
                  </Select>
                </Field>
                <Field
                  label="Mode"
                  group
                  hint={
                    isOpenAI
                      ? "OpenAI-compatible endpoints only support one request."
                      : effectiveMode === "streaming"
                        ? "Text appears live while you speak."
                        : "Audio is sent once after you stop; often more accurate."
                  }
                >
                  <Segmented<DictationMode>
                    value={effectiveMode}
                    disabled={isOpenAI}
                    onChange={(mode) => {
                      setDictation({ mode });
                      setDictationTestMsg(null);
                    }}
                    options={[
                      { value: "streaming", label: "Stream (live)" },
                      { value: "batch", label: "One request" },
                    ]}
                  />
                </Field>
                <Field label="Model">
                  <input
                    type="text"
                    value={dictation.model}
                    onChange={(e) => setDictation({ model: e.target.value })}
                    placeholder={isOpenAI ? "gpt-4o-transcribe" : "nova-3"}
                    className={monoInputCls}
                  />
                </Field>
                <Field
                  label="Language"
                  hint={
                    <>
                      <code className="text-zinc-400">en</code>, <code className="text-zinc-400">multi</code>{" "}
                      (code-switching), or an ISO code.
                    </>
                  }
                >
                  <input
                    type="text"
                    value={dictation.language}
                    onChange={(e) => setDictation({ language: e.target.value })}
                    placeholder="en"
                    className={monoInputCls}
                  />
                </Field>
              </div>
              <Toggle
                checked={dictation.smart_format}
                onChange={(v) => setDictation({ smart_format: v })}
                label="Smart formatting"
                description="Punctuation, capitalization and numbers."
              />
            </Card>

            <Card
              title={isOpenAI ? "Provider API key" : "Deepgram API key"}
              description={
                providerKey?.configured
                  ? `Configured (${providerKey.source}: ${providerKey.hint})`
                  : `Not set. Paste one below or set ${isOpenAI ? "OPENAI_API_KEY" : "DEEPGRAM_API_KEY"} in the environment.`
              }
            >
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="password"
                  value={dictationApiKeyInput}
                  onChange={(e) => setDictationApiKeyInput(e.target.value)}
                  placeholder={providerKey?.configured ? "Enter a new key to replace the stored one…" : "Paste API key…"}
                  aria-label="Dictation API key"
                  className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 placeholder-zinc-600"
                />
                <button
                  type="button"
                  onClick={() => handleSaveDictationKey(dictationApiKeyInput.trim())}
                  disabled={savingDictationKey || !dictationApiKeyInput.trim()}
                  className="rounded-lg bg-zinc-800 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-40"
                >
                  Save key
                </button>
                {providerKey?.source === "config" && (
                  <button
                    type="button"
                    onClick={() => handleSaveDictationKey(null)}
                    disabled={savingDictationKey}
                    className="rounded-lg border border-zinc-800 px-2.5 py-2 text-xs text-zinc-400 hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-40"
                  >
                    Clear
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleTestDictation}
                  disabled={testingDictation}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3 py-2 text-xs font-medium text-indigo-300 hover:bg-indigo-500/20 disabled:opacity-40"
                >
                  {testingDictation && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Test connection
                </button>
              </div>
              {dictationTestMsg && (
                <p className={`text-[11px] ${dictationTestMsg.ok ? "text-emerald-400" : "text-rose-400"}`}>
                  {dictationTestMsg.text}
                </p>
              )}
            </Card>

            <Card title="Advanced" description="Endpoint override and vocabulary hints.">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field label={`Base URL ${isOpenAI ? "(OpenAI / Groq / local server)" : "(optional)"}`}>
                  <input
                    type="text"
                    value={dictation.base_url}
                    onChange={(e) => setDictation({ base_url: e.target.value })}
                    placeholder={isOpenAI ? "https://api.openai.com/v1" : "wss://api.deepgram.com/v1/listen"}
                    className={monoInputCls}
                  />
                </Field>
                <Field label="Keyterms / vocabulary hints" hint="Comma separated.">
                  <input
                    type="text"
                    value={keytermsText}
                    onChange={(e) => {
                      const txt = e.target.value;
                      setKeytermsText(txt);
                      setDictation({ keyterms: txt.split(",").map((t) => t.trim()).filter(Boolean) });
                    }}
                    placeholder="Workbench, Frontdoor, Tailscale"
                    className={monoInputCls}
                  />
                </Field>
              </div>
            </Card>
          </>
        );

      case "notes":
        return (
          <>
            <Card title="Paths">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field label="Obsidian vault path">
                  <input
                    value={form.obsidian_vault_path}
                    onChange={(e) => setForm({ ...form, obsidian_vault_path: e.target.value })}
                    placeholder="/Users/you/Documents/Vault"
                    className={monoInputCls}
                  />
                </Field>
                <Field label="Meeting Manager export folder">
                  <input
                    value={form.meeting_manager_folder}
                    onChange={(e) => setForm({ ...form, meeting_manager_folder: e.target.value })}
                    placeholder="/Users/you/Documents/Vault/Meetings"
                    className={monoInputCls}
                  />
                </Field>
                <div className="sm:col-span-2">
                  <Field label="Quick Notes export folder" hint="Relative to the vault.">
                    <input
                      value={form.quick_notes_obsidian_inbox ?? "Inbox"}
                      onChange={(e) => setForm({ ...form, quick_notes_obsidian_inbox: e.target.value })}
                      placeholder="Inbox"
                      className={monoInputCls}
                    />
                  </Field>
                </div>
              </div>
            </Card>
            <VaultRagSettingsCard form={form} setForm={setForm} />
          </>
        );

      case "assistant":
        return (
          <>
            <Card
              title="MCP make allowlist"
              description="Make targets the Ask chat may run without confirmation. Other targets need Approve first."
            >
              <input
                aria-label="Make targets allowlist"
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
                className={monoInputCls}
              />
            </Card>
            <HermesSettingsCard />
          </>
        );

      case "automation":
        return (
          <>
            <Card title="jev decisions">
              <Toggle
                checked={form.jev_enabled ?? true}
                onChange={(v) => setForm({ ...form, jev_enabled: v })}
                label="Use jev"
                description="Needs-you detection, stuck runs, risk scores and triage hints. Off falls back to plain heuristics."
              />
              {jevUsage && (
                <div className="space-y-2 border-t border-zinc-800 pt-3 text-xs">
                  {!jevUsage.available && (
                    <p className="text-amber-400">jev is not on PATH: every feature falls back to its plain heuristic.</p>
                  )}
                  <p className="text-zinc-400">
                    Last 24h: <span className="text-zinc-100">{jevUsage.calls_24h}</span> calls,{" "}
                    <span className="text-zinc-100">{jevUsage.cached_24h}</span> from cache,{" "}
                    <span className={jevUsage.errors_24h ? "text-rose-400" : "text-zinc-100"}>{jevUsage.errors_24h}</span>{" "}
                    errors, <span className="text-zinc-100">{jevUsage.tokens_24h.toLocaleString()}</span> tokens
                    {jevUsage.cost_usd_24h > 0 && <>, ~${jevUsage.cost_usd_24h.toFixed(3)}</>}
                  </p>
                  {jevUsage.last_error && (
                    <p className="break-all font-mono text-[11px] text-rose-400/80">
                      Last error: {jevUsage.last_error.error}
                    </p>
                  )}
                  {jevUsage.by_purpose.length > 0 && (
                    <details className="group">
                      <summary className="cursor-pointer select-none text-[11px] text-zinc-500 hover:text-zinc-300">
                        Breakdown by purpose
                      </summary>
                      <div className="mt-2 divide-y divide-zinc-800/80 rounded-lg border border-zinc-800 bg-zinc-950">
                        {jevUsage.by_purpose.map((p) => (
                          <div
                            key={p.purpose}
                            className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 font-mono text-[11px]"
                          >
                            <span className="text-zinc-200">{p.purpose}</span>
                            <span className="text-zinc-500">
                              {p.calls} calls · {p.cached} cached{p.errors ? ` · ${p.errors} err` : ""}
                              {p.avg_latency_ms != null ? ` · ${p.avg_latency_ms}ms` : ""}
                            </span>
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              )}
            </Card>

            <Card title="Idle sessions">
              <Toggle
                checked={form.auto_end_idle_sessions ?? true}
                onChange={(v) => setForm({ ...form, auto_end_idle_sessions: v })}
                label="Auto-end finished sessions"
                description="End idle sessions when jev judges their work finished."
              >
                <MinutesInput
                  value={form.auto_end_idle_minutes ?? 120}
                  min={5}
                  max={10080}
                  disabled={!(form.auto_end_idle_sessions ?? true)}
                  onChange={(n) => setForm({ ...form, auto_end_idle_minutes: n })}
                  suffix="idle before checking"
                />
              </Toggle>
              <div className="border-t border-zinc-800" />
              <Toggle
                checked={form.idle_nudge_enabled ?? true}
                onChange={(v) => setForm({ ...form, idle_nudge_enabled: v })}
                label="Nudge idle Claude sessions"
                description="Only sessions that are not finished or waiting on you; at most 3 in a row until you write to it."
              >
                <MinutesInput
                  value={form.idle_nudge_minutes ?? 5}
                  min={1}
                  max={1440}
                  disabled={!(form.idle_nudge_enabled ?? true)}
                  onChange={(n) => setForm({ ...form, idle_nudge_minutes: n })}
                  suffix="idle before nudging"
                />
                {form.idle_nudge_prompt !== undefined && (
                  <Field label="Nudge message">
                    <textarea
                      rows={3}
                      value={form.idle_nudge_prompt}
                      disabled={!(form.idle_nudge_enabled ?? true)}
                      onChange={(e) => setForm({ ...form, idle_nudge_prompt: e.target.value })}
                      className={inputCls}
                    />
                  </Field>
                )}
              </Toggle>
            </Card>
          </>
        );

      case "remote":
        return (
          <>
          <Card
            title="Bearer token"
            description={
              <>
                Only needed when the daemon runs with <code className="text-zinc-300">--host 0.0.0.0</code>. Copy it
                from <code className="text-zinc-300">~/.workbench/config.toml</code>. Stored in this browser only.
              </>
            }
          >
            <input
              type="password"
              aria-label="Bearer token"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="wb_..."
              className={monoInputCls}
            />
          </Card>
            <AndroidUpdatesCard />
          </>
        );

      case "diagnostics":
        return (
          <Card title="Local CLI tools">
            <div className="divide-y divide-zinc-800/80 rounded-lg border border-zinc-800 bg-zinc-950">
              {health?.tools.map((t) => (
                <div key={t.name} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
                  <div className="flex min-w-0 items-center gap-2.5">
                    {t.available ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                    ) : (
                      <XCircle className="h-4 w-4 shrink-0 text-rose-400" />
                    )}
                    <span className="shrink-0 font-mono font-semibold text-zinc-100">{t.name}</span>
                    {t.version && <span className="truncate font-mono text-[11px] text-zinc-400">{t.version}</span>}
                  </div>
                  <span
                    className="min-w-0 max-w-full break-all font-mono text-[11px] text-zinc-500 md:truncate"
                    title={t.path || "not found"}
                  >
                    {t.path || "not found"}
                  </span>
                </div>
              )) ?? <p className="px-3.5 py-2.5 text-xs text-zinc-500">Health data unavailable.</p>}
            </div>
          </Card>
        );
    }
  };

  const showBar = dirty || saving || savedFlash || !!errorMsg;

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col md:flex-row">
      {/* Section nav: sidebar on desktop, scrollable tabs on mobile */}
      <nav
        aria-label="Settings sections"
        className="shrink-0 border-b border-zinc-800 md:w-56 md:overflow-y-auto md:border-b-0 md:border-r md:p-3"
      >
        <h1 className="hidden px-2 pb-3 pt-1 text-sm font-semibold text-zinc-100 md:block">Settings</h1>
        <ul className="flex gap-1 overflow-x-auto px-3 py-2 md:flex-col md:overflow-visible md:p-0">
          {SECTIONS.map((s) => {
            const active = s.id === section;
            const Icon = s.icon;
            return (
              <li key={s.id} className="shrink-0">
                <button
                  onClick={() => setSection(s.id)}
                  aria-current={active ? "page" : undefined}
                  className={`flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                    active
                      ? "bg-zinc-800 font-medium text-zinc-50"
                      : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="flex-1">{s.label}</span>
                  {sectionDirty(s) && (
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-400" aria-label="unsaved changes" />
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      <div ref={scrollRef} className="relative min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-4 p-3 sm:p-4 md:p-6">
          <header>
            <h2 className="text-lg font-semibold text-zinc-100">{current.label}</h2>
            <p className="text-xs text-zinc-400">{current.description}</p>
          </header>
          {renderSection()}
        </div>

        {/* Save bar: appears only when there is something to save, always in reach */}
        {showBar && (
          <div className="sticky bottom-0 z-10 border-t border-zinc-800 bg-zinc-950/95 backdrop-blur">
            <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-2 px-3 py-2.5 sm:px-4 md:px-6">
              <div className="flex min-w-0 flex-1 items-center gap-2 text-xs">
                {errorMsg ? (
                  <>
                    <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
                    <span className="min-w-0 break-words text-rose-300">{errorMsg}</span>
                  </>
                ) : dirty ? (
                  <>
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />
                    <span className="text-zinc-300">Unsaved changes</span>
                    <kbd className="hidden rounded border border-zinc-700 px-1 font-sans text-[10px] text-zinc-500 sm:inline">
                      ⌘S
                    </kbd>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                    <span className="text-emerald-300">Settings saved</span>
                  </>
                )}
              </div>
              {dirty && (
                <>
                  <button
                    onClick={handleDiscard}
                    disabled={saving}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800 disabled:opacity-50 sm:min-h-0"
                  >
                    <Undo2 className="h-3.5 w-3.5" /> Discard
                  </button>
                  <button
                    onClick={() => void handleSave()}
                    disabled={saving}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50 sm:min-h-0"
                  >
                    {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                    {saving ? "Saving…" : "Save changes"}
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Card({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-medium text-zinc-100">{title}</h3>
          {description && <p className="mt-0.5 text-[11px] text-zinc-500">{description}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

function Field({
  label,
  hint,
  group,
  children,
}: {
  label: string;
  hint?: ReactNode;
  /** Render as a div for controls made of several buttons, so a click on the label does not hit the first one. */
  group?: boolean;
  children: ReactNode;
}) {
  const Tag = group ? "div" : "label";
  return (
    <Tag className="block">
      <span className="block text-xs text-zinc-400">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[10px] text-zinc-500">{hint}</span>}
    </Tag>
  );
}

function Toggle({
  checked,
  onChange,
  label,
  description,
  children,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  description?: string;
  children?: ReactNode;
}) {
  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="text-xs font-medium text-zinc-200">{label}</div>
          {description && <p className="mt-0.5 text-[11px] text-zinc-500">{description}</p>}
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          aria-label={label}
          onClick={() => onChange(!checked)}
          className={`relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 ${
            checked ? "bg-indigo-600" : "bg-zinc-700"
          }`}
        >
          <span
            className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
              checked ? "translate-x-[18px]" : "translate-x-0.5"
            }`}
          />
        </button>
      </div>
      {children && <div className="space-y-3 pl-0 sm:pl-3">{children}</div>}
    </div>
  );
}

function MinutesInput({
  value,
  min,
  max,
  disabled,
  onChange,
  suffix,
}: {
  value: number;
  min: number;
  max: number;
  disabled?: boolean;
  onChange: (n: number) => void;
  suffix: string;
}) {
  return (
    <label className={`flex flex-wrap items-center gap-2 text-xs ${disabled ? "text-zinc-600" : "text-zinc-300"}`}>
      <input
        type="number"
        min={min}
        max={max}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-24 rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-100 disabled:opacity-50"
      />
      minutes {suffix}
      <span className="text-[10px] text-zinc-500">
        ({min} to {max})
      </span>
    </label>
  );
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
  disabled,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      className={`mt-1 grid rounded-lg border border-zinc-800 bg-zinc-950 p-0.5 ${disabled ? "opacity-60" : ""}`}
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            onClick={() => onChange(o.value)}
            className={`rounded-md px-2 py-1.5 text-xs transition-colors disabled:cursor-not-allowed ${
              active ? "bg-zinc-800 font-medium text-zinc-50" : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
