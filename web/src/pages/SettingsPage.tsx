// @ui-tokens
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Select from "../components/Select";
import { AgentEndpointsCard } from "../components/AgentEndpointsCard";
import { AgentsEnabledCard } from "../components/AgentsEnabledCard";
import { EngineDefaultsCard } from "../components/EngineDefaultsCard";
import { HermesSettingsCard } from "../components/HermesSettingsCard";
import { MailAccountsCard } from "../components/MailAccountsCard";
import { MachinesCard } from "../components/settings/MachinesCard";
import { AndroidUpdatesCard } from "../components/AndroidUpdatesCard";
import { VaultRagSettingsCard } from "../components/VaultRagSettingsCard";
import {
  AlertCircle,
  ArrowUpCircle,
  Bot,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Key,
  Loader2,
  Mail,
  Mic,
  NotebookPen,
  Plus,
  RefreshCw,
  Server,
  Save,
  SlidersHorizontal,
  Smartphone,
  Stethoscope,
  Trash2,
  Undo2,
  Workflow,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { Keyboard as KeyboardIcon } from "lucide-react";
import { KeyboardSettings } from "../components/settings/KeyboardSettings";
import { useShortcut } from "../lib/shortcuts";
import { api, getStoredToken, setStoredToken } from "../api";
import { dictationManager } from "../lib/dictationManager";
import { cliVersion } from "../lib/cliVersion";
import { isOutdated, upgradeAllCommand, upgradeCommand } from "../lib/cliUpdate";
import { pinToDock } from "../lib/dockStore";
import type { CliToolStatus } from "../types";
import { slackcliSummary } from "../lib/slackcliHealth";
import { formatNumber } from "../lib/format";
import { useConfirm } from "../lib/confirm";
import { useToast } from "../lib/toast";
import { useThemeChoice, type ThemeChoice } from "../lib/theme";
import { useUrlParam } from "../lib/urlState";
import { useMediaQuery } from "../lib/useMediaQuery";
import { AppLink } from "../components/ui/AppLink";
import { Field } from "../components/ui/Field";
import { TagInput } from "../components/ui/TagInput";
import { IconButton } from "../components/ui/IconButton";
import { EmptyState } from "../components/ui/ListState";
import { NumberInput } from "../components/ui/NumberInput";
import { PageHeader } from "../components/ui/PageHeader";
import { PermissionModeSelect } from "../components/ui/PermissionModeSelect";
import { PERMISSION_MODES } from "../lib/permissionMode";
import { SegmentedControl } from "../components/ui/SegmentedControl";
import { Switch } from "../components/ui/Switch";
import { EngineSelect } from "../components/AgentSelect";
import {
  Callout,
  SaveHint,
  SettingsCard as Card,
  dangerBtn,
  inputCls,
  monoInputCls,
  primaryBtn,
  secondaryBtn,
} from "../components/settings/SettingsParts";
import type {
  DictationMode,
  DictationProviderId,
  DictationSettings,
  DictationStatusResponse,
  LocalModelStatus,
  HealthResponse,
  JevUsage,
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
  local_unload_timeout_secs: 0,
};

const LOCAL_UNLOAD_OPTIONS: { value: number; label: string }[] = [
  { value: 0, label: "Immediately after dictation" },
  { value: 60, label: "After 1 minute idle" },
  { value: 300, label: "After 5 minutes idle" },
  { value: 900, label: "After 15 minutes idle" },
  { value: -1, label: "Never (keep in memory)" },
];

function formatMb(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

type SectionId =
  | "general"
  | "agents"
  | "machines"
  | "notes"
  | "mail"
  | "assistant"
  | "automation"
  | "dictation"
  | "remote"
  | "app-updates"
  | "keyboard"
  | "diagnostics";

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
    keys: ["default_engine", "default_permission_mode", "max_parallel", "workspace_roots", "engine_defaults", "disabled_agents"],
  },
  {
    id: "agents",
    label: "Agents",
    icon: Bot,
    description: "OpenAI-compatible endpoints and models for the opencode agent.",
    keys: [],
  },
  {
    id: "machines",
    label: "Machines",
    icon: Server,
    description: "Other computers that can run agents: health, folders to scan, parallel limit.",
    keys: [],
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
    id: "mail",
    label: "Mail accounts",
    icon: Mail,
    description: "IMAP and SMTP accounts for the Mail page and the Ask chat.",
    keys: [],
  },
  {
    id: "assistant",
    label: "Front door",
    icon: Bot,
    description: "The Ask chat: Hermes free-model routing and MCP permissions.",
    keys: ["mcp_make_allowlist", "mail_hermes"],
  },
  {
    id: "automation",
    label: "Automation",
    icon: Workflow,
    description: "jev decisions, what happens to idle sessions, and Slack Sweep follow-through.",
    keys: [
      "jev_enabled",
      "auto_end_idle_sessions",
      "auto_end_idle_minutes",
      "idle_nudge_enabled",
      "idle_nudge_minutes",
      "idle_nudge_prompt",
      "idle_nudge_prompt_agy",
      "slack_mark_read_on_done",
      "slack_workspace",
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
    id: "app-updates",
    label: "App updates",
    icon: Smartphone,
    description: "The Android app: what is published and what the phone is running.",
    keys: [],
  },
  {
    id: "keyboard",
    label: "Keyboard",
    icon: KeyboardIcon,
    description: "Every keyboard shortcut, rebindable. Saved in this browser.",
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

function loadStoredSection(): SectionId | null {
  try {
    const v = localStorage.getItem(SECTION_STORAGE_KEY);
    if (v && SECTIONS.some((x) => x.id === v)) return v as SectionId;
  } catch {
    /* storage unavailable */
  }
  return null;
}

const CLI_INFO: Record<string, string> = {
  claude: "Claude Code, the default agent engine.",
  agy: "Antigravity, the alternative agent engine.",
  opencode: "opencode, the agent engine for OpenAI-compatible endpoints.",
  qwen: "Qwen Code, Alibaba's agent engine (its own auth and model config).",
  hc: "Runs and tracks agent sessions.",
  gh: "GitHub CLI for issues and pull requests.",
  slackcli: "Reads and posts Slack messages.",
  obsidian: "Obsidian CLI for vault search.",
  vibexp: "VibeXP team knowledge CLI.",
  tsk: "Task tracker used to dispatch work.",
  jev: "Fast model calls for needs-you detection and triage.",
  himalaya: "Reads and sends email over IMAP and SMTP (version 3 or later).",
};

const ROOT_FORMAT = /^(\/|~\/|~$|[A-Za-z]:[\\/])/;

/** 10080 → "7 days", 120 → "2 hours"; empty under an hour. */
function minutesEquivalent(n: number): string | undefined {
  if (n < 60) return undefined;
  const units: [number, string][] = [[1440, "day"], [60, "hour"]];
  for (const [size, name] of units) {
    if (n >= size) {
      const v = Math.round((n / size) * 10) / 10;
      return `= ${v} ${name}${v === 1 ? "" : "s"}`;
    }
  }
  return undefined;
}

const maskedToken = (t: string) => `••••••${t.slice(-4)}`;

interface SettingsPageProps {
  settings: WorkbenchSettings;
  health?: HealthResponse;
  onSaved: () => void;
}

export function SettingsPage({ settings, health, onSaved }: SettingsPageProps) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const [themeChoice, setThemeChoice] = useThemeChoice();
  const wide = useMediaQuery("(min-width: 1024px)");
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [urlSection, setUrlSection] = useUrlParam("section");
  const [storedSection] = useState(loadStoredSection);
  const [revealToken, setRevealToken] = useState(false);
  const [rootError, setRootError] = useState("");
  const [dictationKeySaved, setDictationKeySaved] = useState(false);
  const [rechecking, setRechecking] = useState(false);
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
  const [dictationStatus, setDictationStatus] = useState<DictationStatusResponse | null>(null);
  const [dictationApiKeyInput, setDictationApiKeyInput] = useState("");
  const [savingDictationKey, setSavingDictationKey] = useState(false);
  const [testingDictation, setTestingDictation] = useState(false);
  const [localBusy, setLocalBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [dictationTestMsg, setDictationTestMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const localModels = dictationStatus?.local_models ?? [];
  // The draft selection, which may not be saved yet; the server lists the default model first.
  const localModel = localModels.find((m) => m.model_id === dictation.local_model) ?? localModels[0] ?? null;
  const localDownloading = localModel?.state === "downloading";
  useEffect(() => {
    if (!localDownloading) return;
    const t = window.setInterval(() => {
      api
        .getDictationStatus()
        .then((s) => {
          setDictationStatus(s);
          if (!s.local_models.some((m) => m.state === "downloading")) qc.invalidateQueries({ queryKey: ["dictation-status"] });
        })
        .catch(() => {});
    }, 1000);
    return () => window.clearInterval(t);
  }, [localDownloading, qc]);

  const patchLocalModel = (local: LocalModelStatus) =>
    setDictationStatus((s) =>
      s
        ? {
            ...s,
            local: s.local.model_id === local.model_id ? local : s.local,
            local_models: s.local_models.map((m) => (m.model_id === local.model_id ? local : m)),
          }
        : s
    );

  const handleLocalDownload = async () => {
    if (!localModel) return;
    setLocalBusy(true);
    setLocalError(null);
    try {
      patchLocalModel(await api.downloadLocalModel(localModel.model_id));
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : "Failed to start download");
    } finally {
      setLocalBusy(false);
    }
  };

  const handleLocalDelete = async () => {
    if (!localModel) return;
    const ok = await confirm({
      title: "Delete local model",
      target: localModel.model_label,
      body: "The model files are removed from ~/.workbench/models. You can download them again later.",
      confirmLabel: "Delete model",
      danger: true,
    });
    if (!ok) return;
    setLocalBusy(true);
    setLocalError(null);
    try {
      patchLocalModel(await api.deleteLocalModel(localModel.model_id));
      qc.invalidateQueries({ queryKey: ["dictation-status"] });
      api.getDictationStatus().then(setDictationStatus).catch(() => {});
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : "Failed to delete model");
    } finally {
      setLocalBusy(false);
    }
  };

  const [jevUsage, setJevUsage] = useState<JevUsage | null>(null);
  useEffect(() => {
    api.jevUsage().then(setJevUsage).catch(() => setJevUsage(null));
    api.getDictationStatus().then(setDictationStatus).catch(() => setDictationStatus(null));
  }, []);

  const resetFromSettings = useCallback((s: WorkbenchSettings) => {
    setForm(s);
    setBaseline(s);
    setMakeAllowlistText((s.mcp_make_allowlist ?? []).join(", "));
  }, []);

  useEffect(() => {
    resetFromSettings(settings);
  }, [settings, resetFromSettings]);

  // The URL is the source of truth; the stored section only fills in when it has none.
  const section: string = urlSection ?? storedSection ?? "general";
  // The daemon token is only fetched while Remote access is open (FR-18).
  const slackWorkspaces = useQuery({
    queryKey: ["slack-workspaces"],
    queryFn: () => api.slackWorkspaces(),
    retry: false,
    staleTime: 60_000,
  });
  const { data: connection } = useQuery({
    queryKey: ["connection-info"],
    queryFn: api.connectionInfo,
    enabled: section === "remote",
  });
  useEffect(() => {
    if (urlSection === null && storedSection && storedSection !== "general") {
      setUrlSection(storedSection, { push: false });
    }
  }, [urlSection, storedSection, setUrlSection]);

  const rememberSection = (id: SectionId) => {
    scrollRef.current?.scrollTo({ top: 0 });
    try {
      localStorage.setItem(SECTION_STORAGE_KEY, id);
    } catch {
      /* storage unavailable */
    }
  };
  const setSection = (id: SectionId) => {
    setUrlSection(id);
    rememberSection(id);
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
    const model = (f: WorkbenchSettings) => f.vault_rag_model ?? "embeddinggemma";
    if (model(form) !== model(baseline)) {
      const ok = await confirm({
        title: "Change embedding model",
        target: model(form),
        body: "Changing the model re-embeds the whole vault, which can take a while.",
        confirmLabel: "Save and re-embed",
      });
      if (!ok) return;
    }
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
        dictationManager.setCachedMode(nextStatus.mode, nextStatus.provider);
        setDictationApiKeyInput("");
      } else {
        api
          .getDictationStatus()
          .then((nextStatus) => {
            setDictationStatus(nextStatus);
            dictationManager.setCachedMode(nextStatus.mode, nextStatus.provider);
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
  }, [token, form, baseline, confirm, dictationApiKeyInput, dictation.provider, qc, onSaved]);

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
  useShortcut(
    "settings.save",
    () => {
      if (dirty && !saving) void handleSave();
    },
    { when: () => !!rootRef.current && rootRef.current.offsetParent !== null },
  );

  const handleSaveDictationKey = async (apiKey: string | null) => {
    if (apiKey === null) {
      const ok = await confirm({
        title: "Remove stored key",
        target: dictation.provider === "openai_compatible" ? "Provider API key" : "Deepgram API key",
        body: "The key is deleted from ~/.workbench/config.toml. An environment variable, if set, keeps working.",
        confirmLabel: "Remove stored key",
        danger: true,
      });
      if (!ok) return;
    }
    setSavingDictationKey(true);
    setDictationTestMsg(null);
    setDictationKeySaved(false);
    try {
      const nextStatus = await api.updateDictationSecret(dictation.provider, apiKey);
      setDictationStatus(nextStatus);
      setDictationApiKeyInput("");
      qc.invalidateQueries({ queryKey: ["dictation-status"] });
      setDictationKeySaved(true);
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
    setDictationKeySaved(false);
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
    if (!trimmed) return;
    if (!ROOT_FORMAT.test(trimmed)) {
      setRootError("Use an absolute path, such as /Users/name/Projects, or one starting with ~/.");
      return;
    }
    if (form.workspace_roots.includes(trimmed)) {
      setRootError("This folder is already listed.");
      return;
    }
    setRootError("");
    setForm((f) => ({ ...f, workspace_roots: [...f.workspace_roots, trimmed] }));
    setNewRoot("");
  };

  const removeRoot = (r: string) =>
    confirm({
      title: "Remove workspace root",
      target: r,
      body: "Projects under it stop being scanned after you save.",
      confirmLabel: "Remove",
      danger: true,
      onConfirm: () => setForm((f) => ({ ...f, workspace_roots: f.workspace_roots.filter((x) => x !== r) })),
    });

  const copyToken = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.info("Token copied");
    } catch {
      toast.error("Clipboard permission denied");
    }
  };

  const recheck = async () => {
    setRechecking(true);
    try {
      // `brew update` first, so outdated tools show up without waiting for the 1h cache.
      qc.setQueryData(["health"], await api.healthRefresh());
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Re-check failed");
      await qc.invalidateQueries({ queryKey: ["health"] });
    } finally {
      setRechecking(false);
    }
  };

  // Tools whose upgrade is running in a dock terminal: health is polled fast until each turns green.
  const [upgrading, setUpgrading] = useState<Record<string, number>>({});
  const upgradingNames = Object.keys(upgrading);
  useEffect(() => {
    if (!upgradingNames.length) return;
    const timer = window.setInterval(() => void qc.invalidateQueries({ queryKey: ["health"] }), 5000);
    return () => window.clearInterval(timer);
  }, [upgradingNames.length, qc]);
  useEffect(() => {
    if (!upgradingNames.length || !health?.tools) return;
    const now = Date.now();
    const still = Object.fromEntries(
      Object.entries(upgrading).filter(([name, started]) => {
        const t = health.tools.find((x) => x.name === name);
        return t && isOutdated(t) && now - started < 10 * 60_000;
      }),
    );
    if (Object.keys(still).length !== upgradingNames.length) setUpgrading(still);
  }, [health, upgrading, upgradingNames.length]);

  const startUpgrade = async (t: CliToolStatus) => {
    const command = upgradeCommand(t);
    if (!command) return;
    try {
      const session = await api.createPtySession({ command: "shell", name: `Update ${t.name}` });
      await api.sendPtyText(session.id, command);
      pinToDock({ kind: "pty", targetId: session.id, title: `Update ${t.name}` });
      setUpgrading((u) => ({ ...u, [t.name]: Date.now() }));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : `Could not start ${command}`);
    }
  };

  const outdatedTools = (health?.tools ?? []).filter(isOutdated);
  const upgradingAll = outdatedTools.some((t) => t.name in upgrading);
  const startUpgradeAll = async () => {
    const command = upgradeAllCommand(outdatedTools);
    if (!command) return;
    try {
      const session = await api.createPtySession({ command: "shell", name: "Update CLIs" });
      await api.sendPtyText(session.id, command);
      pinToDock({ kind: "pty", targetId: session.id, title: "Update CLIs" });
      const now = Date.now();
      setUpgrading((u) => ({ ...u, ...Object.fromEntries(outdatedTools.map((t) => [t.name, now])) }));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : `Could not start ${command}`);
    }
  };

  const current = SECTIONS.find((x) => x.id === section);
  const isOpenAI = dictation.provider === "openai_compatible";
  const isLocal = dictation.provider === "local";
  const effectiveMode: DictationMode = isOpenAI || (isLocal && !localModel?.streaming) ? "batch" : (dictation.mode ?? "streaming");
  const providerKey = dictationStatus?.keys?.[dictation.provider];

  const steppers = (
    key: "auto_end_idle_minutes" | "idle_nudge_minutes",
    fallback: number,
    min: number,
    max: number,
    label: string,
    disabled: boolean
  ) => {
    const v = form[key] ?? fallback;
    return (
      <NumberInput
        label={label}
        value={v}
        min={min}
        max={max}
        unit={`minutes${minutesEquivalent(v) ? ` (${minutesEquivalent(v)})` : ""}`}
        help={`${min} to ${formatNumber(max)}`}
        disabled={disabled}
        onChange={(n) => n !== null && setForm({ ...form, [key]: n })}
      />
    );
  };

  const renderSection = () => {
    switch (section as SectionId) {
      case "general":
        return (
          <>
            <Card title="Appearance" description="How Workbench looks in this browser.">
              <Field label="Theme" help="Saved on this device, applies immediately.">
                <Select
                  value={themeChoice}
                  onChange={(e) => setThemeChoice(e.target.value as ThemeChoice)}
                  className={inputCls}
                >
                  <option value="dark">Dark</option>
                  <option value="light">Light</option>
                  <option value="system">System</option>
                </Select>
              </Field>
              <SaveHint mode="immediate" />
            </Card>

            <Card title="Agent defaults" description="Used when starting a run without picking these explicitly.">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field label="Default engine">
                  <EngineSelect
                    value={form.default_engine}
                    onChange={(v) => setForm({ ...form, default_engine: v })}
                    className={inputCls}
                  />
                </Field>
                <Field label="Default permission mode">
                  <PermissionModeSelect
                    value={form.default_permission_mode}
                    // Names the trigger with its visible value too (axe label-content-name-mismatch).
                    aria-label={`Default permission mode: ${
                      PERMISSION_MODES.find((m) => m.value === form.default_permission_mode)?.label ?? ""
                    }`}
                    onChange={(mode) => setForm({ ...form, default_permission_mode: mode })}
                    className={inputCls}
                  />
                </Field>
                {form.default_permission_mode === "bypass" && (
                  <div className="sm:col-span-2">
                    <Callout tone="warning">
                      Bypass lets agents edit files and run commands without asking. Use it only for projects you
                      trust.
                    </Callout>
                  </div>
                )}
                <NumberInput
                  label="Max parallel runs"
                  value={form.max_parallel}
                  min={1}
                  max={8}
                  help="1 to 8"
                  onChange={(n) => n !== null && setForm({ ...form, max_parallel: n })}
                />
              </div>
              <SaveHint mode="bar" />
            </Card>

            <AgentsEnabledCard form={form} setForm={setForm} />

            <EngineDefaultsCard form={form} setForm={setForm} />

            <Card title="Workspace scan roots" description="Folders searched for git repositories on the Projects page.">
              {form.workspace_roots.length > 0 ? (
                <ul className="space-y-2">
                  {form.workspace_roots.map((r) => (
                    <li
                      key={r}
                      className="flex items-center justify-between gap-2 rounded-lg border border-line bg-surface px-3 py-1 font-mono text-caption text-fg"
                    >
                      <span className="min-w-0 flex-1 truncate" title={r}>
                        {r}
                      </span>
                      <IconButton label={`Remove ${r}`} tone="danger" onClick={() => void removeRoot(r)}>
                        <Trash2 className="h-3.5 w-3.5" aria-hidden />
                      </IconButton>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-caption text-fg-muted">No roots yet.</p>
              )}
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
                <Field
                  label="New scan root"
                  help="An absolute path or one starting with ~/. Projects under it are found on the next scan."
                  error={rootError || null}
                  className="min-w-0 flex-1"
                >
                  <input
                    value={newRoot}
                    onChange={(e) => {
                      setNewRoot(e.target.value);
                      setRootError("");
                    }}
                    onKeyDown={(e) => e.key === "Enter" && addRoot()}
                    className={monoInputCls}
                  />
                </Field>
                <button
                  onClick={addRoot}
                  disabled={!newRoot.trim()}
                  className={`${secondaryBtn} sm:mt-5`}
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden /> Add root
                </button>
              </div>
              <SaveHint mode="bar" />
            </Card>
          </>
        );

      case "agents":
        return (
          <>
            <AgentEndpointsCard />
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
                    className={`rounded-full px-2 py-0.5 text-caption font-medium ${
                      dictationStatus.configured ? "bg-success/15 text-success" : "bg-warning/15 text-warning"
                    }`}
                  >
                    {dictationStatus.configured
                      ? `Ready · ${dictationStatus.mode === "batch" ? "one request" : "streaming"}`
                      : isLocal
                        ? "Model not downloaded"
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
                        model:
                          nextProv === "deepgram"
                            ? "nova-3"
                            : nextProv === "local"
                              ? "parakeet-tdt-0.6b-v3-int8"
                              : "gpt-4o-transcribe",
                        base_url:
                          nextProv === "openai_compatible" ? "https://api.openai.com/v1" : "",
                      });
                      setDictationTestMsg(null);
                    }}
                    className={inputCls}
                  >
                    <option value="deepgram">Deepgram</option>
                    <option value="openai_compatible">OpenAI-compatible (OpenAI / Groq / local Whisper)</option>
                    <option value="local">Local (on this machine)</option>
                  </Select>
                </Field>
                {isLocal && (
                  <Field label="Model" help="TinyASR shows live text and is a small download. Parakeet is more accurate but waits until you stop.">
                    <Select
                      value={localModel?.model_id ?? ""}
                      onChange={(e) => {
                        setDictation({ local_model: e.target.value });
                        setLocalError(null);
                      }}
                      className={inputCls}
                    >
                      {localModels.map((m) => (
                        <option key={m.model_id} value={m.model_id}>
                          {m.model_label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
                {(!isLocal || localModel?.streaming) && (
                <div className="space-y-1">
                  <span className="block text-caption font-medium text-fg">Mode</span>
                  <SegmentedControl
                    label="Mode"
                    value={effectiveMode}
                    disabled={isOpenAI}
                    onChange={(mode) => {
                      setDictation({ mode: mode as DictationMode });
                      setDictationTestMsg(null);
                    }}
                    options={[
                      { value: "streaming", label: "Stream (live)" },
                      { value: "batch", label: "One request" },
                    ]}
                  />
                  <p className="text-caption text-fg-muted">
                    {isOpenAI
                      ? "OpenAI-compatible endpoints only support one request."
                      : effectiveMode === "streaming"
                        ? "Text appears live while you speak."
                        : "Audio is sent once after you stop; often more accurate."}
                  </p>
                </div>
                )}
                {!isLocal && (
                <>
                <Field label="Model">
                  <input
                    type="text"
                    value={dictation.model}
                    onChange={(e) => setDictation({ model: e.target.value })}
                    placeholder={isOpenAI ? "gpt-4o-transcribe" : "nova-3"}
                    className={monoInputCls}
                  />
                </Field>
                <Field label="Language" help="en, multi (code-switching), or an ISO code.">
                  <input
                    type="text"
                    value={dictation.language}
                    onChange={(e) => setDictation({ language: e.target.value })}
                    placeholder="en"
                    className={monoInputCls}
                  />
                </Field>
                </>
                )}
              </div>
              {!isLocal && (
                <Switch
                  checked={dictation.smart_format}
                  onChange={(v) => setDictation({ smart_format: v })}
                  label="Smart formatting"
                  description="Punctuation, capitalization and numbers."
                />
              )}
              <SaveHint mode="bar" />
            </Card>

            {isLocal && (
              <Card
                title="Local model"
                description={
                  effectiveMode === "streaming"
                    ? "Runs on this machine with no cloud calls. English only. Text appears while you speak and is checked again when you stop."
                    : "Runs on this machine with no cloud calls. Audio is transcribed in one request after you stop; the model loads while you speak."
                }
              >
                <div className="flex flex-wrap items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-body font-medium text-fg">
                      {localModel?.model_label ?? "Local model"}
                    </p>
                    <p className="text-caption text-fg-muted" data-testid="local-model-state">
                      {localModel?.state === "not_compiled"
                        ? "Not compiled into this build (rebuild with the local-stt feature)."
                        : localModel?.state === "downloading"
                          ? `Downloading ${Math.round((localModel.progress ?? 0) * 100)}% (${formatMb(localModel.downloaded_bytes)} of ${formatMb(localModel.size_bytes)})`
                          : localModel?.state === "loaded" || localModel?.state === "loading"
                            ? `Downloaded · ${localModel.state === "loaded" ? "loaded in memory" : "loading"}`
                            : localModel?.state === "ready"
                              ? "Downloaded · not loaded"
                              : localModel
                                ? `Not downloaded (${formatMb(localModel.size_bytes)})`
                                : "Checking…"}
                    </p>
                  </div>
                  {localModel && localModel.state === "not_downloaded" && (
                    <button type="button" onClick={handleLocalDownload} disabled={localBusy} className={primaryBtn}>
                      Download
                    </button>
                  )}
                  {localModel && (localModel.state === "ready" || localModel.state === "loaded" || localModel.state === "loading") && (
                    <button type="button" onClick={handleLocalDelete} disabled={localBusy} className={dangerBtn}>
                      Delete
                    </button>
                  )}
                </div>
                {localDownloading && (
                  <div
                    className="h-1.5 w-full overflow-hidden rounded-full bg-surface-raised"
                    role="progressbar"
                    aria-label="Model download progress"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round((localModel?.progress ?? 0) * 100)}
                  >
                    <div
                      className="h-full bg-accent transition-[width]"
                      style={{ width: `${Math.round((localModel?.progress ?? 0) * 100)}%` }}
                    />
                  </div>
                )}
                {(localError || localModel?.error) && (
                  <p className="text-caption text-danger">{localError ?? localModel?.error}</p>
                )}
                <Field label="Unload model" help="How long the model stays in memory after dictation (Parakeet about 1 GB, TinyASR about 120 MB).">
                  <Select
                    value={String(dictation.local_unload_timeout_secs ?? -1)}
                    onChange={(e) => setDictation({ local_unload_timeout_secs: Number(e.target.value) })}
                    className={inputCls}
                  >
                    {LOCAL_UNLOAD_OPTIONS.map((o) => (
                      <option key={o.value} value={String(o.value)}>
                        {o.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <SaveHint mode="bar" />
              </Card>
            )}

            {!isLocal && (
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
                  className={`min-w-0 flex-1 ${monoInputCls}`}
                />
                <button
                  type="button"
                  onClick={() => handleSaveDictationKey(dictationApiKeyInput.trim())}
                  disabled={savingDictationKey || !dictationApiKeyInput.trim()}
                  className={primaryBtn}
                >
                  Save key
                </button>
                {providerKey?.source === "config" && (
                  <button
                    type="button"
                    onClick={() => handleSaveDictationKey(null)}
                    disabled={savingDictationKey}
                    className={dangerBtn}
                  >
                    Remove stored key
                  </button>
                )}
                <button type="button" onClick={handleTestDictation} disabled={testingDictation} className={secondaryBtn}>
                  {testingDictation && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
                  Test connection
                </button>
              </div>
              {dictationTestMsg && (
                <p className={`text-caption ${dictationTestMsg.ok ? "text-success" : "text-danger"}`}>
                  {dictationTestMsg.text}
                </p>
              )}
              <SaveHint mode="immediate" saved={dictationKeySaved} />
            </Card>
            )}

            {!isLocal && (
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
                <Field
                  label="Keyterms / vocabulary hints"
                  help="Used by every provider: sent as hints to cloud models, and used to correct the local model's output. Press Enter or comma to add. Phrases with spaces are fine."
                  className="sm:col-span-2"
                >
                  <TagInput
                    value={dictation.keyterms}
                    onChange={(keyterms) => setDictation({ keyterms })}
                    placeholder="Type a term, e.g. Workbench"
                    max={50}
                    mono
                  />
                </Field>
              </div>
              <SaveHint mode="bar" />
            </Card>
            )}
          </>
        );

      case "notes":
        return (
          <>
            <Card title="Paths">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field label="Obsidian vault path" className="sm:col-span-2">
                  <input
                    value={form.obsidian_vault_path}
                    title={form.obsidian_vault_path}
                    onChange={(e) => setForm({ ...form, obsidian_vault_path: e.target.value })}
                    placeholder="/Users/you/Documents/Vault"
                    className={monoInputCls}
                  />
                </Field>
                <Field label="Meeting Manager export folder" className="sm:col-span-2">
                  <input
                    value={form.meeting_manager_folder}
                    title={form.meeting_manager_folder}
                    onChange={(e) => setForm({ ...form, meeting_manager_folder: e.target.value })}
                    placeholder="/Users/you/Documents/Vault/Meetings"
                    className={monoInputCls}
                  />
                </Field>
                <Field label="Quick Notes export folder" help="Relative to the vault." className="sm:col-span-2">
                  <input
                    value={form.quick_notes_obsidian_inbox ?? "Inbox"}
                    onChange={(e) => setForm({ ...form, quick_notes_obsidian_inbox: e.target.value })}
                    placeholder="Inbox"
                    className={monoInputCls}
                  />
                </Field>
              </div>
              <SaveHint mode="bar" />
            </Card>
            <VaultRagSettingsCard form={form} setForm={setForm} />
          </>
        );

      case "mail":
        return <MailAccountsCard />;

      case "assistant":
        return (
          <>
            <Card
              title="MCP make allowlist"
              description="Make targets the Ask chat may run without confirmation. Other targets need Approve first."
            >
              <Field label="Make targets" help="Comma separated.">
                <input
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
              </Field>
              <SaveHint mode="bar" />
            </Card>
            <Card
              title="Email in the front door"
              description="The Claude engine can always read, organise and send your email. Hermes needs this switch."
            >
              <Switch
                label="Let the Hermes front door use your email"
                checked={form.mail_hermes ?? false}
                onChange={(v) => setForm({ ...form, mail_hermes: v })}
              />
              <Callout tone="warning">
                Hermes models run in the cloud, so the emails it reads leave this machine when this is on.
                Sending still needs your confirmation.
              </Callout>
              <SaveHint mode="bar" />
            </Card>
            <HermesSettingsCard />
          </>
        );

      case "automation":
        return (
          <>
            <Card
              title="jev decisions"
              description="jev is a fast model CLI Workbench calls for needs-you detection, stuck runs, risk scores and triage hints."
            >
              <Switch
                checked={form.jev_enabled ?? true}
                onChange={(v) => setForm({ ...form, jev_enabled: v })}
                label="Use jev"
                description="Off falls back to plain heuristics."
              />
              <SaveHint mode="bar" />
              {jevUsage && (
                <div className="space-y-2 border-t border-line pt-3 text-caption">
                  {!jevUsage.available && (
                    <p className="text-warning">jev is not on PATH: every feature falls back to its plain heuristic.</p>
                  )}
                  <p className="text-fg-muted">
                    Last 24h: <span className="text-fg">{formatNumber(jevUsage.calls_24h)}</span> calls,{" "}
                    <span className="text-fg">{formatNumber(jevUsage.cached_24h)}</span> from cache,{" "}
                    <span className={jevUsage.errors_24h ? "text-danger" : "text-fg"}>
                      {formatNumber(jevUsage.errors_24h)}
                    </span>{" "}
                    errors, <span className="text-fg">{formatNumber(jevUsage.tokens_24h)}</span> tokens
                    {jevUsage.cost_usd_24h > 0 && <>, ~${jevUsage.cost_usd_24h.toFixed(3)}</>}
                  </p>
                  {jevUsage.last_error && (
                    <p className="break-all font-mono text-caption text-danger">
                      Last error: {jevUsage.last_error.error}
                    </p>
                  )}
                  {jevUsage.by_purpose.length > 0 && (
                    <div className="space-y-1">
                      <h4 className="text-caption font-medium text-fg">Breakdown by purpose</h4>
                      <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
                        {jevUsage.by_purpose.map((p) => (
                          <li
                            key={p.purpose}
                            className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 font-mono text-caption"
                          >
                            <span className="text-fg">{p.purpose}</span>
                            <span className="text-fg-muted">
                              {formatNumber(p.calls)} calls · {formatNumber(p.cached)} cached
                              {p.errors ? ` · ${formatNumber(p.errors)} err` : ""}
                              {p.avg_latency_ms != null ? ` · ${formatNumber(p.avg_latency_ms)}ms` : ""}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </Card>

            <Card title="Idle sessions">
              <Switch
                checked={form.auto_end_idle_sessions ?? true}
                onChange={(v) => setForm({ ...form, auto_end_idle_sessions: v })}
                label="Auto-end finished sessions"
                description="End idle sessions when jev judges their work finished."
              />
              {steppers(
                "auto_end_idle_minutes",
                120,
                5,
                10080,
                "Idle time before checking",
                !(form.auto_end_idle_sessions ?? true)
              )}
              <div className="border-t border-line" />
              <Switch
                checked={form.idle_nudge_enabled ?? true}
                onChange={(v) => setForm({ ...form, idle_nudge_enabled: v })}
                label="Nudge idle sessions"
                description="Claude and Antigravity sessions (not Frontdoor, coordinator or proxy) that are not finished or waiting on you; at most 3 in a row until you write to it."
              />
              {steppers(
                "idle_nudge_minutes",
                5,
                1,
                1440,
                "Idle time before nudging",
                !(form.idle_nudge_enabled ?? true)
              )}
              {form.idle_nudge_prompt !== undefined && (
                <Field label="Nudge message (Claude)">
                  <textarea
                    rows={5}
                    value={form.idle_nudge_prompt}
                    disabled={!(form.idle_nudge_enabled ?? true)}
                    onChange={(e) => setForm({ ...form, idle_nudge_prompt: e.target.value })}
                    className={`${inputCls} py-2`}
                  />
                </Field>
              )}
              {form.idle_nudge_prompt_agy !== undefined && (
                <Field label="Nudge message (Antigravity)">
                  <textarea
                    rows={5}
                    value={form.idle_nudge_prompt_agy}
                    disabled={!(form.idle_nudge_enabled ?? true)}
                    onChange={(e) => setForm({ ...form, idle_nudge_prompt_agy: e.target.value })}
                    className={`${inputCls} py-2`}
                  />
                </Field>
              )}
              <SaveHint mode="bar" />
            </Card>

            <Card title="Slack Sweep">
              <Switch
                checked={form.slack_mark_read_on_done ?? true}
                onChange={(v) => setForm({ ...form, slack_mark_read_on_done: v })}
                label="Mark done also marks read in Slack"
                description="Marking a sweep item done clears its unread badge in Slack. A newer read position is never moved back."
              />
              <SaveHint mode="bar" />
            </Card>

            <Card
              title="Slack workspace"
              description="Which stored slackcli workspace Workbench uses. Switching refreshes the channel directory."
            >
              <Field label="Workspace">
                <select
                  value={form.slack_workspace ?? ""}
                  onChange={(e) => setForm({ ...form, slack_workspace: e.target.value })}
                  className={inputCls}
                >
                  <option value="">slackcli default</option>
                  {(slackWorkspaces.data ?? []).map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name || w.id}
                      {w.is_default ? " (default)" : ""} · {w.auth_type}
                    </option>
                  ))}
                  {form.slack_workspace && !(slackWorkspaces.data ?? []).some((w) => w.id === form.slack_workspace) && (
                    <option value={form.slack_workspace}>{form.slack_workspace}</option>
                  )}
                </select>
              </Field>
              {slackWorkspaces.isError && (
                <p className="text-caption text-fg-muted">Couldn't list workspaces. Check that slackcli is installed and signed in.</p>
              )}
              <SaveHint mode="bar" />
            </Card>
          </>
        );

      case "remote": {
        const daemonToken = connection?.token;
        return (
          <>
            <Card
              title="Daemon token"
              description={
                <>
                  The bearer token the daemon requires from other devices. It lives in{" "}
                  <code className="text-fg">~/.workbench/config.toml</code>.
                </>
              }
            >
              {connection && !connection.auth_required ? (
                <p className="text-body text-fg-muted">No token is configured: the daemon is local-only.</p>
              ) : daemonToken ? (
                <div className="flex flex-wrap items-center gap-2">
                  <code className="min-w-0 flex-1 break-all rounded-lg border border-line bg-surface px-3 py-2 font-mono text-caption text-fg">
                    {revealToken ? daemonToken : maskedToken(daemonToken)}
                  </code>
                  <button
                    type="button"
                    aria-pressed={revealToken}
                    onClick={() => setRevealToken((v) => !v)}
                    className={secondaryBtn}
                  >
                    {revealToken ? <EyeOff className="h-3.5 w-3.5" aria-hidden /> : <Eye className="h-3.5 w-3.5" aria-hidden />}
                    {revealToken ? "Hide" : "Reveal"}
                  </button>
                  <button type="button" onClick={() => void copyToken(daemonToken)} className={secondaryBtn}>
                    <Copy className="h-3.5 w-3.5" aria-hidden /> Copy
                  </button>
                </div>
              ) : (
                <p className="text-body text-fg-muted">Loading…</p>
              )}
            </Card>
            <Card
              title="Token used by this browser"
              description="Only needed when the daemon runs with --host 0.0.0.0. Stored in this browser only."
            >
              <Field label="Bearer token">
                <input
                  type="password"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="wb_..."
                  className={monoInputCls}
                />
              </Field>
              <SaveHint mode="bar" />
            </Card>
          </>
        );
      }

      case "machines":
        return <MachinesCard />;

      case "app-updates":
        return <AndroidUpdatesCard />;

      case "keyboard":
        return <KeyboardSettings />;
      case "diagnostics":
        return (
          <Card
            title="Local CLI tools"
            description="Command-line tools Workbench shells out to."
            actions={
              <div className="flex flex-wrap items-center gap-2">
                {outdatedTools.length >= 2 && (
                  <button
                    type="button"
                    onClick={() => void startUpgradeAll()}
                    disabled={upgradingAll}
                    title={`Run ${upgradeAllCommand(outdatedTools)} in a dock terminal`}
                    className={`${secondaryBtn} whitespace-nowrap`}
                  >
                    {upgradingAll ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                    ) : (
                      <ArrowUpCircle className="h-3.5 w-3.5" aria-hidden />
                    )}
                    {upgradingAll ? "Updating…" : `Update all (${outdatedTools.length})`}
                  </button>
                )}
                <button type="button" onClick={() => void recheck()} disabled={rechecking} className={secondaryBtn}>
                  {rechecking ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden />
                  )}
                  Re-check
                </button>
              </div>
            }
          >
            {health?.tools ? (
              <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
                {health.tools.map((t) => {
                  const version = cliVersion(t.version);
                  const outdated = isOutdated(t);
                  const command = upgradeCommand(t);
                  const busy = t.name in upgrading;
                  return (
                    <li key={t.name} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-caption">
                      <div className="flex min-w-0 items-center gap-2.5">
                        {outdated ? (
                          <ArrowUpCircle className="h-4 w-4 shrink-0 text-warning" aria-hidden />
                        ) : t.available ? (
                          <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-hidden />
                        ) : (
                          <XCircle className="h-4 w-4 shrink-0 text-danger" aria-hidden />
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className={`font-mono font-semibold ${t.available ? "text-fg" : "text-danger"}`}>
                              {t.name}
                            </span>
                            {outdated ? (
                              <span className="font-mono text-warning">
                                {version || t.brew?.installed_version} → {t.brew?.latest_version}
                              </span>
                            ) : t.available ? (
                              version && <span className="font-mono text-fg-muted">{version}</span>
                            ) : t.reason ? (
                              <span className="text-fg-muted">{t.reason}</span>
                            ) : (
                              <span className="text-danger">Missing</span>
                            )}
                            {t.brew?.pinned && t.brew.latest_version && (
                              <span className="text-fg-muted">pinned · {t.brew.latest_version} available</span>
                            )}
                          </div>
                          {CLI_INFO[t.name] && <p className="text-fg-muted">{CLI_INFO[t.name]}</p>}
                        </div>
                      </div>
                      <span
                        className={`min-w-0 max-w-full break-all font-mono md:truncate ${t.available ? "text-fg-muted" : "text-danger"}`}
                        title={t.path || "not found"}
                      >
                        {t.path || "not found"}
                      </span>
                      {command && (
                        <button
                          type="button"
                          onClick={() => void startUpgrade(t)}
                          disabled={busy}
                          title={`Run ${command} in a dock terminal`}
                          aria-label={`Update ${t.name}: ${command}`}
                          className={`${secondaryBtn} shrink-0 whitespace-nowrap`}
                        >
                          {busy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                          ) : (
                            <ArrowUpCircle className="h-3.5 w-3.5" aria-hidden />
                          )}
                          {busy ? "Updating…" : "Update"}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-caption text-fg-muted">Health data unavailable.</p>
            )}
            {health?.slackcli && (
              <p
                className={`text-caption ${
                  slackcliSummary(health.slackcli).tone === "danger"
                    ? "text-danger"
                    : slackcliSummary(health.slackcli).tone === "warning"
                      ? "text-warning"
                      : "text-fg-muted"
                }`}
              >
                <span className="font-mono font-semibold">slackcli</span> · {slackcliSummary(health.slackcli).text}
              </p>
            )}
          </Card>
        );
    }
  };

  const showBar = dirty || saving || savedFlash || !!errorMsg;

  const navContent = wide ? (
    <ul className="flex flex-col gap-1">
      {SECTIONS.map((s) => {
        const active = s.id === section;
        const Icon = s.icon;
        return (
          <li key={s.id}>
            <AppLink
              tab="settings"
              params={{ section: s.id }}
              onClick={() => rememberSection(s.id)}
              aria-current={active ? "page" : undefined}
              className={`hit-target flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-2.5 text-left text-body transition-colors ${
                active ? "bg-line font-medium text-fg" : "text-fg-muted hover:bg-raised hover:text-fg"
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span className="flex-1">{s.label}</span>
              {sectionDirty(s) && <span className="h-1.5 w-1.5 rounded-full bg-warning" aria-label="unsaved changes" />}
            </AppLink>
          </li>
        );
      })}
    </ul>
  ) : (
    <Select
      value={current ? current.id : ""}
      onChange={(e) => setSection(e.target.value as SectionId)}
      aria-label={`Settings section: ${current ? `${current.label}${sectionDirty(current) ? " ● unsaved" : ""}` : ""}`}
      className={inputCls}
    >
      {SECTIONS.map((s) => (
        <option key={s.id} value={s.id}>
          {s.label}
          {sectionDirty(s) ? " ● unsaved" : ""}
        </option>
      ))}
    </Select>
  );

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col lg:flex-row">
      <nav
        aria-label="Settings sections"
        className="shrink-0 border-b border-line p-3 lg:w-56 lg:overflow-y-auto lg:border-b-0 lg:border-r"
      >
        {navContent}
      </nav>

      <div ref={scrollRef} className="relative min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-6xl space-y-4 p-3 sm:p-4 md:p-6">
          <PageHeader title="Settings" />
          {current ? (
            <>
              <header>
                <h2 className="text-heading font-semibold text-fg">{current.label}</h2>
                <p className="text-caption text-fg-muted">{current.description}</p>
              </header>
              <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2 [&>*]:min-w-0">{renderSection()}</div>
            </>
          ) : (
            <EmptyState
              title="Settings section not found"
              body={
                <>
                  There is no section called <code className="font-mono text-fg">{section}</code>.
                </>
              }
              action={
                <AppLink
                  tab="settings"
                  params={{ section: "general" }}
                  className="control inline-flex items-center rounded-lg border border-line px-3 text-body text-accent hover:bg-line"
                >
                  Go to General
                </AppLink>
              }
            />
          )}
        </div>

        {/* Save bar: appears only when there is something to save, always in reach. */}
        {showBar && (
          <div className="sticky bottom-0 z-10 border-t border-line bg-surface/95 backdrop-blur">
            <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2 px-3 py-2.5 sm:px-4 md:px-6">
              <div className="flex min-w-0 flex-1 items-center gap-2 text-caption">
                {errorMsg ? (
                  <>
                    <AlertCircle className="h-4 w-4 shrink-0 text-danger" aria-hidden />
                    <span className="min-w-0 break-words text-danger">{errorMsg}</span>
                  </>
                ) : dirty ? (
                  <>
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" />
                    <span className="text-fg">Unsaved changes</span>
                    <kbd className="hidden rounded border border-line px-1 font-sans text-hint text-fg-muted sm:inline">
                      ⌘S
                    </kbd>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-hidden />
                    <span className="text-success">Settings saved</span>
                  </>
                )}
              </div>
              {dirty && (
                <>
                  <button onClick={handleDiscard} disabled={saving} className={secondaryBtn}>
                    <Undo2 className="h-3.5 w-3.5" aria-hidden /> Discard
                  </button>
                  <button onClick={() => void handleSave()} disabled={saving} className={primaryBtn}>
                    {saving ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                    ) : (
                      <Save className="h-3.5 w-3.5" aria-hidden />
                    )}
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
