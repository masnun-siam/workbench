import type {
  HostRecord,
  HostHealth,
  HostScanResult,
  ProjectTransfer,
  TransferMode,
  TransferPreview,
  SlackSweepResp,
  AttentionSnapshot,
  GlobalSearchResult,
  PulseSnapshot,
  ScheduledRoutine,
  EndDonePreviewItem,
  EndDoneResult,
  FlowContext,
  Confirmation,
  McpCall,
  FrontdoorAttachment,
  MentionFile,
  FrontdoorEngine,
  FrontdoorModel,
  HermesConfigUpdate,
  HermesCustomUpdate,
  HermesMemory,
  HermesSkillEntry,
  HermesStatus,
  CoordinatorGate,
  CoordinatorIssueAction,
  CoordinatorRunSummary,
  CoordinatorSettingsPatch,
  CoordinatorProxyView,
  RunProxyView,
  ProxyAttachment,
  CoordinatorTerminal,
  CreateCoordinatorRequest,
  CreateCoordinatorResponse,
  MakeJob,
  MakeSource,
  MakeTarget,
  DocCommentRecord,
  AgentEndpoint,
  AgentHealthReport,
  AgentInfo,
  EngineModelsResponse,
  Engine,
  GitHubIssue,
  GitHubIssueDetail,
  GitHubPr,
  GitDiffResult,
  GitOpRequest,
  GitOpResult,
  GitOverview,
  GitStatusInfo,
  HealthResponse,
  JevUsage,
  AgentsUsageSnapshot,
  CommentKind,
  PrPriority,
  SlackPrecheckResult,
  JevRouteResult,
  SkillSuggestion,
  IssueReadiness,
  MakeDiagnosis,
  MeetingInsights,
  TskSuggestion,
  NoteEntry,
  ResolvedNote,
  PermissionMode,
  PinnedAction,
  PrDetailResponse,
  ProjectRecord,
  ProjectCleanupConfig,
  MaintenancePreview,
  BranchSyncOutcome,
  BackmergeResult,
  ProjectEpicSummary,
  ProjectGitActionResult,
  ProjectSummaryResponse,
  CleanupPreviewResponse,
  CleanupRunReq,
  CleanupRunResult,
  PtySessionInfo,
  RunEventRecord,
  RunRecord,
  QuestionHint,
  BlubirdPluginStatus,
  SkillInfo,
  SkillSummary,
  SlackDirectory,
  SlackSearchResult,
  SlackSendLog,
  MailTemplate,
  MailTemplateInput,
  MailAccountInput,
  MailAccountsResp,
  MailCheck,
  MailConfig,
  MailSendLog,
  SendMailRequest,
  SlackScheduledSend,
  SlackConversation,
  SlackMessageHit,
  SlackSavedItem,
  SlackTranscript,
  SlackCanvas,
  SlackCanvasContent,
  SlackWorkspace,
  SlackTemplate,
  SlackTemplateRules,
  TskReminder,
  TskTask,
  VibexpStatus,
  VibexpList,
  VibexpScope,
  VibexpKind,
  VaultRagStatus,
  AndroidStatus,
  WorkbenchSettings,
  DictationMode,
  DictationProviderId,
  DictationStatusResponse,
  LocalModelStatus,
  LocalWarmResponse,
  QuickNote,
  QuickNoteColor,
  QuickNoteContext,
  QuickNoteView,
  QuickNotesMeta,
  ExportObsidianResult,
  UploadedQuickNoteAsset,
  ConnectionInfo,
  NotesTreeEnvelope,
} from "./types";

const TOKEN_STORAGE_KEY = "workbench_bearer_token";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function getStoredToken(): string {
  return localStorage.getItem(TOKEN_STORAGE_KEY) || "";
}

export function setStoredToken(token: string) {
  if (token.trim()) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token.trim());
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

export function bootstrapTokenFromUrl() {
  if (typeof window === "undefined") return;
  const sp = new URLSearchParams(window.location.search);
  const token = sp.get("token");
  if (token && token.trim()) {
    setStoredToken(token.trim());
    sp.delete("token");
    const nextSearch = sp.toString();
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
    window.history.replaceState({}, "", nextUrl);
  }
}

/** Like `req`, but also returns the response headers (for `X-Result-Truncated`). */
async function reqWithMeta<T>(path: string, init?: RequestInit): Promise<{ data: T; headers: Headers }> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (init?.body && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetch(path, { ...init, headers });
  if (!res.ok) {
    const errText = await res.text();
    let msg = `Request failed (${res.status})`;
    try {
      const parsed = JSON.parse(errText);
      if (parsed.error) msg = parsed.error;
    } catch {
      if (errText) msg = errText;
    }
    throw new ApiError(res.status, msg);
  }
  const text = await res.text();
  return { data: (text ? JSON.parse(text) : {}) as T, headers: res.headers };
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  return (await reqWithMeta<T>(path, init)).data;
}

export function withAuthQuery(url: string): string {
  const token = getStoredToken();
  if (!token) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}token=${encodeURIComponent(token)}`;
}

function pulseQuery(scope: "pinned" | "all", projectId?: string | null): string {
  const qs = new URLSearchParams({ scope });
  if (projectId) qs.set("project_id", projectId);
  return qs.toString();
}

/** Checks a typed token against `/api/health` without storing it (Unlock screen). */
export async function verifyToken(token: string): Promise<"ok" | "rejected" | "unreachable"> {
  try {
    const res = await fetch("/api/health", { headers: { Authorization: `Bearer ${token.trim()}` } });
    if (res.status === 401 || res.status === 403) return "rejected";
    return res.ok ? "ok" : "unreachable";
  } catch {
    return "unreachable";
  }
}

const coordinatorRunUrl = (repoDir: string, id: string) =>
  `/api/coordinator-runs/${encodeURIComponent(repoDir)}/${encodeURIComponent(id)}`;

export const api = {
  health: () => req<HealthResponse>("/api/health"),
  /** Runs `brew update` on the server first, so the outdated check is fresh (Settings › Re-check). */
  healthRefresh: () => req<HealthResponse>("/api/health?refresh=1"),
  verifyToken,
  connectionInfo: () => req<ConnectionInfo>("/api/connection-info"),
  getSettings: () => req<WorkbenchSettings>("/api/settings"),
  jevUsage: () => req<JevUsage>("/api/jev/usage"),
  listAgents: (all = false) => req<AgentInfo[]>(`/api/agents${all ? "?all=1" : ""}`),
  engineModels: (engine: string, refresh = false) =>
    req<EngineModelsResponse>(`/api/engines/${encodeURIComponent(engine)}/models${refresh ? "?refresh=1" : ""}`),
  agentHealth: (engine?: string, model?: string) => {
    const params = new URLSearchParams();
    if (engine) params.set("engine", engine);
    if (model) params.set("model", model);
    const qs = params.toString();
    return req<AgentHealthReport>(`/api/agents/health${qs ? `?${qs}` : ""}`);
  },
  listAgentEndpoints: () => req<AgentEndpoint[]>("/api/agent-endpoints"),
  createAgentEndpoint: (body: { name: string; id?: string; base_url: string; models: string[]; api_key?: string }) =>
    req<AgentEndpoint>("/api/agent-endpoints", { method: "POST", body: JSON.stringify(body) }),
  /** `api_key`: omit to keep the stored key, "" to remove it. */
  updateAgentEndpoint: (
    id: string,
    body: Partial<{ name: string; base_url: string; models: string[]; api_key: string }>
  ) =>
    req<AgentEndpoint>(`/api/agent-endpoints/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteAgentEndpoint: (id: string) =>
    req<{ deleted: boolean }>(`/api/agent-endpoints/${encodeURIComponent(id)}`, { method: "DELETE" }),
  agentsUsage: (refresh = false) =>
    req<AgentsUsageSnapshot>(`/api/agents/usage${refresh ? "?refresh=1" : ""}`),
  prTriage: (id: string, prs: unknown[]) =>
    req<Record<string, PrPriority>>(`/api/projects/${encodeURIComponent(id)}/prs/triage`, {
      method: "POST",
      body: JSON.stringify({ prs }),
    }),
  prCommentKinds: (id: string, prNumber: number, comments: { id: string; author: string; body: string; context: string }[]) =>
    req<Record<string, CommentKind>>(`/api/projects/${encodeURIComponent(id)}/prs/${prNumber}/comment-kinds`, {
      method: "POST",
      body: JSON.stringify({ comments }),
    }),
  prSuggestAgent: (id: string, prNumber: number, body: unknown) =>
    req<CommentKind | null>(`/api/projects/${encodeURIComponent(id)}/prs/${prNumber}/suggest-agent`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  slackTriage: (items: { id: string; text: string; channel: string; user: string }[]) =>
    req<Record<string, number>>("/api/slack/triage", { method: "POST", body: JSON.stringify({ items }) }),
  slackPrecheck: (body: { channel: string; text: string }) =>
    req<SlackPrecheckResult>("/api/slack/precheck", { method: "POST", body: JSON.stringify(body) }),
  jevRoute: (query: string, options: { id: string; label: string; description?: string }[]) =>
    req<JevRouteResult>("/api/jev/route", { method: "POST", body: JSON.stringify({ query, options }) }),
  suggestSkills: (text: string, projectId?: string | null) =>
    req<{ suggestions: SkillSuggestion[] }>("/api/skills/suggest", {
      method: "POST",
      body: JSON.stringify({ text, project_id: projectId || undefined }),
    }),
  vibexpDupeCheck: (body: { team: string; project?: string | null; text: string; kind?: string }) =>
    req<{ candidates: Record<string, unknown>[]; jev: boolean }>("/api/vibexp/dupe-check", {
      method: "POST",
      body: JSON.stringify({ ...body, project: body.project || undefined }),
    }),
  androidStatus: () => req<AndroidStatus>("/api/android/status"),
  vaultRagStatus: () => req<VaultRagStatus>("/api/vault-rag/status"),
  vaultRagReindex: () => req<{ ok: boolean }>("/api/vault-rag/reindex", { method: "POST" }),
  updateSettings: (body: WorkbenchSettings) =>
    req<WorkbenchSettings>("/api/settings", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  getDictationStatus: () => req<DictationStatusResponse>("/api/dictate/status"),
  updateDictationSecret: (provider: DictationProviderId, api_key: string | null) =>
    req<DictationStatusResponse>("/api/dictate/secrets", {
      method: "PUT",
      body: JSON.stringify({ provider, api_key }),
    }),
  testDictation: (body?: {
    provider?: DictationProviderId;
    mode?: DictationMode;
    model?: string;
    base_url?: string;
    language?: string;
    smart_format?: boolean;
    keyterms?: string[];
    api_key?: string;
  }) =>
    req<{ ok: boolean; message?: string; error?: string }>("/api/dictate/test", {
      method: "POST",
      body: JSON.stringify(body ?? {}),
    }),
  /** Local provider: start loading the model for a session. No-op (null session) for other providers. */
  warmLocalDictation: () =>
    req<LocalWarmResponse>("/api/dictate/local/warm", { method: "POST" }),
  releaseLocalDictation: (session_id: string) =>
    req<LocalModelStatus>("/api/dictate/local/release", {
      method: "POST",
      body: JSON.stringify({ session_id }),
    }),
  getLocalModelStatus: () => req<LocalModelStatus>("/api/dictate/local/model"),
  downloadLocalModel: (model: string) =>
    req<LocalModelStatus>(`/api/dictate/local/model/download?model=${encodeURIComponent(model)}`, { method: "POST" }),
  deleteLocalModel: (model: string) =>
    req<LocalModelStatus>(`/api/dictate/local/model?model=${encodeURIComponent(model)}`, { method: "DELETE" }),
  transcribeDictation: async (
    wav: ArrayBuffer,
    signal?: AbortSignal,
    localSessionId?: string
  ): Promise<{ text: string; provider: string; model: string }> => {
    const token = getStoredToken();
    const headers: Record<string, string> = {
      "Content-Type": "audio/wav",
    };
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
    if (localSessionId) {
      headers["X-Dictation-Session"] = localSessionId;
    }
    const res = await fetch("/api/dictate/transcribe", {
      method: "POST",
      headers,
      body: wav,
      signal,
    });
    if (!res.ok) {
      const errText = await res.text();
      let msg = `Transcription failed (${res.status})`;
      try {
        const parsed = JSON.parse(errText);
        if (parsed.error) msg = parsed.error;
      } catch {
        if (errText) msg = errText;
      }
      throw new ApiError(res.status, msg);
    }
    return (await res.json()) as { text: string; provider: string; model: string };
  },

  frontdoorListChats: (limit = 100) =>
    req<RunRecord[]>(`/api/frontdoor/chats?limit=${limit}`),
  frontdoorCreateChat: (body: {
    message: string;
    engine?: FrontdoorEngine;
    model?: FrontdoorModel;
    context?: Record<string, unknown>;
    attachments?: FrontdoorAttachment[];
  }) =>
    req<{ chat: RunRecord }>("/api/frontdoor/chats", { method: "POST", body: JSON.stringify(body) }),
  frontdoorSend: (
    id: string,
    body: {
      message: string;
      engine?: FrontdoorEngine;
      model?: FrontdoorModel;
      context?: Record<string, unknown>;
      attachments?: FrontdoorAttachment[];
    }
  ) =>
    req<{ ok: boolean }>(`/api/frontdoor/chats/${encodeURIComponent(id)}/messages`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  /** `@frontdoor` from an agent input: goes to the run's linked front-door chat (or a new one). */
  frontdoorMention: (body: {
    message: string;
    run_id?: string;
    project_id?: string | null;
    files?: string[];
    engine?: FrontdoorEngine;
    model?: FrontdoorModel;
  }) =>
    req<{ chat: RunRecord; created: boolean }>("/api/frontdoor/mention", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  /** `@` menu file and folder suggestions from a run's folder, else a project's. */
  mentionFiles: (scope: { run_id?: string; project_id?: string | null }, q: string, signal?: AbortSignal) => {
    const sp = new URLSearchParams({ q });
    if (scope.run_id) sp.set("run_id", scope.run_id);
    if (scope.project_id) sp.set("project_id", scope.project_id);
    return req<{ root: string | null; host_name?: string | null; files: MentionFile[] }>(`/api/mentions/files?${sp}`, { signal });
  },
  frontdoorCancel: (id: string) =>
    req<unknown>(`/api/frontdoor/chats/${encodeURIComponent(id)}/cancel`, { method: "POST" }),
  frontdoorRetryWithClaude: (
    id: string,
    body?: { model?: FrontdoorModel; message?: string; context?: Record<string, unknown> }
  ) =>
    req<{ chat: RunRecord }>(`/api/frontdoor/chats/${encodeURIComponent(id)}/retry-claude`, {
      method: "POST",
      body: JSON.stringify(body ?? {}),
    }),
  frontdoorHandoff: (
    id: string,
    body: {
      project_id?: string;
      repo_path?: string;
      engine?: string;
      permission_mode?: string;
      title?: string;
      extra_instructions?: string;
      launch?: boolean;
    }
  ) =>
    req<{ title?: string; prompt?: string; run?: RunRecord }>(
      `/api/frontdoor/chats/${encodeURIComponent(id)}/handoff`,
      { method: "POST", body: JSON.stringify(body) }
    ),
  frontdoorUploadAsset: async (file: File | Blob): Promise<FrontdoorAttachment> => {
    const token = getStoredToken();
    const filename = file instanceof File && file.name ? file.name : "pasted-image.png";
    const sp = new URLSearchParams({ filename });
    const headers: Record<string, string> = {
      "Content-Type": file.type || "image/png",
      "X-Filename": filename,
    };
    if (token) headers["Authorization"] = `Bearer ${token}`;
    const res = await fetch(`/api/frontdoor/assets?${sp}`, {
      method: "POST",
      headers,
      body: file,
    });
    if (!res.ok) {
      const errText = await res.text();
      let msg = `Upload failed (${res.status})`;
      try {
        const parsed = JSON.parse(errText);
        if (parsed.error) msg = parsed.error;
      } catch {
        if (errText) msg = errText;
      }
      throw new ApiError(res.status, msg);
    }
    return (await res.json()) as FrontdoorAttachment;
  },
  frontdoorDelete: (id: string) =>
    req<unknown>(`/api/frontdoor/chats/${encodeURIComponent(id)}`, { method: "DELETE" }),
  hermesStatus: () => req<HermesStatus>("/api/frontdoor/hermes/status"),
  hermesSync: () => req<HermesStatus>("/api/frontdoor/hermes/sync", { method: "POST" }),
  hermesBenchmark: () => req<HermesStatus>("/api/frontdoor/hermes/benchmark", { method: "POST" }),
  hermesResetStats: () => req<HermesStatus>("/api/frontdoor/hermes/stats", { method: "DELETE" }),
  hermesUpdateKeys: (body: { provider?: string; api_key?: string | null; hermes_bin?: string | null }) =>
    req<HermesStatus>("/api/frontdoor/hermes/keys", { method: "PUT", body: JSON.stringify(body) }),
  hermesUpdateConfig: (body: HermesConfigUpdate) =>
    req<HermesStatus>("/api/frontdoor/hermes/config", { method: "PUT", body: JSON.stringify(body) }),
  hermesUpdateCustom: (body: HermesCustomUpdate) =>
    req<HermesStatus>("/api/frontdoor/hermes/custom", { method: "PUT", body: JSON.stringify(body) }),
  hermesCustomModels: (baseUrl?: string) =>
    req<string[]>(`/api/frontdoor/hermes/custom/models${baseUrl ? `?base_url=${encodeURIComponent(baseUrl)}` : ""}`),
  hermesGetMemory: () => req<HermesMemory>("/api/frontdoor/hermes/memory"),
  hermesUpdateMemory: (body: { memory_md?: string; user_md?: string; soul_md?: string }) =>
    req<HermesMemory>("/api/frontdoor/hermes/memory", { method: "PUT", body: JSON.stringify(body) }),
  hermesClearMemory: () => req<HermesMemory>("/api/frontdoor/hermes/memory", { method: "DELETE" }),
  hermesListSkills: () => req<HermesSkillEntry[]>("/api/frontdoor/hermes/skills"),
  mcpConfirmations: (chatId: string, status = "pending") =>
    req<Confirmation[]>(
      `/api/mcp/confirmations?chat_id=${encodeURIComponent(chatId)}&status=${encodeURIComponent(status)}`
    ),
  mcpApprove: (token: string) =>
    req<{ result: unknown }>(`/api/mcp/confirmations/${encodeURIComponent(token)}/approve`, { method: "POST" }),
  mcpDeny: (token: string) =>
    req<unknown>(`/api/mcp/confirmations/${encodeURIComponent(token)}/deny`, { method: "POST" }),
  mcpBatchConfirm: (tokens: string[], decision: "approve" | "deny") =>
    req<{ results: Array<{ token: string; ok: boolean; error?: string }> }>("/api/mcp/confirmations/batch", {
      method: "POST",
      body: JSON.stringify({ tokens, decision }),
    }),
  mcpCalls: (
    params: {
      limit?: number;
      client?: string;
      chat_id?: string;
      status?: "ok" | "error" | "needs_confirmation" | "denied";
    } = {},
  ) => {
    const qs = new URLSearchParams();
    if (params.limit) qs.set("limit", String(params.limit));
    if (params.client) qs.set("client", params.client);
    if (params.chat_id) qs.set("chat_id", params.chat_id);
    if (params.status) qs.set("status", params.status);
    return req<McpCall[]>(`/api/mcp/calls?${qs.toString()}`);
  },

  listProjects: () => req<ProjectRecord[]>("/api/projects"),
  scanProjects: (roots?: string[], opts?: { includeHosts?: boolean }) =>
    req<ProjectRecord[]>("/api/projects/scan", {
      method: "POST",
      body: JSON.stringify({ roots, ...(opts?.includeHosts ? { include_hosts: true } : {}) }),
    }),
  listHosts: () => req<HostRecord[]>("/api/hosts"),
  updateHost: (
    id: string,
    body: { enabled?: boolean; workspace_roots?: string[]; max_parallel?: number; default_engine?: string },
  ) =>
    req<HostRecord>(`/api/hosts/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) }),
  checkHostHealth: (id: string) =>
    req<HostHealth>(`/api/hosts/${encodeURIComponent(id)}/health`, { method: "POST" }),
  scanHost: (id: string) =>
    req<HostScanResult>(`/api/hosts/${encodeURIComponent(id)}/scan`, { method: "POST" }),
  transferPreview: (projectId: string, from: string, to: string, destPath?: string) => {
    const qs = new URLSearchParams({ from, to });
    if (destPath) qs.set("dest_path", destPath);
    return req<TransferPreview>(`/api/projects/${encodeURIComponent(projectId)}/transfer-preview?${qs.toString()}`);
  },
  startTransfer: (projectId: string, body: { from: string; to: string; dest_path?: string; mode: TransferMode }) =>
    req<ProjectTransfer>(`/api/projects/${encodeURIComponent(projectId)}/transfers`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  listTransfers: (projectId: string) =>
    req<ProjectTransfer[]>(`/api/projects/${encodeURIComponent(projectId)}/transfers`),
  getTransfer: (id: string) => req<ProjectTransfer>(`/api/transfers/${encodeURIComponent(id)}`),
  deleteTransferSource: (id: string) =>
    req<ProjectTransfer>(`/api/transfers/${encodeURIComponent(id)}/delete-source`, { method: "POST" }),
  createProject: (body: { name?: string; path: string; github_repo?: string }) =>
    req<ProjectRecord>("/api/projects", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateProject: (id: string, body: { pinned?: boolean; name?: string }) =>
    req<ProjectRecord>(`/api/projects/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteProject: (id: string) =>
    req<{ deleted: boolean }>(`/api/projects/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  projectGitStatus: (id: string) =>
    req<GitStatusInfo>(`/api/projects/${encodeURIComponent(id)}/git-status`),
  projectSummary: (id: string) =>
    req<ProjectSummaryResponse>(`/api/projects/${encodeURIComponent(id)}/summary`),
  projectEpics: (id: string) =>
    req<ProjectEpicSummary[]>(`/api/projects/${encodeURIComponent(id)}/epics`),
  projectGitAction: (
    id: string,
    body: {
      repo_path?: string;
      action: "fetch" | "pull" | "checkout" | "prune_worktrees";
      branch?: string;
    }
  ) =>
    req<ProjectGitActionResult>(`/api/projects/${encodeURIComponent(id)}/git/action`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  gitOverview: (id: string, repoPath?: string) =>
    req<GitOverview>(
      `/api/projects/${encodeURIComponent(id)}/git/overview${repoPath ? `?repo_path=${encodeURIComponent(repoPath)}` : ""}`
    ),
  gitDiff: (id: string, q: { repo_path?: string; path?: string; staged?: boolean; commit?: string }) => {
    const qs = new URLSearchParams();
    if (q.repo_path) qs.set("repo_path", q.repo_path);
    if (q.path) qs.set("path", q.path);
    if (q.staged) qs.set("staged", "true");
    if (q.commit) qs.set("commit", q.commit);
    return req<GitDiffResult>(`/api/projects/${encodeURIComponent(id)}/git/diff?${qs}`);
  },
  gitOp: (id: string, body: GitOpRequest) =>
    req<GitOpResult>(`/api/projects/${encodeURIComponent(id)}/git/op`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  projectMaintenancePreview: (id: string, repoPath?: string) =>
    req<MaintenancePreview>(
      `/api/projects/${encodeURIComponent(id)}/maintenance/preview${
        repoPath ? `?repo_path=${encodeURIComponent(repoPath)}` : ""
      }`
    ),
  projectSyncBranches: (
    id: string,
    body: { targets: { repo_path: string; branch: string }[]; push: boolean; engine?: Engine; permission_mode?: PermissionMode }
  ) =>
    req<{ outcomes: BranchSyncOutcome[] }>(`/api/projects/${encodeURIComponent(id)}/maintenance/sync-branches`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  projectBackmerge: (id: string, repoPath: string) =>
    req<BackmergeResult>(`/api/projects/${encodeURIComponent(id)}/maintenance/backmerge`, {
      method: "POST",
      body: JSON.stringify({ repo_path: repoPath }),
    }),
  projectCloseEpics: (
    id: string,
    body: { epics: { github_repo: string; number: number }[]; engine?: Engine; permission_mode?: PermissionMode }
  ) =>
    req<RunRecord>(`/api/projects/${encodeURIComponent(id)}/maintenance/close-epics`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateProjectCleanupConfig: (id: string, cfg: ProjectCleanupConfig) =>
    req<ProjectCleanupConfig>(`/api/projects/${encodeURIComponent(id)}/cleanup-config`, {
      method: "PUT",
      body: JSON.stringify(cfg),
    }),
  projectCleanupPreview: (id: string) =>
    req<CleanupPreviewResponse>(`/api/projects/${encodeURIComponent(id)}/cleanup/preview`),
  projectCleanupRun: (id: string, body: CleanupRunReq) =>
    req<CleanupRunResult>(`/api/projects/${encodeURIComponent(id)}/cleanup/run`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  projectIssues: (
    id: string,
    params?: { state?: string; label?: string; search?: string; repo?: string }
  ) => {
    const sp = new URLSearchParams();
    if (params?.state) sp.set("state", params.state);
    if (params?.label) sp.set("label", params.label);
    if (params?.search) sp.set("search", params.search);
    if (params?.repo) sp.set("repo", params.repo);
    const qs = sp.toString();
    return req<GitHubIssue[]>(
      `/api/projects/${encodeURIComponent(id)}/issues${qs ? `?${qs}` : ""}`
    );
  },
  /** The issue list plus whether any repository hit the server's fetch cap (`X-Result-Truncated`). */
  projectIssuesPage: async (
    id: string,
    params?: { state?: string; label?: string; search?: string; repo?: string }
  ): Promise<{ issues: GitHubIssue[]; truncated: boolean }> => {
    const sp = new URLSearchParams();
    if (params?.state) sp.set("state", params.state);
    if (params?.label) sp.set("label", params.label);
    if (params?.search) sp.set("search", params.search);
    if (params?.repo) sp.set("repo", params.repo);
    const qs = sp.toString();
    const { data, headers } = await reqWithMeta<GitHubIssue[]>(
      `/api/projects/${encodeURIComponent(id)}/issues${qs ? `?${qs}` : ""}`
    );
    return { issues: Array.isArray(data) ? data : [], truncated: headers.get("X-Result-Truncated") === "true" };
  },
  issueDetail: (id: string, number: number, repo?: string) =>
    req<GitHubIssueDetail>(
      `/api/projects/${encodeURIComponent(id)}/issues/${number}${repo ? `?repo=${encodeURIComponent(repo)}` : ""}`
    ),
  issuesReadiness: (
    id: string,
    params?: { state?: string; repo?: string }
  ) => {
    const sp = new URLSearchParams();
    if (params?.state) sp.set("state", params.state);
    if (params?.repo) sp.set("repo", params.repo);
    const qs = sp.toString();
    return req<Record<string, IssueReadiness>>(
      `/api/projects/${encodeURIComponent(id)}/issues/readiness${qs ? `?${qs}` : ""}`
    );
  },
  projectFlowContext: (id: string) =>
    req<FlowContext>(`/api/projects/${encodeURIComponent(id)}/flow-context`),
  projectPrs: (id: string, state?: string) =>
    req<GitHubPr[]>(
      `/api/projects/${encodeURIComponent(id)}/prs${state ? `?state=${encodeURIComponent(state)}` : ""}`
    ),
  projectPrDetail: (id: string, prNumber: number, repo?: string) =>
    req<PrDetailResponse>(
      `/api/projects/${encodeURIComponent(id)}/prs/${prNumber}${repo ? `?repo=${encodeURIComponent(repo)}` : ""}`
    ),
  submitPrReview: (
    id: string,
    prNumber: number,
    body: {
      repo?: string;
      event: "APPROVE" | "REQUEST_CHANGES" | "COMMENT";
      body: string;
      comments: { path: string; line: number; side: "RIGHT" | "LEFT"; body: string }[];
      replies?: { comment_id: number; body: string }[];
    }
  ) =>
    req<{ review: unknown; replies_posted: number; reply_errors: string[] }>(
      `/api/projects/${encodeURIComponent(id)}/prs/${prNumber}/review`,
      { method: "POST", body: JSON.stringify(body) }
    ),
  mergePr: (
    id: string,
    prNumber: number,
    body: { repo?: string; method: "merge" | "squash" | "rebase"; expected_head_sha?: string; delete_branch: boolean }
  ) =>
    req<{ merge: unknown; branch_deleted: boolean; branch_error?: string | null }>(
      `/api/projects/${encodeURIComponent(id)}/prs/${prNumber}/merge`,
      { method: "POST", body: JSON.stringify(body) }
    ),
  setPrReady: (id: string, prNumber: number, body: { repo?: string; ready: boolean }) =>
    req<unknown>(`/api/projects/${encodeURIComponent(id)}/prs/${prNumber}/ready`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updatePrBranch: (id: string, prNumber: number, repo?: string) =>
    req<unknown>(`/api/projects/${encodeURIComponent(id)}/prs/${prNumber}/update-branch`, {
      method: "POST",
      body: JSON.stringify({ repo }),
    }),
  rerunFailedChecks: (id: string, prNumber: number, repo?: string) =>
    req<{ rerun: string[]; errors: string[] }>(
      `/api/projects/${encodeURIComponent(id)}/prs/${prNumber}/rerun-failed`,
      { method: "POST", body: JSON.stringify({ repo }) }
    ),
  postPrComment: (id: string, prNumber: number, body: { repo?: string; body: string }) =>
    req<unknown>(`/api/projects/${encodeURIComponent(id)}/prs/${prNumber}/comments`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  replyPrComment: (id: string, prNumber: number, commentId: number, body: { repo?: string; body: string }) =>
    req<unknown>(
      `/api/projects/${encodeURIComponent(id)}/prs/${prNumber}/comments/${commentId}/reply`,
      { method: "POST", body: JSON.stringify(body) }
    ),
  githubViewer: () => req<{ login: string | null }>(`/api/github/viewer`),

  listSkills: () => req<SkillSummary[]>("/api/skills"),
  skillsMeta: () =>
    req<{ blubird_version?: string | null; playbook_path?: string | null }>("/api/skills-meta"),
  blubirdPlugin: (force = false) => req<BlubirdPluginStatus>(`/api/plugins/blubird?force=${force}`),
  updateBlubirdPlugin: () => req<BlubirdPluginStatus>("/api/plugins/blubird/update", { method: "POST" }),
  getSkill: (id: string) => req<SkillInfo>(`/api/skills/${encodeURIComponent(id)}`),
  refreshSkills: () =>
    req<SkillSummary[]>("/api/skills/refresh", { method: "POST" }),

  listPinnedActions: () => req<PinnedAction[]>("/api/pinned-actions"),
  createPinnedAction: (body: {
    title: string;
    skill_id: string;
    engine: Engine;
    model?: string;
    effort?: string;
    project_id?: string | null;
    permission_mode?: PermissionMode;
    default_args?: string;
  }) =>
    req<PinnedAction>("/api/pinned-actions", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  deletePinnedAction: (id: string) =>
    req<{ deleted: boolean }>(`/api/pinned-actions/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  listRuns: (status?: string, host?: string) => {
    const sp = new URLSearchParams();
    if (status) sp.set("status", status);
    if (host) sp.set("host", host);
    const qs = sp.toString();
    return req<RunRecord[]>(`/api/runs${qs ? `?${qs}` : ""}`);
  },
  /** Runs launched for PRs of one repo (optionally one PR). */
  listPrRuns: (githubRepo: string, prNumber?: number) => {
    const qs = new URLSearchParams({ github_repo: githubRepo, has_pr: "true", limit: "200" });
    if (prNumber) qs.set("pr_number", String(prNumber));
    return req<RunRecord[]>(`/api/runs?${qs.toString()}`);
  },
  getRun: (id: string) => req<RunRecord>(`/api/runs/${encodeURIComponent(id)}`),
  updateRun: (id: string, body: { pinned?: boolean }) =>
    req<RunRecord>(`/api/runs/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  getQuestionHint: (id: string) =>
    req<QuestionHint>(`/api/runs/${encodeURIComponent(id)}/question-hint`),
  getRunEvents: (id: string) =>
    req<RunEventRecord[]>(`/api/runs/${encodeURIComponent(id)}/events`),
  createRun: (body: {
    project_id?: string | null;
    repo_path?: string;
    skill_id?: string;
    title?: string;
    prompt: string;
    engine?: Engine | "hermes";
    /** Engine model id; opencode "<endpoint>/<model>". Omitted = Default. */
    model?: string;
    /** Reasoning effort; omitted = Default. */
    effort?: string;
    permission_mode?: PermissionMode;
    issue_number?: number;
    github_repo?: string;
    pr_number?: number;
    /** Machine id, hc name or "local". Omitted = the project's default. */
    host?: string;
  }) =>
    req<RunRecord>("/api/runs", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  /** Types into the run's terminal (or resumes it). `optionIndices` picks options of the open question; `customAnswer` submits free text for the question's "Other" input. */
  replyRun: (id: string, message: string, optionIndices?: number[], customAnswer?: boolean) =>
    req<RunRecord>(`/api/runs/${encodeURIComponent(id)}/reply`, {
      method: "POST",
      body: JSON.stringify({
        message,
        option_indices: optionIndices ?? [],
        ...(customAnswer ? { custom_answer: true } : {}),
      }),
    }),
  openRunTerminal: (id: string) =>
    req<RunRecord>(`/api/runs/${encodeURIComponent(id)}/open-terminal`, {
      method: "POST",
    }),
  cancelRun: (id: string) =>
    req<{ cancelled: boolean }>(`/api/runs/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
    }),
  continueRunWithEngine: (
    id: string,
    body: {
      engine: Engine;
      model?: string;
      effort?: string;
      permission_mode?: PermissionMode;
      note?: string;
      stop_source?: boolean;
    },
  ) =>
    req<RunRecord>(`/api/runs/${encodeURIComponent(id)}/continue-with-engine`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  endDonePreview: () => req<{ runs: EndDonePreviewItem[] }>("/api/runs/end-done/preview", { method: "POST" }),
  endDone: (runs: { id: string; reason: string }[]) =>
    req<{ ended: number; results: EndDoneResult[] }>("/api/runs/end-done", {
      method: "POST",
      body: JSON.stringify({ runs }),
    }),
  dispatchBatch: (body: {
    project_id?: string;
    skill_id: string;
    engine: Engine;
    model?: string;
    effort?: string;
    permission_mode: PermissionMode;
    max_parallel: number;
    issues: { number: number; title?: string; github_repo: string }[];
    /** Skip the jev readiness gate for implement-issue. */
    force?: boolean;
    /** Machine id, hc name or "local". */
    host?: string;
  }) =>
    req<{ batch_id: string; runs: RunRecord[] }>("/api/dispatch/batch", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  listCoordinatorRuns: () =>
    req<CoordinatorRunSummary[]>("/api/coordinator-runs"),
  coordinatorDefaults: () =>
    req<{ installed: boolean; default_terminal?: string | null; engines?: string[] }>("/api/coordinator-runs/defaults"),
  createCoordinatorRun: (body: CreateCoordinatorRequest) =>
    req<CreateCoordinatorResponse>("/api/coordinator-runs", { method: "POST", body: JSON.stringify(body) }),
  /** `next`: stop the loop only. `all`: stop the loop and interrupt (Esc) every open session. */
  pauseCoordinatorRun: (repoDir: string, id: string, mode: "next" | "all" = "next") =>
    req<{ ok: boolean; message: string }>(
      `/api/coordinator-runs/${encodeURIComponent(repoDir)}/${encodeURIComponent(id)}/pause`,
      { method: "POST", body: JSON.stringify({ mode }) }
    ),
  /** Types "continue" into sessions stopped mid-task, then starts the loop; `message` reports the former. */
  resumeCoordinatorRun: (repoDir: string, id: string, terminal?: CoordinatorTerminal) =>
    req<{ ok: boolean; pid: number; terminal?: string | null; message?: string }>(
      `/api/coordinator-runs/${encodeURIComponent(repoDir)}/${encodeURIComponent(id)}/resume`,
      { method: "POST", body: JSON.stringify(terminal ? { terminal } : {}) }
    ),

  updateCoordinatorSettings: (repoDir: string, id: string, patch: CoordinatorSettingsPatch) =>
    req<{ ok: boolean; message: string }>(`${coordinatorRunUrl(repoDir, id)}/settings`, { method: "POST", body: JSON.stringify(patch) }),
  coordinatorIssueAction: (repoDir: string, id: string, issue: string, action: CoordinatorIssueAction, gate?: CoordinatorGate) =>
    req<{ ok: boolean; message: string }>(`${coordinatorRunUrl(repoDir, id)}/issues/${encodeURIComponent(issue)}/action`, {
      method: "POST",
      body: JSON.stringify({ action, gate }),
    }),
  /** Types the owner's answer into the session that asked. */
  answerCoordinatorIssue: (repoDir: string, id: string, issue: string, text: string) =>
    req<{ ok: boolean; message: string }>(`${coordinatorRunUrl(repoDir, id)}/issues/${encodeURIComponent(issue)}/answer`, {
      method: "POST",
      body: JSON.stringify({ text }),
    }),
  resolveCoordinatorAgent: (repoDir: string, id: string, agent: string, decision: "switch" | "stop" | "retry", to?: string) =>
    req<{ ok: boolean; message: string }>(`${coordinatorRunUrl(repoDir, id)}/agent-resolve`, {
      method: "POST",
      body: JSON.stringify({ agent, decision, to }),
    }),

  coordinatorProxy: (repoDir: string, id: string) =>
    req<CoordinatorProxyView>(
      `/api/coordinator-runs/${encodeURIComponent(repoDir)}/${encodeURIComponent(id)}/proxy`
    ),
  attachCoordinatorProxy: (repoDir: string, id: string) =>
    req<ProxyAttachment>(
      `/api/coordinator-runs/${encodeURIComponent(repoDir)}/${encodeURIComponent(id)}/proxy`,
      { method: "POST" }
    ),
  detachCoordinatorProxy: (repoDir: string, id: string) =>
    req<{ ok: boolean; message: string }>(
      `/api/coordinator-runs/${encodeURIComponent(repoDir)}/${encodeURIComponent(id)}/proxy`,
      { method: "DELETE" }
    ),
  runProxy: (runId: string) => req<RunProxyView>(`/api/runs/${encodeURIComponent(runId)}/proxy`),
  attachRunProxy: (runId: string) =>
    req<ProxyAttachment>(`/api/runs/${encodeURIComponent(runId)}/proxy`, { method: "POST" }),
  detachRunProxy: (runId: string) =>
    req<{ ok: boolean }>(`/api/runs/${encodeURIComponent(runId)}/proxy`, { method: "DELETE" }),
  deleteRunProxy: (proxyId: string) =>
    req<{ ok: boolean }>(`/api/run-proxies/${encodeURIComponent(proxyId)}`, { method: "DELETE" }),
  deleteCoordinatorProxy: (proxyId: string) =>
    req<{ ok: boolean }>(`/api/coordinator-proxies/${encodeURIComponent(proxyId)}`, { method: "DELETE" }),

  listPtySessions: () => req<PtySessionInfo[]>("/api/pty/sessions"),
  createPtySession: (body: {
    cwd?: string;
    /** "shell" or an agent id from `listAgents`. */
    command?: string;
    name?: string;
    cols?: number;
    rows?: number;
  }) =>
    req<PtySessionInfo>("/api/pty/sessions", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  deletePtySession: (id: string) =>
    req<{ killed: boolean }>(`/api/pty/sessions/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  sendPtyText: (id: string, text: string, force = false) =>
    req<unknown>(`/api/pty/sessions/${encodeURIComponent(id)}/send`, {
      method: "POST",
      body: JSON.stringify({ text, force }),
    }),
  interruptPty: (id: string) =>
    req<unknown>(`/api/pty/sessions/${encodeURIComponent(id)}/interrupt`, {
      method: "POST",
    }),

  listSlackTemplates: () => req<SlackTemplate[]>("/api/slack/templates"),
  createSlackTemplate: (body: {
    name: string;
    category: string;
    recipient_id: string;
    recipient_label: string;
    body_template: string;
    ai_skill_id?: string | null;
    rules?: SlackTemplateRules | null;
  }) =>
    req<SlackTemplate>("/api/slack/templates", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateSlackTemplate: (
    id: string,
    body: {
      name: string;
      category: string;
      recipient_id: string;
      recipient_label: string;
      body_template: string;
      ai_skill_id?: string | null;
      rules?: SlackTemplateRules | null;
    }
  ) =>
    req<SlackTemplate>(`/api/slack/templates/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  deleteSlackTemplate: (id: string) =>
    req<{ deleted: boolean }>(
      `/api/slack/templates/${encodeURIComponent(id)}`,
      { method: "DELETE" }
    ),
  dismissSlackFollowup: (id: string) =>
    req<{ dismissed: boolean }>(
      `/api/slack/templates/${encodeURIComponent(id)}/dismiss-followup`,
      { method: "POST" }
    ),
  listMailTemplates: () => req<MailTemplate[]>("/api/mail/templates"),
  createMailTemplate: (body: MailTemplateInput) =>
    req<MailTemplate>("/api/mail/templates", { method: "POST", body: JSON.stringify(body) }),
  updateMailTemplate: (id: string, body: MailTemplateInput) =>
    req<MailTemplate>(`/api/mail/templates/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(body) }),
  deleteMailTemplate: (id: string) =>
    req<{ deleted: boolean }>(`/api/mail/templates/${encodeURIComponent(id)}`, { method: "DELETE" }),
  mailAccounts: () => req<MailAccountsResp>("/api/mail/accounts"),
  mailConfig: () => req<MailConfig>("/api/mail/config"),
  saveMailAccount: (name: string, body: MailAccountInput) =>
    req<MailConfig>(`/api/mail/config/accounts/${encodeURIComponent(name)}`, { method: "PUT", body: JSON.stringify(body) }),
  deleteMailAccount: (name: string) =>
    req<MailConfig>(`/api/mail/config/accounts/${encodeURIComponent(name)}`, { method: "DELETE" }),
  checkMailAccount: (name: string) =>
    req<MailCheck>(`/api/mail/config/accounts/${encodeURIComponent(name)}/check`, { method: "POST" }),
  sendMail: (body: SendMailRequest) => req<MailSendLog>("/api/mail/send", { method: "POST", body: JSON.stringify(body) }),
  mailSends: (limit = 50) => req<MailSendLog[]>(`/api/mail/sends?limit=${limit}`),
  searchSlack: (kind: "channels" | "people", q: string) =>
    req<SlackSearchResult[]>(
      `/api/slack/search?kind=${encodeURIComponent(kind)}&q=${encodeURIComponent(q)}`
    ),
  slackDirectory: () => req<SlackDirectory>("/api/slack/directory"),
  refreshSlackDirectory: () =>
    req<SlackDirectory>("/api/slack/directory/refresh", { method: "POST" }),
  sendSlack: (body: {
    request_id: string;
    template_id?: string | null;
    recipient_id: string;
    recipient_label?: string;
    body: string;
    thread_ts?: string | null;
  }) =>
    req<SlackSendLog>("/api/slack/send", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  slackHistory: () => req<SlackSendLog[]>("/api/slack/history"),
  /** Puts the message in the Slack composer as an unsent draft. */
  draftSlack: (body: {
    template_id?: string | null;
    recipient_id: string;
    recipient_label?: string;
    body: string;
    thread_ts?: string | null;
  }) => req<SlackSendLog>("/api/slack/draft", { method: "POST", body: JSON.stringify(body) }),
  /** `post_at`: RFC 3339 time or a duration like 45m / 2h / 1d. */
  scheduleSlack: (body: {
    recipient_id: string;
    recipient_label?: string;
    body: string;
    thread_ts?: string | null;
    post_at: string;
  }) => req<SlackScheduledSend>("/api/slack/scheduled", { method: "POST", body: JSON.stringify(body) }),
  slackScheduled: () => req<SlackScheduledSend[]>("/api/slack/scheduled"),
  cancelSlackScheduled: (id: string) =>
    req<{ ok: boolean }>(`/api/slack/scheduled/${encodeURIComponent(id)}`, { method: "DELETE" }),
  editSlackSent: (id: string, body: string) =>
    req<SlackSendLog>(`/api/slack/history/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ body }),
    }),
  deleteSlackSent: (id: string) =>
    req<SlackSendLog>(`/api/slack/history/${encodeURIComponent(id)}`, { method: "DELETE" }),
  slackMarkRead: (channel: string, ts: string) =>
    req<{ channel_id: string; ts: string; kept_newer_cursor: boolean }>("/api/slack/mark-read", {
      method: "POST",
      body: JSON.stringify({ channel, ts }),
    }),
  readSlackConversation: (channel: string, threadTs?: string | null, limit = 30) => {
    const sp = new URLSearchParams({ channel, limit: String(limit) });
    if (threadTs) sp.set("thread_ts", threadTs);
    return req<SlackConversation>(`/api/slack/conversation?${sp}`);
  },
  searchSlackMessages: (q: string) =>
    req<SlackMessageHit[]>(`/api/slack/search/messages?q=${encodeURIComponent(q)}`),
  slackTranscript: (file: string) =>
    req<SlackTranscript>(`/api/slack/transcript?file=${encodeURIComponent(file)}`),
  slackCanvases: (channel?: string) =>
    req<SlackCanvas[]>(`/api/slack/canvases${channel ? `?channel=${encodeURIComponent(channel)}` : ""}`),
  slackCanvas: (id: string) => req<SlackCanvasContent>(`/api/slack/canvases/${encodeURIComponent(id)}`),
  slackWorkspaces: () => req<SlackWorkspace[]>("/api/slack/workspaces"),
  slackSaved: () => req<SlackSavedItem[]>("/api/slack/saved"),
  saveSlackForLater: (channel: string, ts: string, due?: string) =>
    req<{ ok: boolean }>("/api/slack/saved", { method: "POST", body: JSON.stringify({ channel, ts, due }) }),
  completeSlackSaved: (channel: string, ts: string) =>
    req<{ ok: boolean }>("/api/slack/saved/complete", { method: "POST", body: JSON.stringify({ channel, ts }) }),
  reactSlack: (body: { channel: string; ts: string; emoji: string }) =>
    req<{ ok: boolean }>("/api/slack/react", { method: "POST", body: JSON.stringify(body) }),
  draftSlackTemplate: (id: string, context: string) =>
    req<{ body: string; skill: string }>(`/api/slack/templates/${encodeURIComponent(id)}/draft`, {
      method: "POST",
      body: JSON.stringify({ context }),
    }),

  /** Always asks for the envelope (#4, D1); a `409` means the vault index is off or empty. */
  listNotesTree: (params: {
    source: "obsidian" | "meetings" | "project";
    projectId?: string;
    q?: string;
    folder?: string;
    scope?: "content";
  }) => {
    const sp = new URLSearchParams({ source: params.source, envelope: "true" });
    if (params.projectId) sp.set("project_id", params.projectId);
    if (params.q) sp.set("q", params.q);
    if (params.folder) sp.set("folder", params.folder);
    if (params.scope) sp.set("scope", params.scope);
    return req<NotesTreeEnvelope>(`/api/notes/tree?${sp.toString()}`);
  },
  listMeetings: (q?: string) =>
    req<NoteEntry[]>(`/api/meetings${q ? `?q=${encodeURIComponent(q)}` : ""}`),
  readNoteFile: (path: string) =>
    req<{ path: string; content: string }>(
      `/api/notes/file?path=${encodeURIComponent(path)}`
    ),
  resolveNoteFile: (params: {
    path: string;
    repoPath?: string;
    branch?: string;
    runId?: string;
  }) => {
    const sp = new URLSearchParams({ path: params.path });
    if (params.repoPath) sp.set("repo_path", params.repoPath);
    if (params.branch) sp.set("branch", params.branch);
    if (params.runId) sp.set("run_id", params.runId);
    return req<ResolvedNote>(`/api/notes/resolve?${sp.toString()}`);
  },
  writeNoteFile: (path: string, content: string) =>
    req<{ saved: boolean; path: string }>("/api/notes/file", {
      method: "PUT",
      body: JSON.stringify({ path, content }),
    }),
  moveNoteFile: (body: {
    path: string;
    new_name?: string;
    target_folder?: string;
  }) =>
    req<{ method: string; new_path: string }>("/api/notes/move", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  listDocComments: (path: string) =>
    req<DocCommentRecord[]>(
      `/api/notes/comments?path=${encodeURIComponent(path)}`
    ),
  createDocComment: (body: {
    file_path: string;
    anchor_quote?: string;
    anchor_prefix?: string;
    anchor_suffix?: string;
    start_line?: number;
    end_line?: number;
    body: string;
  }) =>
    req<DocCommentRecord>("/api/notes/comments", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateDocComment: (id: string, body: { status?: string; body?: string }) =>
    req<DocCommentRecord>(`/api/notes/comments/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteDocComment: (id: string) =>
    req<{ deleted: boolean }>(`/api/notes/comments/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  dispatchDocComments: (body: {
    file_path: string;
    engine?: Engine | "hermes";
    permission_mode?: PermissionMode;
    extra_instructions?: string;
    target_run_id?: string;
    display_path?: string;
    branch?: string;
  }) =>
    req<{ run: RunRecord; dispatched_count: number; snapshot_before: string }>(
      "/api/notes/comments/dispatch",
      {
        method: "POST",
        body: JSON.stringify(body),
      }
    ),

  listTskTasks: (scope?: string, project?: string, thread?: string) => {
    const sp = new URLSearchParams();
    if (scope) sp.set("scope", scope);
    if (project) sp.set("project", project);
    if (thread) sp.set("thread", thread);
    const qs = sp.toString();
    return req<TskTask[]>(`/api/tsk/tasks${qs ? `?${qs}` : ""}`);
  },
  getTskTask: (id: string | number) =>
    req<TskTask>(`/api/tsk/tasks/${encodeURIComponent(String(id))}`),
  meetingInsights: (path: string) =>
    req<{ insights: MeetingInsights | null }>(`/api/meetings/insights?path=${encodeURIComponent(path)}`),
  suggestTskTask: (body: { title: string; notes?: string }) =>
    req<{ suggestion: TskSuggestion | null }>("/api/tsk/suggest", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  createTskTask: (body: {
    title: string;
    notes?: string;
    project?: string;
    desk?: boolean;
    thread?: string;
  }) =>
    req<unknown>("/api/tsk/tasks", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateTskStatus: (
    id: string | number,
    status: string,
    opts: {
      why?: string;
      needs?: string;
      options?: string[];
      on?: string;
      done?: string;
      checks?: string[];
      next?: string;
      dispatch?: boolean;
      force?: boolean;
      clean?: boolean;
    } = {}
  ) =>
    req<{ ok: boolean; output: string }>(`/api/tsk/tasks/${encodeURIComponent(String(id))}/status`, {
      method: "POST",
      body: JSON.stringify({ status, ...opts }),
    }),
  updateTskStep: (id: string | number, action: "add" | "toggle", value: string) =>
    req<unknown>(`/api/tsk/tasks/${encodeURIComponent(String(id))}/steps`, {
      method: "POST",
      body: JSON.stringify({ action, value }),
    }),
  replyTskTask: (id: string | number, body: { text: string; send?: boolean; resume?: boolean }) =>
    req<{ ok: boolean; output: string }>(`/api/tsk/tasks/${encodeURIComponent(String(id))}/reply`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  setTskCheck: (id: string | number, n: number, state: "open" | "passed" | "failed") =>
    req<unknown>(`/api/tsk/tasks/${encodeURIComponent(String(id))}/checks`, {
      method: "POST",
      body: JSON.stringify({ n, state }),
    }),
  dispatchTskTask: (id: string | number, body: { again?: boolean; base?: string } = {}) =>
    req<{ ok: boolean; output: string; task?: TskTask | null }>(
      `/api/tsk/tasks/${encodeURIComponent(String(id))}/dispatch`,
      { method: "POST", body: JSON.stringify(body) }
    ),
  editTskTask: (
    id: string | number,
    body: { title?: string; notes?: string; assignee?: string; unassign?: boolean; thread?: string; due?: string; clear_due?: boolean }
  ) =>
    req<unknown>(`/api/tsk/tasks/${encodeURIComponent(String(id))}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  listTskReminders: (task?: string | number, includeDone = false) => {
    const p = new URLSearchParams();
    if (task !== undefined) p.set("task", String(task));
    if (includeDone) p.set("include_done", "true");
    const qs = p.toString();
    return req<TskReminder[]>(`/api/tsk/reminders${qs ? `?${qs}` : ""}`);
  },
  createTskReminder: (body: { task: string | number; remind_at: string; note?: string }) =>
    req<TskReminder>("/api/tsk/reminders", {
      method: "POST",
      body: JSON.stringify({ ...body, task: String(body.task) }),
    }),
  deleteTskReminder: (id: string) =>
    req<{ ok: boolean }>(`/api/tsk/reminders/${encodeURIComponent(id)}`, { method: "DELETE" }),
  vibexpTeams: () => req<VibexpList>("/api/vibexp/teams"),
  vibexpProjects: (team: string) =>
    req<VibexpList>(`/api/vibexp/projects?team=${encodeURIComponent(team)}`),
  vibexpScope: (projectId: string, refresh = false) =>
    req<VibexpScope>(
      `/api/vibexp/scope?project_id=${encodeURIComponent(projectId)}${refresh ? "&refresh=true" : ""}`
    ),
  vibexpCreateProject: (projectId: string, team: string) =>
    req<VibexpScope & { created: boolean }>("/api/vibexp/projects", {
      method: "POST",
      body: JSON.stringify({ project_id: projectId, team }),
    }),
  vibexpList: (kind: VibexpKind, team: string, project?: string | null, page = 1) => {
    const sp = new URLSearchParams({ team, page: String(page) });
    if (project) sp.set("project", project);
    return req<VibexpList>(`/api/vibexp/list/${kind}?${sp}`);
  },
  vibexpGet: (kind: VibexpKind, id: string, team: string, project?: string | null) => {
    const sp = new URLSearchParams({ team });
    if (project) sp.set("project", project);
    return req<Record<string, unknown>>(`/api/vibexp/get/${kind}/${encodeURIComponent(id)}?${sp}`);
  },
  vibexpFeedItems: (feed: string, team: string) =>
    req<VibexpList>(`/api/vibexp/feeds/${encodeURIComponent(feed)}/items?team=${encodeURIComponent(team)}`),
  vibexpSearch: (team: string, q: string, project?: string | null, type?: string) => {
    const sp = new URLSearchParams({ team, q });
    if (project) sp.set("project", project);
    if (type) sp.set("type", type);
    return req<VibexpList>(`/api/vibexp/search?${sp}`);
  },
  getVibexpStatus: () => req<VibexpStatus>("/api/vibexp/status"),

  makeSources: () => req<MakeSource[]>("/api/make/sources"),
  makeTargets: (source: string) =>
    req<MakeTarget[]>(`/api/make/sources/${encodeURIComponent(source)}/targets`),
  runMake: (source: string, target: string) =>
    req<MakeJob>("/api/make/run", {
      method: "POST",
      body: JSON.stringify({ source, target }),
    }),
  makeJobs: () => req<MakeJob[]>("/api/make/jobs"),
  makeJob: (id: string) => req<MakeJob>(`/api/make/jobs/${encodeURIComponent(id)}`),
  makeJobDiagnosis: (id: string) =>
    req<{ diagnosis: MakeDiagnosis | null }>(`/api/make/jobs/${encodeURIComponent(id)}/diagnosis`),
  cancelMakeJob: (id: string) =>
    req<{ cancelled: boolean }>(`/api/make/jobs/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
    }),

  // ---- Home Pulse ----
  /** `projectId` limits the snapshot to one project (D11); otherwise `scope` decides. */
  getPulse: (scope: "pinned" | "all" = "pinned", projectId?: string | null) =>
    req<PulseSnapshot>(`/api/pulse?${pulseQuery(scope, projectId)}`),
  refreshPulse: (scope: "pinned" | "all" = "pinned", projectId?: string | null) =>
    req<PulseSnapshot>(`/api/pulse/refresh?${pulseQuery(scope, projectId)}`, { method: "POST" }),

  // ---- Scheduled Routines ----
  listSchedules: () => req<ScheduledRoutine[]>("/api/schedules"),
  createSchedule: (body: {
    name: string;
    description?: string;
    kind: "skill" | "prompt" | "frontdoor" | "make" | "slack";
    skill_id?: string | null;
    prompt?: string;
    slack_template_id?: string | null;
    slack_recipient_id?: string | null;
    slack_recipient_label?: string | null;
    make_source?: string | null;
    make_target?: string | null;
    project_id?: string | null;
    engine?: Engine | "hermes";
    model?: string | null;
    effort?: string | null;
    permission_mode?: PermissionMode;
    schedule_preset?: string;
    cron_expr: string;
    enabled?: boolean;
  }) =>
    req<ScheduledRoutine>("/api/schedules", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateSchedule: (
    id: string,
    body: Partial<{
      name: string;
      description: string;
      kind: "skill" | "prompt" | "frontdoor" | "make" | "slack";
      skill_id: string;
      slack_template_id: string;
      slack_recipient_id: string;
      slack_recipient_label: string;
      prompt: string;
      make_source: string;
      make_target: string;
      project_id: string | null;
      engine: Engine | "hermes";
      /** "" clears it. */
      model: string;
      /** "" clears it. */
      effort: string;
      permission_mode: PermissionMode;
      schedule_preset: string;
      cron_expr: string;
      enabled: boolean;
    }>
  ) =>
    req<ScheduledRoutine>(`/api/schedules/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteSchedule: (id: string) =>
    req<{ deleted: boolean }>(`/api/schedules/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  runScheduleNow: (id: string) =>
    req<{ ok: boolean; id: string; kind: string }>(
      `/api/schedules/${encodeURIComponent(id)}/run-now`,
      { method: "POST" }
    ),

  // ---- Slack Sweep pane ----
  slackSweep: () => req<SlackSweepResp>("/api/slack/sweep"),
  runSlackSweep: () => req<{ ok: boolean; chat_id: string }>("/api/slack/sweep/run", { method: "POST" }),
  regenerateSlackSweepReply: (id: string) =>
    req<{ ok: boolean; chat_id: string }>(`/api/slack/sweep/${encodeURIComponent(id)}/regenerate`, { method: "POST" }),

  // ---- Global Search ----
  globalSearch: (q: string, limit = 8) =>
    req<GlobalSearchResult[]>(
      `/api/search?q=${encodeURIComponent(q)}&limit=${limit}`
    ),

  // ---- Attention Inbox ----
  getAttention: (includeSnoozed = false) =>
    req<AttentionSnapshot>(
      `/api/attention${includeSnoozed ? "?include_snoozed=true" : ""}`
    ),
  refreshAttention: () =>
    req<AttentionSnapshot>("/api/attention/refresh", { method: "POST" }),
  dismissAttention: (key: string) =>
    req<{ ok: boolean; snapshot: AttentionSnapshot }>("/api/attention/dismiss", {
      method: "POST",
      body: JSON.stringify({ key }),
    }),
  snoozeAttention: (key: string, minutes: number) =>
    req<{ ok: boolean; snoozed_until: string; snapshot: AttentionSnapshot }>(
      "/api/attention/snooze",
      {
        method: "POST",
        body: JSON.stringify({ key, minutes }),
      }
    ),
  restoreAttention: (key: string) =>
    req<{ ok: boolean; snapshot: AttentionSnapshot }>("/api/attention/restore", {
      method: "POST",
      body: JSON.stringify({ key }),
    }),

  // ---- Quick Notes ----
  listQuickNotes: (params: {
    view?: QuickNoteView | "every";
    q?: string;
    tag?: string;
    project_id?: string;
    limit?: number;
  } = {}) => {
    const sp = new URLSearchParams();
    if (params.view) sp.set("view", params.view);
    if (params.q) sp.set("q", params.q);
    if (params.tag) sp.set("tag", params.tag);
    if (params.project_id) sp.set("project_id", params.project_id);
    if (params.limit) sp.set("limit", String(params.limit));
    const qs = sp.toString();
    return req<QuickNote[]>(`/api/quick-notes${qs ? `?${qs}` : ""}`);
  },
  getQuickNotesMeta: () => req<QuickNotesMeta>("/api/quick-notes/meta"),
  getQuickNote: (id: string) => req<QuickNote>(`/api/quick-notes/${encodeURIComponent(id)}`),
  createQuickNote: (body: {
    title?: string;
    body: string;
    tags?: string[];
    color?: QuickNoteColor;
    pinned?: boolean;
    context?: QuickNoteContext | null;
  }) =>
    req<QuickNote>("/api/quick-notes", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateQuickNote: (
    id: string,
    body: {
      title?: string;
      body?: string;
      manual_tags?: string[];
      color?: QuickNoteColor;
      pinned?: boolean;
      archived?: boolean;
      context?: QuickNoteContext | null;
    }
  ) =>
    req<QuickNote>(`/api/quick-notes/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  appendQuickNote: (id: string, text: string, separator?: string) =>
    req<QuickNote>(`/api/quick-notes/${encodeURIComponent(id)}/append`, {
      method: "POST",
      body: JSON.stringify({ text, separator }),
    }),
  toggleQuickNoteCheckbox: (id: string, index: number) =>
    req<QuickNote>(`/api/quick-notes/${encodeURIComponent(id)}/checkbox`, {
      method: "POST",
      body: JSON.stringify({ index }),
    }),
  trashQuickNote: (id: string) =>
    req<QuickNote>(`/api/quick-notes/${encodeURIComponent(id)}/trash`, { method: "POST" }),
  restoreQuickNote: (id: string) =>
    req<QuickNote>(`/api/quick-notes/${encodeURIComponent(id)}/restore`, { method: "POST" }),
  purgeQuickNote: (id: string) =>
    req<{ ok: boolean; id: string }>(`/api/quick-notes/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  /** Deletes only a never-edited blank note (FR-20): `409` when it is not blank, `404` when already gone. */
  deleteQuickNoteIfBlank: (id: string, opts?: { keepalive?: boolean }) =>
    req<{ ok: boolean; id: string }>(`/api/quick-notes/${encodeURIComponent(id)}?if_blank=true`, {
      method: "DELETE",
      keepalive: opts?.keepalive,
    }),
  emptyQuickNotesTrash: () =>
    req<{ ok: boolean; purged: number }>("/api/quick-notes/trash/empty", { method: "POST" }),
  bulkQuickNotes: (
    ids: string[],
    action: "archive" | "unarchive" | "trash" | "restore" | "pin" | "unpin" | "add_tag" | "purge",
    tag?: string
  ) =>
    req<{ ok: boolean; affected: number }>("/api/quick-notes/bulk", {
      method: "POST",
      body: JSON.stringify({ ids, action, tag }),
    }),
  mergeQuickNotes: (ids: string[], title?: string) =>
    req<QuickNote>("/api/quick-notes/merge", {
      method: "POST",
      body: JSON.stringify({ ids, title }),
    }),
  exportQuickNoteObsidian: (id: string) =>
    req<ExportObsidianResult>(`/api/quick-notes/${encodeURIComponent(id)}/export-obsidian`, {
      method: "POST",
    }),
  recordQuickNotePromotion: (
    id: string,
    body: { kind: string; target_id?: string; label: string; link?: string; path?: string }
  ) =>
    req<QuickNote>(`/api/quick-notes/${encodeURIComponent(id)}/promotions`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  uploadQuickNoteAsset: async (file: File | Blob, noteId?: string): Promise<UploadedQuickNoteAsset> => {
    const token = getStoredToken();
    const filename = file instanceof File && file.name ? file.name : "pasted-image.png";
    const sp = new URLSearchParams({ filename });
    if (noteId) sp.set("note_id", noteId);
    const headers: Record<string, string> = {
      "Content-Type": file.type || "image/png",
      "X-Filename": filename,
    };
    if (token) headers["Authorization"] = `Bearer ${token}`;
    const res = await fetch(`/api/quick-notes/assets?${sp}`, {
      method: "POST",
      headers,
      body: file,
    });
    if (!res.ok) {
      const errText = await res.text();
      let msg = `Upload failed (${res.status})`;
      try {
        const parsed = JSON.parse(errText);
        if (parsed.error) msg = parsed.error;
      } catch {
        if (errText) msg = errText;
      }
      throw new ApiError(res.status, msg);
    }
    return (await res.json()) as UploadedQuickNoteAsset;
  },
};
