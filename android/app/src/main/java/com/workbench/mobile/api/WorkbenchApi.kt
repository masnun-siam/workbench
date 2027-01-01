package com.workbench.mobile.api

import android.net.Uri
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import java.util.concurrent.ConcurrentHashMap
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import java.io.IOException
import java.util.UUID
import java.util.concurrent.TimeUnit

// ---- Data Models ----

@Serializable
data class CliToolStatus(
    val name: String = "",
    val available: Boolean = false,
    val path: String? = null,
    val version: String? = null
)

@Serializable
data class HealthResponse(
    val ok: Boolean = false,
    @SerialName("auth_required") val authRequired: Boolean = false,
    @SerialName("active_runs") val activeRuns: Int = 0,
    val tools: List<CliToolStatus> = emptyList()
)

@Serializable
data class DictationSettings(
    val provider: String = "deepgram",
    val mode: String = "streaming",
    val model: String = "nova-3",
    @SerialName("base_url") val baseUrl: String = "",
    val language: String = "en",
    @SerialName("smart_format") val smartFormat: Boolean = true,
    val keyterms: List<String> = emptyList(),
    // Not shown on Android; kept so saving settings from the phone does not reset them.
    @SerialName("local_unload_timeout_secs") val localUnloadTimeoutSecs: Long? = 0,
    @SerialName("local_model") val localModel: String = ""
)

@Serializable
data class DictationKeyStatus(
    val configured: Boolean = false,
    val source: String = "none",
    val hint: String = ""
)

@Serializable
data class DictationStatusResponse(
    val configured: Boolean = false,
    val provider: String = "deepgram",
    val model: String = "nova-3",
    val mode: String = "streaming",
    @SerialName("base_url") val baseUrl: String = "",
    val language: String = "en",
    @SerialName("smart_format") val smartFormat: Boolean = true,
    val keyterms: List<String> = emptyList(),
    val keys: Map<String, DictationKeyStatus> = emptyMap()
)

@Serializable
data class DictationTestResponse(
    val ok: Boolean = false,
    val message: String? = null,
    val error: String? = null
)

@Serializable
data class DictationTranscribeResponse(
    val text: String = "",
    val provider: String = "",
    val model: String = ""
)

@Serializable
data class WorkbenchSettings(
    @SerialName("workspace_roots") val workspaceRoots: List<String> = emptyList(),
    @SerialName("obsidian_vault_path") val obsidianVaultPath: String = "",
    @SerialName("meeting_manager_folder") val meetingManagerFolder: String = "",
    @SerialName("default_engine") val defaultEngine: String = "claude",
    @SerialName("default_permission_mode") val defaultPermissionMode: String = "auto",
    @SerialName("max_parallel") val maxParallel: Int = 3,
    @SerialName("mcp_make_allowlist") val mcpMakeAllowlist: List<String> = listOf("build", "test", "status"),
    @SerialName("jev_enabled") val jevEnabled: Boolean = true,
    @SerialName("auto_end_idle_sessions") val autoEndIdleSessions: Boolean = false,
    @SerialName("auto_end_idle_minutes") val autoEndIdleMinutes: Int = 60,
    @SerialName("idle_nudge_enabled") val idleNudgeEnabled: Boolean = false,
    @SerialName("idle_nudge_minutes") val idleNudgeMinutes: Int = 15,
    @SerialName("idle_nudge_prompt") val idleNudgePrompt: String = "continue",
    // Not shown on Android; kept so saving settings from the phone does not reset it (empty = server default).
    @SerialName("idle_nudge_prompt_agy") val idleNudgePromptAgy: String = "",
    @SerialName("quick_notes_obsidian_inbox") val quickNotesObsidianInbox: String = "Inbox",
    val dictation: DictationSettings = DictationSettings(),
    @SerialName("vault_rag_enabled") val vaultRagEnabled: Boolean = true,
    @SerialName("vault_rag_model") val vaultRagModel: String = "embeddinggemma",
    @SerialName("vault_rag_ollama_url") val vaultRagOllamaUrl: String = "http://127.0.0.1:11434",
    @SerialName("vault_rag_exclude") val vaultRagExclude: List<String> = emptyList(),
    @SerialName("vault_rag_hermes") val vaultRagHermes: Boolean = false,
    @SerialName("mail_hermes") val mailHermes: Boolean = false,
    @SerialName("disabled_agents") val disabledAgents: List<String> = emptyList()
)

@Serializable
data class AttentionItem(
    val key: String = "",
    val kind: String = "",
    val severity: String = "info",
    val notify: Boolean = false,
    val title: String = "",
    val subtitle: String = "",
    val timestamp: String = "",
    @SerialName("project_id") val projectId: String? = null,
    @SerialName("project_name") val projectName: String? = null,
    @SerialName("run_id") val runId: String? = null,
    @SerialName("pr_number") val prNumber: Int? = null,
    @SerialName("pr_url") val prUrl: String? = null,
    @SerialName("task_id") val taskId: String? = null,
    /** MCP confirmation token (`mcp_confirmation` items only). */
    val token: String? = null,
    @SerialName("snoozed_until") val snoozedUntil: String? = null,
    val dismissed: Boolean = false
)

@Serializable
data class AttentionSnapshot(
    val items: List<AttentionItem> = emptyList(),
    @SerialName("active_count") val activeCount: Int = 0,
    @SerialName("passive_count") val passiveCount: Int = 0,
    @SerialName("total_count") val totalCount: Int = 0,
    @SerialName("snoozed_count") val snoozedCount: Int = 0,
    @SerialName("updated_at") val updatedAt: String = ""
)

@Serializable
data class AttentionActionResponse(
    val ok: Boolean = false,
    val snapshot: AttentionSnapshot = AttentionSnapshot()
)

@Serializable
data class EndDonePreviewItem(
    @SerialName("run_id") val runId: String = "",
    val title: String = "",
    val done: Boolean = false,
    val confidence: Double = 0.0,
    val reason: String = ""
)

@Serializable
data class EndDonePreviewResponse(val runs: List<EndDonePreviewItem> = emptyList())

@Serializable
data class EndDoneResult(
    @SerialName("run_id") val runId: String = "",
    val ended: Boolean = false,
    val message: String = ""
)

@Serializable
data class EndDoneResponse(val ended: Int = 0, val results: List<EndDoneResult> = emptyList())

@Serializable
data class ScheduledRoutine(
    val id: String = "",
    val name: String = "",
    val description: String = "",
    val kind: String = "prompt",
    @SerialName("skill_id") val skillId: String? = null,
    @SerialName("slack_recipient_label") val slackRecipientLabel: String? = null,
    @SerialName("make_target") val makeTarget: String? = null,
    @SerialName("schedule_preset") val schedulePreset: String = "cron",
    @SerialName("cron_expr") val cronExpr: String = "",
    val enabled: Int = 0,
    val builtin: Int = 0,
    @SerialName("last_run_at") val lastRunAt: String? = null,
    @SerialName("last_run_id") val lastRunId: String? = null,
    @SerialName("last_status") val lastStatus: String? = null,
    @SerialName("next_run_at") val nextRunAt: String? = null
)

@Serializable
data class JevUsage(
    val enabled: Boolean = false,
    val available: Boolean = false,
    @SerialName("calls_24h") val calls24h: Int = 0,
    @SerialName("cached_24h") val cached24h: Int = 0,
    @SerialName("errors_24h") val errors24h: Int = 0,
    @SerialName("tokens_24h") val tokens24h: Long = 0L,
    @SerialName("cost_usd_24h") val costUsd24h: Double = 0.0
)

@Serializable
data class ProjectRecord(
    val id: String = "",
    val name: String = "",
    val path: String = "",
    val kind: String = "repo",
    @SerialName("parent_product_id") val parentProductId: String? = null,
    @SerialName("github_repo") val githubRepo: String? = null,
    val pinned: Int = 0,
    @SerialName("created_at") val createdAt: String = ""
)

@Serializable
data class WorktreeEntry(
    val path: String = "",
    val head: String? = null,
    val branch: String? = null
)

@Serializable
data class GitStatusInfo(
    val branch: String = "",
    @SerialName("dirty_count") val dirtyCount: Int = 0,
    val worktrees: List<WorktreeEntry> = emptyList()
)

@Serializable
data class ProjectCleanupConfig(
    @SerialName("allow_library_cleanup") val allowLibraryCleanup: Boolean = false,
    @SerialName("clean_node") val cleanNode: Boolean = true,
    @SerialName("clean_flutter") val cleanFlutter: Boolean = true,
    @SerialName("clean_rust") val cleanRust: Boolean = true,
    @SerialName("clean_gradle") val cleanGradle: Boolean = true,
    @SerialName("clean_php") val cleanPhp: Boolean = true,
    @SerialName("clean_python") val cleanPython: Boolean = true
)

@Serializable
data class ReleaseReadiness(
    @SerialName("head_branch") val headBranch: String = "staging",
    @SerialName("base_branch") val baseBranch: String = "master",
    val ahead: Int = 0,
    val behind: Int = 0
)

@Serializable
data class RepoSummaryInfo(
    val name: String = "",
    val role: String? = null,
    @SerialName("github_repo") val githubRepo: String? = null,
    val path: String = "",
    val exists: Boolean = true,
    @SerialName("is_docs_repo") val isDocsRepo: Boolean = false,
    val git: GitStatusInfo? = null,
    val branches: List<String> = emptyList(),
    @SerialName("release_readiness") val releaseReadiness: ReleaseReadiness? = null
)

@Serializable
data class ProjectSummaryResponse(
    @SerialName("project_id") val projectId: String = "",
    val repos: List<RepoSummaryInfo> = emptyList(),
    val coordinators: List<CoordinatorRunSummary> = emptyList(),
    @SerialName("active_runs") val activeRuns: List<RunRecord> = emptyList(),
    @SerialName("active_pty_sessions") val activePtySessions: List<PtySessionInfo> = emptyList(),
    @SerialName("cleanup_config") val cleanupConfig: ProjectCleanupConfig = ProjectCleanupConfig()
)

@Serializable
data class ProjectEpicSummary(
    val number: Int = 0,
    val title: String = "",
    val url: String = "",
    @SerialName("github_repo") val githubRepo: String = "",
    @SerialName("updated_at") val updatedAt: String = "",
    val labels: List<String> = emptyList(),
    @SerialName("total_children") val totalChildren: Int = 0,
    @SerialName("completed_children") val completedChildren: Int = 0,
    @SerialName("open_children") val openChildren: Int = 0,
    @SerialName("child_numbers") val childNumbers: List<Int> = emptyList(),
    val source: String = "sub_issues"
)

@Serializable
data class ProjectGitActionResult(
    val ok: Boolean = true,
    val action: String = "",
    @SerialName("repo_path") val repoPath: String = "",
    val output: String = "",
    val git: GitStatusInfo? = null,
    val branches: List<String> = emptyList(),
    @SerialName("release_readiness") val releaseReadiness: ReleaseReadiness? = null
)

// ---- Git panel (`/api/projects/{id}/git/*`) ----

@Serializable
data class GitFileChange(
    val path: String = "",
    @SerialName("orig_path") val origPath: String? = null,
    /** Staged status letter, "." for none; "?" untracked. */
    val index: String = ".",
    /** Work-tree status letter, "." for none. */
    val worktree: String = ".",
    val conflicted: Boolean = false,
    val untracked: Boolean = false
)

@Serializable
data class GitBranchInfo(
    val name: String = "",
    @SerialName("is_remote") val isRemote: Boolean = false,
    @SerialName("is_current") val isCurrent: Boolean = false,
    val upstream: String? = null,
    val ahead: Int = 0,
    val behind: Int = 0,
    val gone: Boolean = false,
    val sha: String = "",
    val date: String = "",
    val author: String = "",
    val subject: String = "",
    val merged: Boolean = false,
    @SerialName("worktree_path") val worktreePath: String? = null
)

@Serializable
data class GitStashEntry(
    val index: Int = 0,
    val name: String = "",
    val date: String = "",
    val message: String = ""
)

@Serializable
data class GitCommitInfo(
    val sha: String = "",
    val short: String = "",
    val author: String = "",
    val date: String = "",
    val refs: String = "",
    val subject: String = ""
)

@Serializable
data class GitOverview(
    @SerialName("repo_path") val repoPath: String = "",
    val branch: String? = null,
    val head: String = "",
    val upstream: String? = null,
    val ahead: Int = 0,
    val behind: Int = 0,
    val operation: String? = null,
    @SerialName("default_branch") val defaultBranch: String? = null,
    val remotes: List<String> = emptyList(),
    val files: List<GitFileChange> = emptyList(),
    val branches: List<GitBranchInfo> = emptyList(),
    val stashes: List<GitStashEntry> = emptyList(),
    val commits: List<GitCommitInfo> = emptyList(),
    val worktrees: List<WorktreeEntry> = emptyList(),
    val busy: Boolean = false
)

@Serializable
data class GitOpRequest(
    val op: String,
    @SerialName("repo_path") val repoPath: String? = null,
    val branch: String? = null,
    val from: String? = null,
    val paths: List<String>? = null,
    val message: String? = null,
    val index: Int? = null,
    val force: Boolean? = null,
    val checkout: Boolean? = null,
    val mode: String? = null,
    val amend: Boolean? = null,
    @SerialName("include_untracked") val includeUntracked: Boolean? = null
)

@Serializable
data class GitOpResult(
    val ok: Boolean = false,
    val op: String = "",
    val output: String = "",
    val overview: GitOverview? = null
)

@Serializable
data class GitDiffResult(
    val diff: String = "",
    val truncated: Boolean = false
)

// ---- Agent plan usage (`/api/agents/usage`) ----

@Serializable
data class AgentUsageWindow(
    /** "5h" | "7d" | "30d" */
    val window: String = "",
    @SerialName("used_percent") val usedPercent: Double = 0.0,
    @SerialName("resets_at") val resetsAt: String? = null
)

@Serializable
data class AgentUsageScoped(
    val label: String = "",
    @SerialName("used_percent") val usedPercent: Double = 0.0,
    @SerialName("resets_at") val resetsAt: String? = null
)

@Serializable
data class AgentUsageGroup(
    val name: String = "",
    val windows: List<AgentUsageWindow> = emptyList(),
    val scoped: List<AgentUsageScoped> = emptyList()
)

@Serializable
data class AgentUsage(
    val agent: String = "",
    val label: String = "",
    val groups: List<AgentUsageGroup> = emptyList(),
    @SerialName("fetched_at") val fetchedAt: String? = null,
    val source: String? = null,
    val error: String? = null
)

@Serializable
data class AgentsUsageSnapshot(
    val agents: List<AgentUsage> = emptyList(),
    @SerialName("checked_at") val checkedAt: String = "",
    @SerialName("warning_at") val warningAt: Double = 75.0,
    @SerialName("critical_at") val criticalAt: Double = 90.0
)

@Serializable
data class TokenHarborUsage(
    val configured: Boolean = false,
    @SerialName("plan_name") val planName: String? = null,
    @SerialName("plan_used_pct") val planUsedPct: Double? = null,
    @SerialName("plan_exhausted") val planExhausted: Boolean = false,
    @SerialName("free_used_pct") val freeUsedPct: Double? = null,
    @SerialName("free_exhausted") val freeExhausted: Boolean = false,
    @SerialName("free_disabled") val freeDisabled: Boolean = false,
    @SerialName("reset_at") val resetAt: String? = null
)

/** The spend/allowance slice of `/api/frontdoor/hermes/status` the usage screen shows. */
@Serializable
data class HermesUsageLite(
    val providers: List<HermesProviderLite> = emptyList(),
    @SerialName("monthly_spend_usd") val monthlySpendUsd: Double = 0.0,
    @SerialName("monthly_budget_usd") val monthlyBudgetUsd: Double = 0.0,
    @SerialName("daily_spend_usd") val dailySpendUsd: Double = 0.0,
    @SerialName("daily_budget_usd") val dailyBudgetUsd: Double = 0.0,
    val tokenharbor: TokenHarborUsage = TokenHarborUsage()
)

@Serializable
data class CleanupWorktreeCandidate(
    @SerialName("repo_path") val repoPath: String = "",
    @SerialName("repo_name") val repoName: String = "",
    @SerialName("worktree_path") val worktreePath: String = "",
    val branch: String? = null,
    val reason: String = "",
    @SerialName("pr_number") val prNumber: Int? = null,
    @SerialName("dirty_count") val dirtyCount: Int = 0,
    @SerialName("coordinator_active") val coordinatorActive: Boolean = false,
    @SerialName("safe_to_remove") val safeToRemove: Boolean = true,
    @SerialName("size_bytes") val sizeBytes: Long = 0L
)

@Serializable
data class CleanupIssueCandidate(
    @SerialName("github_repo") val githubRepo: String = "",
    @SerialName("issue_number") val issueNumber: Int = 0,
    @SerialName("issue_title") val issueTitle: String = "",
    @SerialName("pr_number") val prNumber: Int = 0,
    @SerialName("pr_title") val prTitle: String = "",
    @SerialName("pr_base_branch") val prBaseBranch: String = "",
    @SerialName("pr_merged_at") val prMergedAt: String = ""
)

@Serializable
data class CleanupCacheCandidate(
    val id: String = "",
    @SerialName("repo_path") val repoPath: String = "",
    @SerialName("repo_name") val repoName: String = "",
    val ecosystem: String = "",
    val label: String = "",
    val paths: List<String> = emptyList(),
    @SerialName("use_flutter_clean") val useFlutterClean: Boolean = false,
    @SerialName("size_bytes") val sizeBytes: Long = 0L,
    @SerialName("allowed_by_config") val allowedByConfig: Boolean = false
)

@Serializable
data class CleanupPreviewResponse(
    @SerialName("project_id") val projectId: String = "",
    val config: ProjectCleanupConfig = ProjectCleanupConfig(),
    val worktrees: List<CleanupWorktreeCandidate> = emptyList(),
    val issues: List<CleanupIssueCandidate> = emptyList(),
    val caches: List<CleanupCacheCandidate> = emptyList(),
    @SerialName("total_reclaimable_bytes") val totalReclaimableBytes: Long = 0L
)

@Serializable
data class CleanupWorktreeTarget(
    @SerialName("repo_path") val repoPath: String,
    @SerialName("worktree_path") val worktreePath: String,
    val branch: String? = null,
    val force: Boolean = false
)

@Serializable
data class CleanupIssueTarget(
    @SerialName("github_repo") val githubRepo: String,
    @SerialName("issue_number") val issueNumber: Int,
    @SerialName("pr_number") val prNumber: Int? = null
)

@Serializable
data class CleanupRunReq(
    val worktrees: List<CleanupWorktreeTarget> = emptyList(),
    val issues: List<CleanupIssueTarget> = emptyList(),
    @SerialName("cache_ids") val cacheIds: List<String> = emptyList()
)

@Serializable
data class CleanupRunResult(
    @SerialName("removed_worktrees") val removedWorktrees: List<String> = emptyList(),
    @SerialName("closed_issues") val closedIssues: List<String> = emptyList(),
    @SerialName("cleaned_caches") val cleanedCaches: List<String> = emptyList(),
    @SerialName("reclaimed_bytes") val reclaimedBytes: Long = 0L,
    val errors: List<String> = emptyList()
)

@Serializable
data class SkillSummary(
    val id: String = "",
    val name: String = "",
    val namespace: String = "",
    val command: String = "",
    val description: String = "",
    @SerialName("argument_hint") val argumentHint: String = "",
    val category: String = "",
    @SerialName("source_path") val sourcePath: String = ""
)

@Serializable
data class SkillInfo(
    val id: String = "",
    val name: String = "",
    val namespace: String = "",
    val command: String = "",
    val description: String = "",
    @SerialName("argument_hint") val argumentHint: String = "",
    val category: String = "",
    @SerialName("source_path") val sourcePath: String = "",
    val body: String = ""
)

@Serializable
data class PinnedAction(
    val id: String = "",
    val title: String = "",
    @SerialName("skill_id") val skillId: String = "",
    val engine: String = "claude",
    @SerialName("project_id") val projectId: String? = null,
    @SerialName("permission_mode") val permissionMode: String = "auto",
    @SerialName("default_args") val defaultArgs: String? = null
)

@Serializable
data class LabelInfo(val name: String? = null, val color: String? = null)

@Serializable
data class LoginInfo(val login: String? = null)

@Serializable
data class GitHubIssue(
    val number: Int = 0,
    val title: String = "",
    val state: String = "OPEN",
    val url: String = "",
    val body: String? = null,
    val updatedAt: String = "",
    val labels: List<LabelInfo> = emptyList(),
    val assignees: List<LoginInfo> = emptyList(),
    @SerialName("github_repo") val githubRepo: String = "",
    @SerialName("coordinator_claimed") val coordinatorClaimed: Boolean = false
)

@Serializable
data class GitHubIssueComment(
    val id: String? = null,
    val author: LoginInfo? = null,
    val authorAssociation: String? = null,
    val body: String = "",
    val createdAt: String = "",
    val url: String? = null
)

@Serializable
data class MilestoneInfo(
    val title: String = ""
)

@Serializable
data class GitHubIssueDetail(
    val number: Int = 0,
    val title: String = "",
    val state: String = "OPEN",
    val stateReason: String? = null,
    val url: String = "",
    val body: String? = null,
    val createdAt: String = "",
    val updatedAt: String = "",
    val author: LoginInfo? = null,
    val labels: List<LabelInfo> = emptyList(),
    val assignees: List<LoginInfo> = emptyList(),
    val milestone: MilestoneInfo? = null,
    @SerialName("github_repo") val githubRepo: String = "",
    val comments: List<GitHubIssueComment> = emptyList()
)

@Serializable
data class PrCheck(
    val name: String? = null,
    val context: String? = null,
    val status: String? = null,
    val conclusion: String? = null,
    val state: String? = null
)

@Serializable
data class GitHubPr(
    val number: Int = 0,
    val title: String = "",
    val state: String = "OPEN",
    val isDraft: Boolean = false,
    val headRefName: String = "",
    val baseRefName: String = "",
    val reviewDecision: String? = null,
    val url: String = "",
    val updatedAt: String = "",
    val author: LoginInfo? = null,
    val statusCheckRollup: List<PrCheck>? = null,
    val additions: Int? = null,
    val deletions: Int? = null,
    val mergeable: String? = null,
    @SerialName("github_repo") val githubRepo: String = ""
)

@Serializable
data class PrReviewItem(
    val id: String? = null,
    val author: LoginInfo? = null,
    val state: String? = null,
    val body: String? = null,
    val submittedAt: String? = null
)

@Serializable
data class PrCommentItem(
    val id: String? = null,
    val author: LoginInfo? = null,
    val body: String? = null,
    val createdAt: String? = null
)

@Serializable
data class PrDetailInner(
    val number: Int = 0,
    val title: String = "",
    val body: String? = null,
    val state: String = "OPEN",
    val isDraft: Boolean = false,
    val headRefName: String = "",
    val baseRefName: String = "",
    val headRefOid: String? = null,
    val reviewDecision: String? = null,
    val url: String = "",
    val author: LoginInfo? = null,
    val statusCheckRollup: List<PrCheck>? = null,
    val reviews: List<PrReviewItem>? = null,
    val comments: List<PrCommentItem>? = null,
    val mergeable: String? = null,
    val mergeStateStatus: String? = null,
    val additions: Int? = null,
    val deletions: Int? = null
)

@Serializable
data class DiffLine(
    val kind: String = "context",
    @SerialName("old_line") val oldLine: Int? = null,
    @SerialName("new_line") val newLine: Int? = null,
    val content: String = ""
)

@Serializable
data class DiffHunk(
    val header: String = "",
    val lines: List<DiffLine> = emptyList()
)

@Serializable
data class DiffFile(
    @SerialName("old_path") val oldPath: String = "",
    @SerialName("new_path") val newPath: String = "",
    val status: String = "",
    val additions: Int = 0,
    val deletions: Int = 0,
    val hunks: List<DiffHunk> = emptyList()
)

@Serializable
data class PrDetailResponse(
    val detail: PrDetailInner = PrDetailInner(),
    @SerialName("diff_files") val diffFiles: List<DiffFile> = emptyList(),
    @SerialName("github_repo") val githubRepo: String = ""
)

@Serializable
data class QuestionOption(
    val label: String = "",
    val description: String? = null
)

@Serializable
data class QuestionItem(
    val question: String = "",
    val header: String? = null,
    val options: List<QuestionOption> = emptyList(),
    @SerialName("multi_select") val multiSelect: Boolean = false
)

@Serializable
data class PendingQuestion(
    val source: String = "",
    val question: String = "",
    val options: List<QuestionOption> = emptyList(),
    val questions: List<QuestionItem> = emptyList(),
    val current: Int = 0,
    @SerialName("multi_select") val multiSelect: Boolean = false
)

@Serializable
data class RunRecord(
    val id: String = "",
    @SerialName("project_id") val projectId: String? = null,
    @SerialName("repo_path") val repoPath: String = "",
    @SerialName("skill_id") val skillId: String? = null,
    val title: String = "",
    val prompt: String = "",
    val engine: String = "claude",
    val mode: String = "",
    @SerialName("permission_mode") val permissionMode: String = "auto",
    val status: String = "running",
    @SerialName("issue_number") val issueNumber: Int? = null,
    @SerialName("github_repo") val githubRepo: String? = null,
    @SerialName("pr_number") val prNumber: Int? = null,
    @SerialName("pending_question_json") val pendingQuestionJson: String? = null,
    @SerialName("exit_code") val exitCode: Int? = null,
    @SerialName("created_at") val createdAt: String = "",
    @SerialName("pty_session_id") val ptySessionId: String? = null,
    val activity: String? = null,
    @SerialName("host_name") val hostName: String? = null,
    @SerialName("host_state") val hostState: String? = null
)

@Serializable
data class RunEventRecord(
    val id: Long = 0,
    @SerialName("run_id") val runId: String = "",
    val seq: Long = 0,
    @SerialName("event_type") val eventType: String = "",
    @SerialName("payload_json") val payloadJson: String = "{}",
    @SerialName("created_at") val createdAt: String = ""
)

@Serializable
data class FrontdoorAttachment(
    val id: String = "",
    val name: String? = null,
    val path: String = "",
    val url: String = ""
)

@Serializable
data class FrontdoorHandoffResponse(
    val run: RunRecord? = null
)

@Serializable
data class FrontdoorCreateResponse(
    val chat: RunRecord = RunRecord()
)

@Serializable
data class QuestionHintResponse(
    @SerialName("likely_option") val likelyOption: String? = null,
    val confidence: Double = 0.0
)

@Serializable
data class ConfirmationRecord(
    val token: String = "",
    val tool: String = "",
    val summary: String = "",
    val status: String = "pending",
    @SerialName("risk_level") val riskLevel: Double? = null,
    @SerialName("risk_confidence") val riskConfidence: Double? = null,
    val args: kotlinx.serialization.json.JsonElement? = null
)

@Serializable
data class HermesProviderLite(val provider: String = "", val configured: Boolean = false)

@Serializable
data class HermesCustomLite(
    val enabled: Boolean = false,
    val active: Boolean = false,
    @SerialName("base_url") val baseUrl: String? = null,
    val model: String? = null,
    @SerialName("key_configured") val keyConfigured: Boolean = false,
    val warning: String? = null
)

@Serializable
data class HermesStatusLite(
    val installed: Boolean = false,
    val providers: List<HermesProviderLite> = emptyList(),
    val custom: HermesCustomLite = HermesCustomLite()
)

@Serializable
data class HermesSkillEntry(val name: String = "", val description: String = "")

@Serializable
data class CoordinatorSessionInfo(
    @SerialName("run_id") val runId: String = "",
    @SerialName("pty_id") val ptyId: String? = null,
    val alive: Boolean = false
)

@Serializable
data class CoordinatorChildRun(
    val name: String = "",
    val path: String = ""
)

@Serializable
data class CoordinatorRunConfig(
    val source: String? = null,
    val destination: String? = null,
    @SerialName("implement_skill") val implementSkill: String? = null,
    val product: String? = null,
    @SerialName("auto_merge") val autoMerge: Boolean = false,
    @SerialName("merge_gate") val mergeGate: String? = null,
    val grind: Boolean = false,
    @SerialName("grind_mode") val grindMode: String? = null,
    @SerialName("push_queue") val pushQueue: Boolean = false,
    @SerialName("round_robin") val roundRobin: Boolean = false,
    val refine: Boolean = false,
    @SerialName("parent_engine") val parentEngine: String = "claude",
    @SerialName("implement_engine") val implementEngine: String? = null,
    @SerialName("implement_model") val implementModel: String? = null,
    @SerialName("grind_engine") val grindEngine: String? = null,
    @SerialName("refine_engine") val refineEngine: String? = null,
    /** Roles that name their own agent instead of following the coordinator. */
    @SerialName("own_engines") val ownEngines: List<String> = emptyList(),
    val note: String? = null
) {
    val implementAgent: String get() = implementEngine ?: parentEngine
    val grindAgent: String get() = grindEngine ?: parentEngine
    val refineAgent: String get() = refineEngine ?: parentEngine
}

@Serializable
data class CoordinatorBlockedAgent(
    val agent: String = "",
    val since: Long? = null,
    val reason: String = "",
    val tag: String = ""
)

@Serializable
data class CoordinatorRefine(
    val number: String = "",
    val tag: String = "",
    val repo: String? = null,
    val title: String? = null,
    val status: String? = null,
    val state: String? = null,
    val started: Long? = null,
    @SerialName("session_id") val sessionId: String? = null,
    @SerialName("last_message") val lastMessage: String? = null,
    @SerialName("waiting_since") val waitingSince: Long? = null,
    val engine: String? = null,
    @SerialName("asks_owner") val asksOwner: Boolean = false,
    @SerialName("agent_blocked") val agentBlocked: Boolean = false,
    @SerialName("needs_you") val needsYou: Boolean = false
)

/** One entry of `/api/agents`; cc-profile accounts have ids like `claude:box`. */
@Serializable
data class AgentInfo(
    val id: String = "",
    val label: String = ""
)

@Serializable
data class CoordinatorPollStats(
    val calls: Long? = null,
    val last: Long? = null,
    @SerialName("last_ok") val lastOk: Long? = null,
    val result: String? = null,
    val every: Long? = null
)

@Serializable
data class CoordinatorQueueEntry(
    val number: String = "",
    val verdict: String = "",
    val title: String = "",
    val tag: String = "",
    val repo: String? = null
)

@Serializable
data class CoordinatorPrInfo(
    val state: String? = null,
    val merged: Boolean? = null,
    val mergeable: String? = null,
    val review: String? = null,
    val checks: String? = null,
    val head: String? = null,
    val reviews: Int? = null,
    val activity: Long? = null
)

@Serializable
data class CoordinatorGrindInfo(
    val state: String? = null,
    val started: Long? = null,
    val attempts: Int? = null,
    @SerialName("session_id") val sessionId: String? = null,
    @SerialName("last_message") val lastMessage: String? = null,
    @SerialName("exit_code") val exitCode: String? = null,
    val engine: String? = null
)

@Serializable
data class CoordinatorIssue(
    val number: String = "",
    val tag: String = "",
    val repo: String? = null,
    val title: String? = null,
    val status: String? = null,
    val state: String? = null,
    val section: String = "",
    val stage: Int = 1,
    @SerialName("needs_you") val needsYou: Boolean = false,
    @SerialName("needs_you_reason") val needsYouReason: String? = null,
    @SerialName("jev_waiting") val jevWaiting: Double? = null,
    @SerialName("holds_slot") val holdsSlot: Boolean = false,
    val pr: Int? = null,
    @SerialName("pr_info") val prInfo: CoordinatorPrInfo? = null,
    val gate: String? = null,
    @SerialName("gate_met") val gateMet: Boolean? = null,
    @SerialName("session_id") val sessionId: String? = null,
    @SerialName("window_id") val windowId: String? = null,
    @SerialName("last_message") val lastMessage: String? = null,
    val turns: Int? = null,
    val started: Long? = null,
    val ended: Long? = null,
    @SerialName("held_since") val heldSince: Long? = null,
    @SerialName("hold_left_secs") val holdLeftSecs: Long? = null,
    @SerialName("waiting_since") val waitingSince: Long? = null,
    @SerialName("state_age_secs") val stateAgeSecs: Long? = null,
    @SerialName("grind_ok") val grindOk: String? = null,
    @SerialName("grind_retries") val grindRetries: Int? = null,
    @SerialName("grind_left") val grindLeft: Int? = null,
    @SerialName("merge_anyway") val mergeAnyway: Boolean = false,
    @SerialName("no_automerge") val noAutomerge: Boolean = false,
    @SerialName("merge_failed") val mergeFailed: String? = null,
    @SerialName("merged_by_coordinator") val mergedByCoordinator: String? = null,
    val grind: CoordinatorGrindInfo? = null,
    val engine: String? = null,
    @SerialName("asks_owner") val asksOwner: Boolean = false,
    @SerialName("agent_blocked") val agentBlocked: Boolean = false
)

@Serializable
data class CoordinatorEvent(
    val time: String = "",
    val kind: String = "",
    val issue: String? = null,
    val message: String = "",
    val tag: String = ""
)

@Serializable
data class CoordinatorPushQueue(
    @SerialName("owner_issue") val ownerIssue: String? = null,
    @SerialName("owner_other_run") val ownerOtherRun: String? = null,
    @SerialName("owner_since") val ownerSince: Long? = null,
    val waiting: List<JsonArray> = emptyList(),
    val recent: List<JsonArray> = emptyList()
)

@Serializable
data class CoordinatorRunSummary(
    @SerialName("coordinator_session") val coordinatorSession: CoordinatorSessionInfo? = null,
    val id: String = "",
    @SerialName("repo_dir") val repoDir: String = "",
    val repo: String? = null,
    @SerialName("launch_path") val launchPath: String? = null,
    @SerialName("max_slots") val maxSlots: Int? = null,
    val started: String? = null,
    @SerialName("is_live") val isLive: Boolean = false,
    @SerialName("loop_state") val loopState: String = "",
    val terminal: String? = null,
    @SerialName("loop_pid") val loopPid: Int? = null,
    @SerialName("poll_calls") val pollCalls: Long? = null,
    @SerialName("poll_result") val pollResult: String? = null,
    @SerialName("queued_issues") val queuedIssues: List<String> = emptyList(),
    @SerialName("recent_events") val recentEvents: List<String> = emptyList(),
    @SerialName("run_path") val runPath: String = "",
    val config: CoordinatorRunConfig = CoordinatorRunConfig(),
    val poll: CoordinatorPollStats = CoordinatorPollStats(),
    val queue: List<CoordinatorQueueEntry> = emptyList(),
    val issues: List<CoordinatorIssue> = emptyList(),
    val refines: List<CoordinatorRefine> = emptyList(),
    @SerialName("blocked_agents") val blockedAgents: List<CoordinatorBlockedAgent> = emptyList(),
    val events: List<CoordinatorEvent> = emptyList(),
    val push: CoordinatorPushQueue? = null,
    val relaunch: List<String> = emptyList(),
    @SerialName("pull_held") val pullHeld: String? = null,
    val children: List<CoordinatorChildRun> = emptyList(),
    @SerialName("hold_secs") val holdSecs: Long = 0,
    val now: Long = 0
)

@Serializable
data class ProxyAttachment(
    val id: String = "",
    @SerialName("repo_dir") val repoDir: String = "",
    @SerialName("coord_run_id") val coordRunId: String = "",
    @SerialName("run_id") val runId: String = "",
    @SerialName("pty_id") val ptyId: String? = null,
    val status: String = "detached",
    @SerialName("attached_at") val attachedAt: String = "",
    @SerialName("detached_at") val detachedAt: String? = null,
    @SerialName("detach_reason") val detachReason: String? = null,
    @SerialName("log_path") val logPath: String = ""
)

@Serializable
data class ProxyDecision(
    @SerialName("proxy_id") val proxyId: String = "",
    val id: String = "",
    @SerialName("received_at") val receivedAt: String = "",
    val issue: String? = null,
    val pr: String? = null,
    val question: String = "",
    val options: List<String> = emptyList(),
    @SerialName("asker_rec") val askerRec: String? = null,
    @SerialName("jev_choice") val jevChoice: String? = null,
    @SerialName("jev_p") val jevP: Double? = null,
    val opus: String? = null,
    val decision: String = "",
    val why: String = "",
    @SerialName("answered_at") val answeredAt: String? = null
)

@Serializable
data class CoordinatorProxyView(
    val eligible: Boolean = false,
    @SerialName("ineligible_reason") val ineligibleReason: String? = null,
    val active: ProxyAttachment? = null,
    val attachments: List<ProxyAttachment> = emptyList(),
    val decisions: List<ProxyDecision> = emptyList(),
    @SerialName("skipped_lines") val skippedLines: Int = 0
)

@Serializable
data class CoordinatorDefaultsResponse(
    val installed: Boolean = false,
    @SerialName("default_terminal") val defaultTerminal: String? = null,
    /** Agents implement panes can run. */
    val engines: List<String> = emptyList()
)

@Serializable
data class CreateCoordinatorRequest(
    @SerialName("project_id") val projectId: String,
    val source: String,
    val destination: String? = null,
    val max: Int = 3,
    val grind: Boolean = false,
    @SerialName("grind_mode") val grindMode: String? = null,
    @SerialName("auto_merge") val autoMerge: Boolean = false,
    @SerialName("merge_gate") val mergeGate: String? = null,
    @SerialName("require_up_to_date") val requireUpToDate: Boolean = false,
    @SerialName("push_queue") val pushQueue: Boolean = false,
    @SerialName("round_robin") val roundRobin: Boolean = false,
    @SerialName("dry_run") val dryRun: Boolean = false,
    val start: Boolean = true,
    val terminal: String = "herdr",
    @SerialName("attach_proxy") val attachProxy: Boolean = false,
    val refine: Boolean = false,
    @SerialName("parent_engine") val parentEngine: String? = null,
    val engine: String? = null,
    @SerialName("engine_model") val engineModel: String? = null,
    @SerialName("grind_engine") val grindEngine: String? = null,
    @SerialName("refine_engine") val refineEngine: String? = null
)

@Serializable
data class CreateCoordinatorResponse(
    val status: String = "",
    val output: String = "",
    @SerialName("run_path") val runPath: String? = null,
    @SerialName("last_destination") val lastDestination: String? = null,
    @SerialName("started_pid") val startedPid: Int? = null,
    @SerialName("start_error") val startError: String? = null,
    val terminal: String? = null,
    @SerialName("coordinator_session_run_id") val coordinatorSessionRunId: String? = null,
    @SerialName("coordinator_session_error") val coordinatorSessionError: String? = null,
    @SerialName("proxy_id") val proxyId: String? = null,
    @SerialName("proxy_error") val proxyError: String? = null
)

@Serializable
data class CoordinatorActionResponse(
    val ok: Boolean = false,
    val message: String? = null,
    val pid: Int? = null,
    val terminal: String? = null
)

@Serializable
data class PtySessionInfo(
    val id: String = "",
    val backend: String = "local",
    val cwd: String = "",
    val command: String = "shell",
    val name: String? = null,
    val state: String = "",
    val status: String? = null,
    @SerialName("where_label") val whereLabel: String? = null,
    @SerialName("created_at") val createdAt: String = "",
    @SerialName("run_id") val runId: String? = null
)

@Serializable
data class QuickNote(
    val id: String = "",
    val title: String = "",
    val body: String = "",
    val tags: List<String> = emptyList(),
    @SerialName("manual_tags") val manualTags: List<String> = emptyList(),
    val color: String = "none",
    val pinned: Boolean = false,
    val archived: Boolean = false,
    @SerialName("trashed_at") val trashedAt: String? = null,
    @SerialName("created_at") val createdAt: String = "",
    @SerialName("updated_at") val updatedAt: String = ""
)

@Serializable
data class TskStep(
    val id: String? = null,
    @SerialName("short_id") val shortId: String = "",
    val text: String = "",
    val done: Boolean = false
)

@Serializable
data class TskReplyItem(
    val by: String = "",
    val text: String = ""
)

@Serializable
data class TskCheck(
    val text: String = "",
    val state: String = "open"
)

@Serializable
data class TskBlock(
    val why: String? = null,
    val needs: String? = null,
    val options: List<String>? = null,
    val on: String? = null,
    val by: String? = null,
    val answered: Boolean? = null,
    val replies: List<TskReplyItem>? = null
)

@Serializable
data class TskReview(
    val round: Int? = null,
    val done: String? = null,
    val next: String? = null,
    val on: String? = null,
    val checks: List<TskCheck>? = null,
    val feedback: List<TskReplyItem>? = null
)

@Serializable
data class TskSuggestion(
    val project: String? = null,
    @SerialName("project_confidence") val projectConfidence: Double? = null,
    val thread: String? = null,
    @SerialName("thread_confidence") val threadConfidence: Double? = null
)

@Serializable
data class TskSuggestResponse(
    val suggestion: TskSuggestion? = null
)

/** A timed reminder on a tsk task (Workbench-owned; `/api/tsk/reminders`). */
@Serializable
data class TskReminder(
    val id: String = "",
    @SerialName("task_id") val taskId: String = "",
    @SerialName("task_number") val taskNumber: Int? = null,
    @SerialName("task_title") val taskTitle: String = "",
    @SerialName("remind_at") val remindAt: String = "",
    val note: String = "",
    /** scheduled | due | snoozed | done */
    val state: String = "scheduled"
)

@Serializable
data class TskTask(
    val id: String = "",
    val number: Int = 0,
    val title: String = "",
    val notes: String? = null,
    val status: String = "open",
    val project: String? = null,
    val thread: String? = null,
    val assignee: String? = null,
    val due: String? = null,
    val steps: List<TskStep>? = null,
    @SerialName("steps_done") val stepsDone: Int? = null,
    @SerialName("steps_total") val stepsTotal: Int? = null,
    val block: TskBlock? = null,
    val review: TskReview? = null
)

@Serializable
data class NoteEntry(
    val path: String = "",
    @SerialName("rel_path") val relPath: String = "",
    val name: String = "",
    val folder: String = "",
    @SerialName("modified_at") val modifiedAt: String = "",
    @SerialName("meeting_title") val meetingTitle: String? = null,
    @SerialName("meeting_date") val meetingDate: String? = null,
    val preview: String = ""
)

@Serializable
data class NoteFileResponse(
    val path: String = "",
    val content: String = ""
)

@Serializable
data class SlackTemplateSuggestion(
    val state: String = "suggested",
    val visible: Boolean = true,
    val reason: String? = null,
    @SerialName("sends_today") val sendsToday: Int = 0,
    @SerialName("triggered_by_id") val triggeredById: String? = null,
    @SerialName("triggered_by_name") val triggeredByName: String? = null,
    @SerialName("triggered_at") val triggeredAt: String? = null
)

@Serializable
data class SlackTemplate(
    val id: String = "",
    val name: String = "",
    val category: String = "",
    @SerialName("recipient_id") val recipientId: String = "",
    @SerialName("recipient_label") val recipientLabel: String = "",
    @SerialName("body_template") val bodyTemplate: String = "",
    val suggestion: SlackTemplateSuggestion? = null
)

@Serializable
data class SlackSearchResult(
    val id: String = "",
    val label: String = "",
    val kind: String = "channel",
    val extra: String? = null
)

@Serializable
data class SlackDirectory(
    val items: List<SlackSearchResult> = emptyList(),
    @SerialName("updated_at") val updatedAt: String? = null,
    val refreshing: Boolean = false
)

@Serializable
data class SlackSendLog(
    val id: String = "",
    @SerialName("recipient_id") val recipientId: String = "",
    @SerialName("recipient_label") val recipientLabel: String = "",
    val body: String = "",
    val status: String = "",
    @SerialName("error_text") val errorText: String? = null,
    @SerialName("sent_at") val sentAt: String = ""
)

@Serializable
data class VibexpScope(
    @SerialName("team_id") val teamId: String? = null,
    @SerialName("project_id") val projectId: String? = null,
    val reason: String? = null,
    @SerialName("github_repo") val githubRepo: String? = null
)

@Serializable
data class MakeSource(
    val id: String = "",
    val name: String = "",
    val dir: String = "",
    @SerialName("is_workbench") val isWorkbench: Boolean = false
)

@Serializable
data class MakeTarget(
    val name: String = "",
    val description: String? = null
)

@Serializable
data class MakeJob(
    val id: String = "",
    val source: String = "",
    @SerialName("source_name") val sourceName: String = "",
    val target: String = "",
    val status: String = "running",
    @SerialName("started_at") val startedAt: String = "",
    @SerialName("finished_at") val finishedAt: String? = null,
    @SerialName("exit_code") val exitCode: Int? = null,
    val output: String? = null
)

@Serializable
data class VibexpStatus(
    val authenticated: Boolean = false,
    val name: String? = null,
    val email: String? = null,
    val raw: String = ""
)

@Serializable
data class VibexpList(
    val items: List<JsonObject> = emptyList(),
    val page: Int = 1,
    @SerialName("total_pages") val totalPages: Int = 1,
    @SerialName("total_count") val totalCount: Int? = null
)

@Serializable
data class FlowRepoEntry(
    val name: String = "",
    val role: String? = null,
    val repo: String? = null,
    @SerialName("rel_path") val relPath: String = "",
    val exists: Boolean = true
)

@Serializable
data class FlowPrdEntry(
    val path: String = "",
    val module: String? = null,
    val title: String? = null,
    val status: String? = null
)

@Serializable
data class FlowContext(
    val map: List<FlowRepoEntry> = emptyList(),
    val monorepo: Boolean = false,
    val prds: List<FlowPrdEntry> = emptyList(),
    val modules: List<String> = emptyList()
)

// ---- Native HTTP + WebSocket API Client ----

class WorkbenchApi(
    val baseUrl: String,
    val token: String,
    /** Profile id used to key the persistent offline cache; null disables disk caching. */
    val profileId: String? = null
) {
    @PublishedApi internal val cleanBase = baseUrl.trimEnd('/')
    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    val json = SHARED_JSON

    private val client = SHARED_CLIENT

    companion object {
        val SHARED_JSON = Json {
            ignoreUnknownKeys = true
            isLenient = true
            coerceInputValues = true
            encodeDefaults = true
        }

        val SHARED_CLIENT: OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(8, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .writeTimeout(15, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .addInterceptor(com.workbench.mobile.CleartextGuardInterceptor())
            .build()

        // Fast in-memory stale-while-revalidate cache keyed by "$baseUrl|$path"
        @PublishedApi internal val responseCache = ConcurrentHashMap<String, Any>()
    }

    /**
     * Last known value for [path]: memory first, then the persisted offline snapshot for this
     * profile (so a cold start shows data immediately instead of a blank screen).
     */
    @Suppress("UNCHECKED_CAST")
    inline fun <reified T> peekCache(path: String): T? {
        (responseCache["$cleanBase|$path"] as? T)?.let { return it }
        val body = com.workbench.mobile.cache.OfflineCache.store()
            ?.get(profileId ?: return null, path)?.body ?: return null
        val parsed = runCatching { json.decodeFromString<T>(body) }.getOrNull() ?: return null
        responseCache["$cleanBase|$path"] = parsed as Any
        return parsed
    }

    /** Epoch millis of the persisted snapshot for [path], if any. */
    fun cachedAtMs(path: String): Long? {
        val id = profileId ?: return null
        return com.workbench.mobile.cache.OfflineCache.store()?.get(id, path)?.savedAtMs
    }

    private fun putCache(path: String, value: Any?) {
        if (value != null) {
            responseCache["$cleanBase|$path"] = value
        }
    }

    private suspend fun rawRequest(
        method: String,
        path: String,
        bodyJson: String? = null,
        http: OkHttpClient = client
    ): String = withContext(Dispatchers.IO) {
        val builder = Request.Builder().url("$cleanBase$path")
        if (token.isNotBlank()) {
            builder.header("Authorization", "Bearer $token")
        }
        val reqBody = bodyJson?.toRequestBody(jsonMedia)
        when (method) {
            "GET" -> builder.get()
            "DELETE" -> if (reqBody != null) builder.delete(reqBody) else builder.delete()
            "POST" -> builder.post(reqBody ?: "{}".toRequestBody(jsonMedia))
            "PUT" -> builder.put(reqBody ?: "{}".toRequestBody(jsonMedia))
            "PATCH" -> builder.patch(reqBody ?: "{}".toRequestBody(jsonMedia))
            else -> builder.method(method, reqBody)
        }
        http.newCall(builder.build()).execute().use { resp ->
            val text = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) {
                val msg = runCatching {
                    json.decodeFromString<JsonObject>(text)["error"]?.let { (it as? JsonPrimitive)?.content ?: it.toString() }
                }.getOrNull() ?: text.ifBlank { "HTTP ${resp.code}" }
                throw IOException(msg)
            }
            text
        }
    }

    private suspend inline fun <reified T> get(path: String): T = withContext(Dispatchers.IO) {
        val text = rawRequest("GET", path)
        val parsed = json.decodeFromString<T>(text)
        putCache(path, parsed)
        profileId?.let { com.workbench.mobile.cache.OfflineCache.store()?.put(it, path, text) }
        parsed
    }

    private suspend inline fun <reified T> post(path: String, body: String? = null): T = withContext(Dispatchers.IO) {
        val text = rawRequest("POST", path, body)
        json.decodeFromString(text)
    }

    private suspend inline fun <reified T> patch(path: String, body: String): T = withContext(Dispatchers.IO) {
        val text = rawRequest("PATCH", path, body)
        json.decodeFromString(text)
    }

    private suspend inline fun <reified T> put(path: String, body: String): T = withContext(Dispatchers.IO) {
        val text = rawRequest("PUT", path, body)
        json.decodeFromString(text)
    }

    // ---- System & Settings ----
    suspend fun health(): HealthResponse = get("/api/health")
    suspend fun getSettings(): WorkbenchSettings = get("/api/settings")
    suspend fun updateSettings(settings: WorkbenchSettings): WorkbenchSettings =
        put("/api/settings", json.encodeToString(WorkbenchSettings.serializer(), settings))
    suspend fun jevUsage(): JevUsage = get("/api/jev/usage")
    suspend fun agentsUsage(refresh: Boolean = false): AgentsUsageSnapshot =
        if (refresh) get("/api/agents/usage?refresh=1") else get("/api/agents/usage")
    suspend fun hermesUsage(): HermesUsageLite = get("/api/frontdoor/hermes/status")

    // ---- Projects, Issues, PRs, Flows ----
    suspend fun listProjects(): List<ProjectRecord> = get("/api/projects")
    suspend fun scanProjects(): List<ProjectRecord> = post("/api/projects/scan", "{}")
    suspend fun projectGitStatus(id: String): GitStatusInfo = get("/api/projects/${enc(id)}/git-status")
    suspend fun projectSummary(id: String): ProjectSummaryResponse = get("/api/projects/${enc(id)}/summary")
    suspend fun projectEpics(id: String): List<ProjectEpicSummary> = get("/api/projects/${enc(id)}/epics")
    suspend fun projectGitAction(
        id: String,
        action: String,
        repoPath: String? = null,
        branch: String? = null
    ): ProjectGitActionResult {
        val payload = buildJsonObject {
            put("action", action)
            if (!repoPath.isNullOrBlank()) put("repo_path", repoPath)
            if (!branch.isNullOrBlank()) put("branch", branch)
        }.toString()
        return post("/api/projects/${enc(id)}/git/action", payload)
    }
    suspend fun gitOverview(id: String, repoPath: String? = null): GitOverview =
        get("/api/projects/${enc(id)}/git/overview" + (repoPath?.takeIf { it.isNotBlank() }?.let { "?repo_path=${enc(it)}" } ?: ""))
    suspend fun gitDiff(
        id: String,
        repoPath: String? = null,
        path: String? = null,
        staged: Boolean = false,
        commit: String? = null
    ): GitDiffResult {
        val qs = buildList {
            repoPath?.takeIf { it.isNotBlank() }?.let { add("repo_path=${enc(it)}") }
            path?.takeIf { it.isNotBlank() }?.let { add("path=${enc(it)}") }
            if (staged) add("staged=true")
            commit?.takeIf { it.isNotBlank() }?.let { add("commit=${enc(it)}") }
        }.joinToString("&")
        return get("/api/projects/${enc(id)}/git/diff?$qs")
    }
    suspend fun gitOp(id: String, req: GitOpRequest): GitOpResult =
        post("/api/projects/${enc(id)}/git/op", json.encodeToString(GitOpRequest.serializer(), req))
    suspend fun updateProjectCleanupConfig(id: String, cfg: ProjectCleanupConfig): ProjectCleanupConfig =
        put("/api/projects/${enc(id)}/cleanup-config", json.encodeToString(ProjectCleanupConfig.serializer(), cfg))
    suspend fun projectCleanupPreview(id: String): CleanupPreviewResponse =
        get("/api/projects/${enc(id)}/cleanup/preview")
    suspend fun projectCleanupRun(id: String, req: CleanupRunReq): CleanupRunResult =
        post("/api/projects/${enc(id)}/cleanup/run", json.encodeToString(CleanupRunReq.serializer(), req))
    suspend fun projectIssues(id: String, state: String = "open"): List<GitHubIssue> =
        get("/api/projects/${enc(id)}/issues?state=${enc(state)}")
    suspend fun issueDetail(id: String, number: Int, repo: String? = null): GitHubIssueDetail {
        val qs = repo?.let { "?repo=${enc(it)}" }.orEmpty()
        return get("/api/projects/${enc(id)}/issues/$number$qs")
    }
    suspend fun projectFlowContext(id: String): FlowContext = get("/api/projects/${enc(id)}/flow-context")
    suspend fun projectPrs(id: String, state: String = "open"): List<GitHubPr> =
        get("/api/projects/${enc(id)}/prs?state=${enc(state)}")
    suspend fun projectPrDetail(id: String, prNumber: Int, repo: String? = null): PrDetailResponse {
        val qs = repo?.let { "?repo=${enc(it)}" }.orEmpty()
        return get("/api/projects/${enc(id)}/prs/$prNumber$qs")
    }
    suspend fun postPrComment(id: String, prNumber: Int, repo: String?, body: String) {
        val payload = buildJsonObject {
            if (!repo.isNullOrBlank()) put("repo", repo)
            put("body", body)
        }.toString()
        rawRequest("POST", "/api/projects/${enc(id)}/prs/$prNumber/comments", payload)
    }
    suspend fun submitPrReview(id: String, prNumber: Int, repo: String?, event: String, body: String) {
        val payload = buildJsonObject {
            if (!repo.isNullOrBlank()) put("repo", repo)
            put("event", event)
            put("body", body)
            put("comments", kotlinx.serialization.json.JsonArray(emptyList()))
        }.toString()
        rawRequest("POST", "/api/projects/${enc(id)}/prs/$prNumber/review", payload)
    }
    suspend fun mergePr(id: String, prNumber: Int, repo: String?, method: String = "squash", deleteBranch: Boolean = true) {
        val payload = buildJsonObject {
            if (!repo.isNullOrBlank()) put("repo", repo)
            put("method", method)
            put("delete_branch", deleteBranch)
        }.toString()
        rawRequest("POST", "/api/projects/${enc(id)}/prs/$prNumber/merge", payload)
    }
    suspend fun setPrReady(id: String, prNumber: Int, repo: String?, ready: Boolean = true) {
        val payload = buildJsonObject {
            if (!repo.isNullOrBlank()) put("repo", repo)
            put("ready", ready)
        }.toString()
        rawRequest("POST", "/api/projects/${enc(id)}/prs/$prNumber/ready", payload)
    }
    suspend fun updatePrBranch(id: String, prNumber: Int, repo: String?) {
        val payload = buildJsonObject {
            if (!repo.isNullOrBlank()) put("repo", repo)
        }.toString()
        rawRequest("POST", "/api/projects/${enc(id)}/prs/$prNumber/update-branch", payload)
    }
    suspend fun rerunFailedChecks(id: String, prNumber: Int, repo: String?) {
        val payload = buildJsonObject {
            if (!repo.isNullOrBlank()) put("repo", repo)
        }.toString()
        rawRequest("POST", "/api/projects/${enc(id)}/prs/$prNumber/rerun-failed", payload)
    }

    // ---- Skills & Pinned Actions ----
    suspend fun listSkills(): List<SkillSummary> = get("/api/skills")
    suspend fun getSkill(id: String): SkillInfo = get("/api/skills/${enc(id)}")
    suspend fun refreshSkills(): List<SkillSummary> = post("/api/skills/refresh", "{}")
    suspend fun listPinnedActions(): List<PinnedAction> = get("/api/pinned-actions")
    suspend fun deletePinnedAction(id: String) { rawRequest("DELETE", "/api/pinned-actions/${enc(id)}") }

    // ---- Runs & Coordinators ----
    suspend fun listRuns(status: String? = null): List<RunRecord> {
        val qs = status?.takeIf { it.isNotBlank() }?.let { "?status=${enc(it)}" }.orEmpty()
        return get("/api/runs$qs")
    }
    suspend fun getRun(id: String): RunRecord = get("/api/runs/${enc(id)}")
    suspend fun getRunEvents(id: String): List<RunEventRecord> = get("/api/runs/${enc(id)}/events")
    suspend fun createRun(
        prompt: String,
        projectId: String? = null,
        repoPath: String? = null,
        skillId: String? = null,
        title: String? = null,
        engine: String = "claude",
        permissionMode: String = "auto",
        issueNumber: Int? = null,
        githubRepo: String? = null
    ): RunRecord {
        val payload = buildJsonObject {
            put("prompt", prompt)
            if (!projectId.isNullOrBlank()) put("project_id", projectId)
            if (!repoPath.isNullOrBlank()) put("repo_path", repoPath)
            if (!skillId.isNullOrBlank()) put("skill_id", skillId)
            if (!title.isNullOrBlank()) put("title", title)
            put("engine", engine)
            put("permission_mode", permissionMode)
            if (issueNumber != null) put("issue_number", issueNumber)
            if (!githubRepo.isNullOrBlank()) put("github_repo", githubRepo)
        }.toString()
        return post("/api/runs", payload)
    }
    suspend fun replyRun(id: String, message: String, optionIndices: List<Int> = emptyList()): RunRecord {
        val payload = buildJsonObject {
            put("message", message)
            put("option_indices", kotlinx.serialization.json.JsonArray(optionIndices.map { kotlinx.serialization.json.JsonPrimitive(it) }))
        }.toString()
        return post("/api/runs/${enc(id)}/reply", payload)
    }
    suspend fun getQuestionHint(id: String): QuestionHintResponse = get("/api/runs/${enc(id)}/question-hint")
    suspend fun cancelRun(id: String) { rawRequest("POST", "/api/runs/${enc(id)}/cancel", "{}") }

    suspend fun listCoordinatorRuns(): List<CoordinatorRunSummary> = get("/api/coordinator-runs")
    suspend fun coordinatorDefaults(): CoordinatorDefaultsResponse = get("/api/coordinator-runs/defaults")
    suspend fun createCoordinatorRun(req: CreateCoordinatorRequest): CreateCoordinatorResponse {
        val payload = buildJsonObject {
            put("project_id", req.projectId)
            put("source", req.source)
            if (!req.destination.isNullOrBlank()) put("destination", req.destination)
            put("max", req.max)
            put("grind", req.grind)
            if (!req.grindMode.isNullOrBlank()) put("grind_mode", req.grindMode)
            put("auto_merge", req.autoMerge)
            if (!req.mergeGate.isNullOrBlank()) put("merge_gate", req.mergeGate)
            put("require_up_to_date", req.requireUpToDate)
            put("push_queue", req.pushQueue)
            put("round_robin", req.roundRobin)
            put("dry_run", req.dryRun)
            put("start", req.start)
            put("terminal", req.terminal)
            put("attach_proxy", req.attachProxy)
            if (req.refine) put("refine", true)
            req.parentEngine?.let { put("parent_engine", it) }
            req.engine?.let { put("engine", it) }
            if (!req.engineModel.isNullOrBlank()) put("engine_model", req.engineModel)
            req.grindEngine?.let { put("grind_engine", it) }
            req.refineEngine?.let { put("refine_engine", it) }
        }.toString()
        return post("/api/coordinator-runs", payload)
    }
    suspend fun pauseCoordinatorRun(repoDir: String, id: String, mode: String = "next"): CoordinatorActionResponse {
        val payload = buildJsonObject { put("mode", mode) }.toString()
        return post("/api/coordinator-runs/${enc(repoDir)}/${enc(id)}/pause", payload)
    }
    suspend fun resumeCoordinatorRun(repoDir: String, id: String, terminal: String? = null): CoordinatorActionResponse {
        val payload = buildJsonObject {
            if (!terminal.isNullOrBlank()) put("terminal", terminal)
        }.toString()
        return post("/api/coordinator-runs/${enc(repoDir)}/${enc(id)}/resume", payload)
    }
    suspend fun listAgents(all: Boolean = false): List<AgentInfo> = get("/api/agents${if (all) "?all=1" else ""}")

    suspend fun updateCoordinatorSettings(repoDir: String, id: String, patch: JsonObject): CoordinatorActionResponse =
        coordinatorControl(repoDir, id, "settings", patch)

    suspend fun resolveCoordinatorAgent(
        repoDir: String,
        id: String,
        agent: String,
        decision: String,
        to: String? = null
    ): CoordinatorActionResponse = coordinatorControl(repoDir, id, "agent-resolve", buildJsonObject {
        put("agent", agent)
        put("decision", decision)
        if (to != null) put("to", to)
    })

    suspend fun coordinatorIssueAction(
        repoDir: String,
        id: String,
        issue: String,
        action: String,
        gate: String? = null
    ): CoordinatorActionResponse = coordinatorControl(repoDir, id, "issues/${enc(issue)}/action", buildJsonObject {
        put("action", action)
        if (gate != null) put("gate", gate)
    })

    suspend fun answerCoordinatorIssue(repoDir: String, id: String, issue: String, text: String): CoordinatorActionResponse =
        coordinatorControl(repoDir, id, "issues/${enc(issue)}/answer", buildJsonObject { put("text", text) })

    /** The server waits up to three minutes for coordinator.sh, which types into the panes. */
    private suspend fun coordinatorControl(
        repoDir: String,
        id: String,
        path: String,
        body: JsonObject
    ): CoordinatorActionResponse {
        val slow = client.newBuilder().readTimeout(200, TimeUnit.SECONDS).build()
        val raw = rawRequest("POST", "/api/coordinator-runs/${enc(repoDir)}/${enc(id)}/$path", body.toString(), slow)
        return json.decodeFromString(raw)
    }
    suspend fun coordinatorProxy(repoDir: String, id: String): CoordinatorProxyView =
        get("/api/coordinator-runs/${enc(repoDir)}/${enc(id)}/proxy")
    suspend fun attachCoordinatorProxy(repoDir: String, id: String): ProxyAttachment =
        post("/api/coordinator-runs/${enc(repoDir)}/${enc(id)}/proxy", "{}")
    suspend fun detachCoordinatorProxy(repoDir: String, id: String): CoordinatorActionResponse {
        val raw = rawRequest("DELETE", "/api/coordinator-runs/${enc(repoDir)}/${enc(id)}/proxy")
        return runCatching { json.decodeFromString<CoordinatorActionResponse>(raw) }
            .getOrDefault(CoordinatorActionResponse(ok = true))
    }
    suspend fun deleteCoordinatorProxy(proxyId: String) {
        rawRequest("DELETE", "/api/coordinator-proxies/${enc(proxyId)}")
    }

    // ---- Native PTY Terminal (REST + WebSocket) ----
    suspend fun listPtySessions(): List<PtySessionInfo> = get("/api/pty/sessions")
    suspend fun createPtySession(command: String = "shell", cwd: String? = null, name: String? = null): PtySessionInfo {
        val payload = buildJsonObject {
            put("command", command)
            if (!cwd.isNullOrBlank()) put("cwd", cwd)
            if (!name.isNullOrBlank()) put("name", name)
            put("cols", 80)
            put("rows", 32)
        }.toString()
        return post("/api/pty/sessions", payload)
    }
    suspend fun deletePtySession(id: String) { rawRequest("DELETE", "/api/pty/sessions/${enc(id)}") }
    suspend fun sendPtyText(id: String, text: String) {
        val payload = buildJsonObject { put("text", text); put("force", true) }.toString()
        rawRequest("POST", "/api/pty/sessions/${enc(id)}/send", payload)
    }
    suspend fun interruptPty(id: String) { rawRequest("POST", "/api/pty/sessions/${enc(id)}/interrupt", "{}") }

    fun openPtyWebSocket(
        sessionId: String,
        onOutput: (String) -> Unit,
        onStateChange: (Boolean) -> Unit
    ): WebSocket {
        val wsBase = cleanBase
            .replaceFirst("https://", "wss://")
            .replaceFirst("http://", "ws://")
        val tokenQs = if (token.isNotBlank()) "?token=${enc(token)}" else ""
        val req = Request.Builder().url("$wsBase/ws/pty/${enc(sessionId)}$tokenQs").build()
        return client.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                onStateChange(true)
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                onOutput(text)
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                onOutput(bytes.utf8())
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                onStateChange(false)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                onStateChange(false)
            }
        })
    }

    fun sendPtyWsInput(ws: WebSocket, data: String): Boolean {
        val frame = buildJsonObject {
            put("type", "input")
            put("data", data)
        }.toString()
        return ws.send(frame)
    }

    fun sendPtyWsResize(ws: WebSocket, cols: Int, rows: Int): Boolean {
        val frame = buildJsonObject {
            put("type", "resize")
            put("cols", cols)
            put("rows", rows)
        }.toString()
        return ws.send(frame)
    }

    // ---- Voice Dictation ----
    suspend fun getDictationStatus(): DictationStatusResponse = get("/api/dictate/status")

    suspend fun updateDictationSecret(provider: String, apiKey: String?): DictationStatusResponse {
        val payload = buildJsonObject {
            put("provider", provider)
            if (apiKey != null) put("api_key", apiKey) else put("api_key", JsonNull)
        }.toString()
        val raw = rawRequest("PUT", "/api/dictate/secrets", payload)
        return json.decodeFromString(raw)
    }

    suspend fun testDictation(
        provider: String? = null,
        mode: String? = null,
        model: String? = null,
        baseUrl: String? = null,
        language: String? = null,
        smartFormat: Boolean? = null,
        keyterms: List<String>? = null,
        apiKey: String? = null
    ): DictationTestResponse {
        val payload = buildJsonObject {
            provider?.let { put("provider", it) }
            mode?.let { put("mode", it) }
            model?.let { put("model", it) }
            baseUrl?.let { put("base_url", it) }
            language?.let { put("language", it) }
            smartFormat?.let { put("smart_format", it) }
            keyterms?.let { terms -> put("keyterms", buildJsonArray { terms.forEach { add(it) } }) }
            apiKey?.takeIf { it.isNotBlank() }?.let { put("api_key", it) }
        }.toString()
        return post("/api/dictate/test", payload)
    }

    suspend fun transcribeDictationWav(wavBytes: ByteArray): DictationTranscribeResponse {
        val transcribeClient = client.newBuilder()
            .readTimeout(65, TimeUnit.SECONDS)
            .writeTimeout(65, TimeUnit.SECONDS)
            .callTimeout(70, TimeUnit.SECONDS)
            .build()
        val builder = Request.Builder()
            .url("$cleanBase/api/dictate/transcribe")
            .post(wavBytes.toRequestBody("audio/wav".toMediaType()))
        if (token.isNotBlank()) {
            builder.header("Authorization", "Bearer $token")
        }
        val call = transcribeClient.newCall(builder.build())
        return suspendCancellableCoroutine { cont ->
            cont.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    if (cont.isActive) {
                        cont.resumeWithException(e)
                    }
                }

                override fun onResponse(call: Call, response: Response) {
                    response.use { resp ->
                        val text = resp.body?.string().orEmpty()
                        if (!resp.isSuccessful) {
                            val msg = runCatching {
                                json.decodeFromString<JsonObject>(text)["error"]?.toString()?.trim('"')
                            }.getOrNull() ?: text.ifBlank { "HTTP ${resp.code}" }
                            if (cont.isActive) {
                                cont.resumeWithException(IOException(msg))
                            }
                            return
                        }
                        runCatching { json.decodeFromString<DictationTranscribeResponse>(text) }
                            .onSuccess { if (cont.isActive) cont.resume(it) }
                            .onFailure { if (cont.isActive) cont.resumeWithException(it) }
                    }
                }
            })
        }
    }

    fun openDictationWebSocket(listener: WebSocketListener): WebSocket {
        val wsBase = cleanBase
            .replaceFirst("https://", "wss://")
            .replaceFirst("http://", "ws://")
        val tokenQs = if (token.isNotBlank()) "?token=${enc(token)}" else ""
        val req = Request.Builder().url("$wsBase/ws/dictate$tokenQs").build()
        return client.newWebSocket(req, listener)
    }

    // ---- Frontdoor Ask Chat & MCP Confirmations ----
    suspend fun frontdoorListChats(limit: Int = 50): List<RunRecord> =
        get("/api/frontdoor/chats?limit=$limit")
    suspend fun frontdoorCreateChat(
        message: String,
        model: String = "auto",
        attachments: List<FrontdoorAttachment> = emptyList(),
        engine: String? = null
    ): RunRecord {
        val payload = buildJsonObject {
            put("message", message)
            if (engine != null) put("engine", engine)
            if (engine != "hermes") put("model", model)
            putAttachments(attachments)
        }.toString()
        return post<FrontdoorCreateResponse>("/api/frontdoor/chats", payload).chat
    }
    suspend fun frontdoorSend(
        id: String,
        message: String,
        model: String = "auto",
        attachments: List<FrontdoorAttachment> = emptyList()
    ) {
        val payload = buildJsonObject {
            put("message", message)
            put("model", model)
            putAttachments(attachments)
        }.toString()
        rawRequest("POST", "/api/frontdoor/chats/${enc(id)}/messages", payload)
    }
    private fun kotlinx.serialization.json.JsonObjectBuilder.putAttachments(list: List<FrontdoorAttachment>) {
        if (list.isEmpty()) return
        put("attachments", json.encodeToJsonElement(
            kotlinx.serialization.builtins.ListSerializer(FrontdoorAttachment.serializer()), list
        ))
    }

    /** POST /api/frontdoor/assets: raw image bytes, filename via query + X-Filename (same as the web). */
    suspend fun frontdoorUploadAsset(bytes: ByteArray, contentType: String, filename: String): FrontdoorAttachment =
        withContext(Dispatchers.IO) {
            val builder = Request.Builder().url("$cleanBase/api/frontdoor/assets?filename=${enc(filename)}")
                .header("X-Filename", enc(filename))
                .post(bytes.toRequestBody(contentType.toMediaType()))
            if (token.isNotBlank()) builder.header("Authorization", "Bearer $token")
            client.newCall(builder.build()).execute().use { resp ->
                val text = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) {
                    val msg = runCatching {
                        json.decodeFromString<JsonObject>(text)["error"]?.toString()?.trim('"')
                    }.getOrNull() ?: text.ifBlank { "Upload failed (${resp.code})" }
                    throw IOException(msg)
                }
                json.decodeFromString<FrontdoorAttachment>(text)
            }
        }

    suspend fun frontdoorRetryWithClaude(id: String, model: String? = null, message: String? = null): RunRecord {
        val payload = buildJsonObject {
            if (!model.isNullOrBlank() && model != "auto") put("model", model)
            if (!message.isNullOrBlank()) put("message", message)
        }.toString()
        return post<FrontdoorCreateResponse>("/api/frontdoor/chats/${enc(id)}/retry-claude", payload).chat
    }

    suspend fun frontdoorHandoff(id: String, projectId: String? = null, extraInstructions: String? = null): RunRecord {
        val payload = buildJsonObject {
            if (!projectId.isNullOrBlank()) put("project_id", projectId)
            put("engine", "claude")
            if (!extraInstructions.isNullOrBlank()) put("extra_instructions", extraInstructions)
            put("launch", true)
        }.toString()
        return post<FrontdoorHandoffResponse>("/api/frontdoor/chats/${enc(id)}/handoff", payload).run
            ?: throw IOException("Handoff did not start a run")
    }

    suspend fun frontdoorCancel(id: String) { rawRequest("POST", "/api/frontdoor/chats/${enc(id)}/cancel", "{}") }
    suspend fun frontdoorDelete(id: String) { rawRequest("DELETE", "/api/frontdoor/chats/${enc(id)}") }
    suspend fun mcpConfirmations(chatId: String): List<ConfirmationRecord> =
        get("/api/mcp/confirmations?chat_id=${enc(chatId)}&status=pending")
    suspend fun mcpApprove(token: String) { rawRequest("POST", "/api/mcp/confirmations/${enc(token)}/approve", "{}") }
    suspend fun mcpDeny(token: String) { rawRequest("POST", "/api/mcp/confirmations/${enc(token)}/deny", "{}") }
    suspend fun mcpBatchConfirm(tokens: List<String>, approve: Boolean) {
        val payload = buildJsonObject {
            put("tokens", kotlinx.serialization.json.JsonArray(tokens.map { kotlinx.serialization.json.JsonPrimitive(it) }))
            put("decision", if (approve) "approve" else "deny")
        }.toString()
        rawRequest("POST", "/api/mcp/confirmations/batch", payload)
    }
    suspend fun hermesStatus(): HermesStatusLite = get("/api/frontdoor/hermes/status")
    suspend fun hermesUpdateCustom(
        enabled: Boolean,
        baseUrl: String,
        model: String,
        apiKey: String? = null
    ): HermesStatusLite {
        val payload = buildJsonObject {
            put("enabled", enabled)
            put("base_url", baseUrl)
            put("model", model)
            if (!apiKey.isNullOrBlank()) put("api_key", apiKey)
        }.toString()
        return put("/api/frontdoor/hermes/custom", payload)
    }
    suspend fun hermesCustomModels(baseUrl: String? = null): List<String> {
        val suffix = if (!baseUrl.isNullOrBlank()) "?base_url=${java.net.URLEncoder.encode(baseUrl, "UTF-8")}" else ""
        return get("/api/frontdoor/hermes/custom/models$suffix")
    }
    suspend fun hermesSkills(): List<HermesSkillEntry> = get("/api/frontdoor/hermes/skills")

    // ---- Quick Notes ----
    suspend fun listQuickNotes(view: String = "all", q: String = ""): List<QuickNote> {
        val params = buildList {
            add("view=${enc(view)}")
            if (q.isNotBlank()) add("q=${enc(q)}")
        }.joinToString("&")
        return get("/api/quick-notes?$params")
    }
    suspend fun createQuickNote(title: String, body: String, color: String = "none", pinned: Boolean = false): QuickNote {
        val payload = buildJsonObject {
            if (title.isNotBlank()) put("title", title)
            put("body", body)
            put("color", color)
            put("pinned", pinned)
        }.toString()
        return post("/api/quick-notes", payload)
    }
    suspend fun updateQuickNote(
        id: String,
        title: String? = null,
        body: String? = null,
        color: String? = null,
        pinned: Boolean? = null,
        archived: Boolean? = null
    ): QuickNote {
        val payload = buildJsonObject {
            if (title != null) put("title", title)
            if (body != null) put("body", body)
            if (color != null) put("color", color)
            if (pinned != null) put("pinned", pinned)
            if (archived != null) put("archived", archived)
        }.toString()
        return patch("/api/quick-notes/${enc(id)}", payload)
    }
    suspend fun toggleQuickNoteCheckbox(id: String, index: Int): QuickNote {
        val payload = buildJsonObject { put("index", index) }.toString()
        return post("/api/quick-notes/${enc(id)}/checkbox", payload)
    }
    suspend fun trashQuickNote(id: String): QuickNote = post("/api/quick-notes/${enc(id)}/trash", "{}")
    suspend fun restoreQuickNote(id: String): QuickNote = post("/api/quick-notes/${enc(id)}/restore", "{}")
    suspend fun exportQuickNoteObsidian(id: String) { rawRequest("POST", "/api/quick-notes/${enc(id)}/export-obsidian", "{}") }

    // ---- Tasks (tsk) ----
    suspend fun listTskTasks(scope: String? = null): List<TskTask> {
        val qs = scope?.takeIf { it.isNotBlank() }?.let { "?scope=${enc(it)}" }.orEmpty()
        return get("/api/tsk/tasks$qs")
    }
    suspend fun getTskTask(number: Int): TskTask = get("/api/tsk/tasks/$number")
    suspend fun createTskTask(
        title: String,
        notes: String? = null,
        project: String? = null,
        desk: Boolean = project.isNullOrBlank(),
        thread: String? = null
    ) {
        val payload = buildJsonObject {
            put("title", title)
            if (!notes.isNullOrBlank()) put("notes", notes)
            if (!project.isNullOrBlank()) put("project", project)
            put("desk", desk)
            if (!thread.isNullOrBlank()) put("thread", thread)
        }.toString()
        rawRequest("POST", "/api/tsk/tasks", payload)
    }
    suspend fun suggestTskTask(title: String, notes: String? = null): TskSuggestion? {
        val payload = buildJsonObject {
            put("title", title)
            if (!notes.isNullOrBlank()) put("notes", notes)
        }.toString()
        val body = rawRequest("POST", "/api/tsk/suggest", payload)
        return json.decodeFromString<TskSuggestResponse>(body).suggestion
    }
    suspend fun updateTskStatus(number: Int, status: String) {
        val payload = buildJsonObject { put("status", status) }.toString()
        rawRequest("POST", "/api/tsk/tasks/$number/status", payload)
    }
    suspend fun updateTskStep(number: Int, action: String, value: String) {
        val payload = buildJsonObject {
            put("action", action)
            put("value", value)
        }.toString()
        rawRequest("POST", "/api/tsk/tasks/$number/steps", payload)
    }
    suspend fun replyTskTask(
        number: Int,
        text: String,
        send: Boolean = true,
        resume: Boolean = false
    ) {
        val payload = buildJsonObject {
            put("text", text)
            put("send", send)
            put("resume", resume)
        }.toString()
        rawRequest("POST", "/api/tsk/tasks/$number/reply", payload)
    }
    suspend fun setTskCheck(number: Int, n: Int, state: String) {
        val payload = buildJsonObject {
            put("n", n)
            put("state", state)
        }.toString()
        rawRequest("POST", "/api/tsk/tasks/$number/checks", payload)
    }
    suspend fun dispatchTskTask(number: Int) {
        rawRequest("POST", "/api/tsk/tasks/$number/dispatch", "{}")
    }
    suspend fun listTskReminders(number: Int): List<TskReminder> = get("/api/tsk/reminders?task=$number")
    /** [remindAt]: RFC 3339 time, or an offset like `1h`. */
    suspend fun createTskReminder(number: Int, remindAt: String, note: String? = null) {
        val payload = buildJsonObject {
            put("task", number.toString())
            put("remind_at", remindAt)
            if (!note.isNullOrBlank()) put("note", note)
        }.toString()
        rawRequest("POST", "/api/tsk/reminders", payload)
    }
    suspend fun deleteTskReminder(id: String) { rawRequest("DELETE", "/api/tsk/reminders/${enc(id)}") }

    // ---- Notes & Meetings ----
    suspend fun listNotesTree(source: String, projectId: String? = null, q: String? = null): List<NoteEntry> {
        val params = buildList {
            add("source=${enc(source)}")
            if (!projectId.isNullOrBlank()) add("project_id=${enc(projectId)}")
            if (!q.isNullOrBlank()) add("q=${enc(q)}")
        }.joinToString("&")
        return get("/api/notes/tree?$params")
    }
    suspend fun listMeetings(q: String? = null): List<NoteEntry> {
        val qs = q?.takeIf { it.isNotBlank() }?.let { "?q=${enc(it)}" }.orEmpty()
        return get("/api/meetings$qs")
    }
    suspend fun readNoteFile(path: String): NoteFileResponse = get("/api/notes/file?path=${enc(path)}")
    suspend fun writeNoteFile(path: String, content: String) {
        val payload = buildJsonObject {
            put("path", path)
            put("content", content)
        }.toString()
        rawRequest("PUT", "/api/notes/file", payload)
    }

    // ---- Slack ----
    suspend fun slackDirectory(): SlackDirectory = get("/api/slack/directory")
    suspend fun listSlackTemplates(): List<SlackTemplate> = get("/api/slack/templates")
    suspend fun dismissSlackFollowup(templateId: String) {
        rawRequest("POST", "/api/slack/templates/${enc(templateId)}/dismiss-followup", "{}")
    }
    suspend fun slackHistory(): List<SlackSendLog> = get("/api/slack/history")
    suspend fun sendSlack(
        recipientId: String,
        recipientLabel: String,
        body: String,
        templateId: String? = null
    ): SlackSendLog {
        val payload = buildJsonObject {
            put("request_id", UUID.randomUUID().toString())
            if (!templateId.isNullOrBlank()) put("template_id", templateId)
            put("recipient_id", recipientId)
            put("recipient_label", recipientLabel)
            put("body", body)
        }.toString()
        return post("/api/slack/send", payload)
    }

    // ---- Make ----
    suspend fun makeSources(): List<MakeSource> = get("/api/make/sources")
    suspend fun makeTargets(source: String): List<MakeTarget> = get("/api/make/sources/${enc(source)}/targets")
    suspend fun runMake(source: String, target: String): MakeJob {
        val payload = buildJsonObject {
            put("source", source)
            put("target", target)
        }.toString()
        return post("/api/make/run", payload)
    }
    suspend fun makeJobs(): List<MakeJob> = get("/api/make/jobs")
    suspend fun makeJob(id: String): MakeJob = get("/api/make/jobs/${enc(id)}")
    suspend fun cancelMakeJob(id: String) { rawRequest("POST", "/api/make/jobs/${enc(id)}/cancel", "{}") }

    // ---- Attention Inbox ----
    suspend fun getAttention(includeSnoozed: Boolean = false): AttentionSnapshot =
        get(if (includeSnoozed) "/api/attention?include_snoozed=true" else "/api/attention")
    suspend fun refreshAttention(): AttentionSnapshot = post("/api/attention/refresh")
    suspend fun dismissAttention(key: String): AttentionActionResponse =
        post("/api/attention/dismiss", buildJsonObject { put("key", key) }.toString())
    suspend fun snoozeAttention(key: String, minutes: Int): AttentionActionResponse =
        post("/api/attention/snooze", buildJsonObject { put("key", key); put("minutes", minutes) }.toString())
    suspend fun restoreAttention(key: String): AttentionActionResponse =
        post("/api/attention/restore", buildJsonObject { put("key", key) }.toString())

    // ---- End done sessions ----
    suspend fun endDonePreview(): EndDonePreviewResponse = post("/api/runs/end-done/preview")
    suspend fun endDone(runs: List<Pair<String, String>>): EndDoneResponse {
        val payload = buildJsonObject {
            put("runs", buildJsonArray {
                runs.forEach { (id, reason) -> add(buildJsonObject { put("id", id); put("reason", reason) }) }
            })
        }.toString()
        return post("/api/runs/end-done", payload)
    }

    // ---- Scheduled Routines ----
    suspend fun listSchedules(): List<ScheduledRoutine> = get("/api/schedules")
    suspend fun setScheduleEnabled(id: String, enabled: Boolean): ScheduledRoutine =
        patch("/api/schedules/${enc(id)}", buildJsonObject { put("enabled", enabled) }.toString())
    suspend fun runScheduleNow(id: String) { rawRequest("POST", "/api/schedules/${enc(id)}/run-now", "{}") }

    // ---- VibeXP ----
    suspend fun vibexpStatus(): VibexpStatus = get("/api/vibexp/status")
    suspend fun vibexpTeams(): VibexpList = get("/api/vibexp/teams")
    suspend fun vibexpProjects(team: String): VibexpList =
        get("/api/vibexp/projects?team=${enc(team)}")
    suspend fun vibexpScope(projectId: String, refresh: Boolean = false): VibexpScope =
        get("/api/vibexp/scope?project_id=${enc(projectId)}" + if (refresh) "&refresh=true" else "")
    suspend fun vibexpList(kind: String, team: String, project: String? = null, page: Int = 1): VibexpList {
        val proj = project?.takeIf { it.isNotBlank() }?.let { "&project=${enc(it)}" }.orEmpty()
        return get("/api/vibexp/list/${enc(kind)}?team=${enc(team)}&page=$page$proj")
    }
    suspend fun vibexpGet(kind: String, id: String, team: String, project: String? = null): JsonObject {
        val proj = project?.takeIf { it.isNotBlank() }?.let { "&project=${enc(it)}" }.orEmpty()
        return get("/api/vibexp/get/${enc(kind)}/${enc(id)}?team=${enc(team)}$proj")
    }
    suspend fun vibexpFeedItems(feed: String, team: String): VibexpList =
        get("/api/vibexp/feeds/${enc(feed)}/items?team=${enc(team)}")
    suspend fun vibexpSearch(team: String, q: String, project: String? = null): VibexpList {
        val proj = project?.takeIf { it.isNotBlank() }?.let { "&project=${enc(it)}" }.orEmpty()
        return get("/api/vibexp/search?team=${enc(team)}&q=${enc(q)}$proj")
    }

    private fun enc(value: String): String = Uri.encode(value)
}

data class DisplayEvent(
    val id: String,
    val role: String,
    val isUser: Boolean,
    val isError: Boolean = false,
    val text: String
)

private val NOISE_EVENT_TYPES = setOf(
    "stream_event",
    "rate_limit_event",
    "tool_progress",
    "system",
    "thinking",
    "step_update",
    "init"
)

fun buildDisplayEvents(events: List<RunEventRecord>, json: Json, hideToolResults: Boolean = true): List<DisplayEvent> {
    val out = mutableListOf<DisplayEvent>()
    for (ev in events) {
        val type = ev.eventType.lowercase()
        if (type in NOISE_EVENT_TYPES) continue
        val obj = runCatching { json.decodeFromString<JsonObject>(ev.payloadJson) }.getOrNull()

        when (type) {
            "user_message", "user_reply", "user_prompt" -> {
                val text = obj?.get("text")?.jsonPrimitive?.contentOrNull
                    ?: obj?.get("message")?.jsonPrimitive?.contentOrNull
                    ?: continue
                if (text.isNotBlank()) {
                    out.add(DisplayEvent("ev-${ev.id}", "You", isUser = true, text = text))
                }
            }
            "assistant", "assistant_delta" -> {
                val text = obj?.get("text")?.jsonPrimitive?.contentOrNull
                    ?: obj?.get("delta")?.jsonPrimitive?.contentOrNull
                    ?: obj?.get("content")?.jsonPrimitive?.contentOrNull
                    ?: continue
                if (text.isBlank()) continue
                if (type == "assistant_delta" && out.isNotEmpty() && !out.last().isUser && out.last().role == "Assistant") {
                    val prev = out.removeAt(out.lastIndex)
                    out.add(prev.copy(text = prev.text + text))
                } else {
                    out.add(DisplayEvent("ev-${ev.id}", "Assistant", isUser = false, text = text))
                }
            }
            "tool_use" -> {
                val parts = mutableListOf<String>()
                obj?.get("text")?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }?.let { parts.add(it) }
                val toolsArr = (obj?.get("tools") as? JsonArray).orEmpty()
                for (t in toolsArr) {
                    val tObj = t as? JsonObject ?: continue
                    val name = tObj["name"]?.jsonPrimitive?.contentOrNull ?: "tool"
                    val inp = tObj["input"] as? JsonObject
                    val hint = listOf("command", "description", "file_path", "path", "query", "pattern", "url")
                        .firstNotNullOfOrNull { k -> inp?.get(k)?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() } }
                    parts.add(if (hint != null) "▸ $name: ${hint.take(140)}" else "▸ $name")
                }
                val summary = parts.joinToString("\n").trim()
                if (summary.isNotBlank()) {
                    out.add(DisplayEvent("ev-${ev.id}", "Tool", isUser = false, text = summary))
                }
            }
            "tool_result" -> {
                if (hideToolResults) continue
                val resultsArr = (obj?.get("results") as? JsonArray).orEmpty()
                val parts = resultsArr.mapNotNull { r ->
                    val rObj = r as? JsonObject ?: return@mapNotNull null
                    val contentEl = rObj["content"]
                    val text = when (contentEl) {
                        is JsonPrimitive -> contentEl.contentOrNull
                        is JsonArray -> contentEl.mapNotNull { (it as? JsonObject)?.get("text")?.jsonPrimitive?.contentOrNull }.joinToString("\n")
                        else -> null
                    }?.take(400)
                    text?.takeIf { it.isNotBlank() }
                }
                if (parts.isNotEmpty()) {
                    out.add(DisplayEvent("ev-${ev.id}", "Tool Result", isUser = false, text = parts.joinToString("\n")))
                }
            }
            "result" -> {
                val isErr = obj?.get("is_error")?.jsonPrimitive?.booleanOrNull == true
                val resText = obj?.get("result")?.jsonPrimitive?.contentOrNull.orEmpty()
                if (isErr || (resText.isNotBlank() && out.lastOrNull()?.text != resText)) {
                    out.add(DisplayEvent("ev-${ev.id}", if (isErr) "Error" else "Result", isUser = false, isError = isErr, text = resText.ifBlank { "Completed" }))
                }
            }
            "question" -> {
                val qText = obj?.get("question")?.jsonPrimitive?.contentOrNull.orEmpty()
                if (qText.isNotBlank()) {
                    out.add(DisplayEvent("ev-${ev.id}", "Question", isUser = false, text = qText))
                }
            }
            "error" -> {
                val msg = obj?.get("message")?.jsonPrimitive?.contentOrNull
                    ?: obj?.get("error")?.jsonPrimitive?.contentOrNull
                    ?: obj?.get("text")?.jsonPrimitive?.contentOrNull
                    ?: ev.payloadJson.take(300)
                out.add(DisplayEvent("ev-${ev.id}", "Error", isUser = false, isError = true, text = msg))
            }
            else -> {
                val fallback = listOf("text", "message", "content", "summary", "output")
                    .firstNotNullOfOrNull { k -> obj?.get(k)?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() } }
                if (!fallback.isNullOrBlank()) {
                    out.add(DisplayEvent("ev-${ev.id}", ev.eventType, isUser = false, text = fallback))
                }
            }
        }
    }
    return out
}

private val ANSI_REGEX = Regex(
    "\u001B\\][^\u0007\u001B]*(?:\u0007|\u001B\\\\)" + // OSC (BEL or ST terminated)
        "|\u001B[PX^_][^\u001B]*\u001B\\\\" +         // DCS / SOS / PM / APC
        "|\u001B\\[[0-?]*[ -/]*[@-~]" +                // Full CSI (incl. private/intermediate bytes like !p, =0;1u)
        "|\u001B[@-Z\\\\-_]" +                         // 2-byte Fe/Fp/Fs ESC sequences
        "|\u009B[0-?]*[ -/]*[@-~]"                     // 8-bit CSI
)
fun stripAnsi(input: String): String =
    ANSI_REGEX.replace(input, "").replace("\r\n", "\n").replace("\r", "")
