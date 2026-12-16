package com.workbench.mobile.ui.screens

import androidx.compose.foundation.layout.heightIn
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.workbench.mobile.api.FlowContext
import com.workbench.mobile.api.GitHubIssue
import com.workbench.mobile.api.GitHubIssueDetail
import com.workbench.mobile.api.GitHubPr
import com.workbench.mobile.api.GitStatusInfo
import com.workbench.mobile.api.LabelInfo
import com.workbench.mobile.api.PrDetailResponse
import com.workbench.mobile.api.ProjectEpicSummary
import com.workbench.mobile.api.ProjectRecord
import com.workbench.mobile.api.ProjectSummaryResponse
import com.workbench.mobile.api.RepoSummaryInfo
import com.workbench.mobile.api.WorkbenchApi
import com.workbench.mobile.ui.Amber400
import com.workbench.mobile.ui.Emerald400
import com.workbench.mobile.ui.EmptyBox
import com.workbench.mobile.ui.ErrorBanner
import com.workbench.mobile.ui.FilterChipPill
import com.workbench.mobile.ui.Indigo400
import com.workbench.mobile.ui.Indigo500
import com.workbench.mobile.ui.LoadingBox
import com.workbench.mobile.ui.MarkdownText
import com.workbench.mobile.ui.MonoBlock
import com.workbench.mobile.ui.Rose400
import com.workbench.mobile.ui.SectionLabel
import com.workbench.mobile.ui.StatusPill
import com.workbench.mobile.ui.WbCard
import com.workbench.mobile.ui.WbMono
import com.workbench.mobile.ui.WbRadius
import com.workbench.mobile.ui.WbSpace
import com.workbench.mobile.ui.WbType
import com.workbench.mobile.ui.wbTapTarget
import com.workbench.mobile.ui.OnAccent
import com.workbench.mobile.ui.Zinc100
import com.workbench.mobile.ui.Zinc200
import com.workbench.mobile.ui.Zinc400
import com.workbench.mobile.ui.Zinc500
import com.workbench.mobile.ui.Zinc700
import com.workbench.mobile.ui.Zinc800
import com.workbench.mobile.ui.Zinc900
import com.workbench.mobile.ui.Zinc950
import com.workbench.mobile.ui.VoiceOutlinedTextField
import com.workbench.mobile.ui.wbTextFieldColors
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.Duration

@Composable
fun ProjectsScreen(
    api: WorkbenchApi,
    selectedProjectId: String?,
    onSelectProject: (String?) -> Unit,
    onOpenRun: (String) -> Unit,
    onOpenCoordinator: () -> Unit = {},
    onOpenPrReview: () -> Unit = {},
    onOpenPty: (String) -> Unit = {},
    onToast: (String) -> Unit
) {
    val scope = rememberCoroutineScope()
    var projects by remember { mutableStateOf<List<ProjectRecord>>(emptyList()) }
    var subTab by remember { mutableStateOf("summary") } // "summary" | "issues"
    var summary by remember { mutableStateOf<ProjectSummaryResponse?>(null) }
    var summaryLoading by remember { mutableStateOf(false) }
    var epics by remember { mutableStateOf<List<ProjectEpicSummary>>(emptyList()) }
    var epicsLoading by remember { mutableStateOf(false) }
    var epicsError by remember { mutableStateOf<String?>(null) }
    var openPrs by remember { mutableStateOf<List<GitHubPr>>(emptyList()) }
    var prsLoading by remember { mutableStateOf(false) }

    var issues by remember { mutableStateOf<List<GitHubIssue>>(emptyList()) }
    var issueState by remember { mutableStateOf("open") }
    var epicFilter by remember { mutableStateOf<ProjectEpicSummary?>(null) }
    var selectedIssue by remember { mutableStateOf<GitHubIssue?>(null) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }

    var gitBusyKey by remember { mutableStateOf<String?>(null) }
    var branchPickerRepo by remember { mutableStateOf<RepoSummaryInfo?>(null) }
    var releaseRepoPath by remember { mutableStateOf<String?>(null) }
    var showReleaseDialog by remember { mutableStateOf(false) }
    var showCleanupDialog by remember { mutableStateOf(false) }

    fun loadProjects() {
        scope.launch {
            runCatching { api.listProjects() }
                .onSuccess { list ->
                    projects = list
                    if (selectedProjectId == null && list.isNotEmpty()) {
                        onSelectProject(list.first().id)
                    }
                }
                .onFailure { error = it.message }
            loading = false
        }
    }

    LaunchedEffect(api.baseUrl) { loadProjects() }

    var refreshTick by remember { mutableStateOf(0) }

    LaunchedEffect(selectedProjectId) {
        subTab = "summary"
        epicFilter = null
        issueState = "open"
        selectedIssue = null
    }

    // Fast local summary
    LaunchedEffect(api.baseUrl, selectedProjectId, refreshTick) {
        val pid = selectedProjectId ?: return@LaunchedEffect
        summaryLoading = true
        runCatching { api.projectSummary(pid) }
            .onSuccess { summary = it }
            .onFailure { onToast("Summary failed: ${it.message}") }
        summaryLoading = false
    }

    // Parallel GitHub Epics
    LaunchedEffect(api.baseUrl, selectedProjectId, refreshTick) {
        val pid = selectedProjectId ?: return@LaunchedEffect
        epicsLoading = true
        epicsError = null
        runCatching { api.projectEpics(pid) }
            .onSuccess { epics = it }
            .onFailure { epicsError = it.message; epics = emptyList() }
        epicsLoading = false
    }

    // Parallel GitHub Open PRs
    LaunchedEffect(api.baseUrl, selectedProjectId, refreshTick) {
        val pid = selectedProjectId ?: return@LaunchedEffect
        prsLoading = true
        runCatching { api.projectPrs(pid, "open") }
            .onSuccess { openPrs = it }
            .onFailure { openPrs = emptyList() }
        prsLoading = false
    }

    // Issues list
    LaunchedEffect(api.baseUrl, selectedProjectId, issueState, refreshTick) {
        val pid = selectedProjectId ?: run {
            loading = false
            return@LaunchedEffect
        }
        loading = true
        issues = emptyList()
        runCatching {
            issues = api.projectIssues(pid, issueState)
            error = null
        }.onFailure { error = it.message }
        loading = false
    }

    val selectedProject = projects.firstOrNull { it.id == selectedProjectId } ?: projects.firstOrNull()
    val filteredIssues = remember(issues, epicFilter) {
        val ef = epicFilter ?: return@remember issues
        val childSet = ef.childNumbers.toSet()
        issues.filter { it.number in childSet && it.githubRepo.equals(ef.githubRepo, ignoreCase = true) }
    }

    val currentIssue = selectedIssue
    if (currentIssue != null && selectedProjectId != null) {
        IssueDetailScreen(
            api = api,
            projectId = selectedProjectId,
            issue = currentIssue,
            onBack = { selectedIssue = null },
            onOpenRun = onOpenRun,
            onToast = onToast
        )
        return
    }

    branchPickerRepo?.let { repo ->
        val pid = selectedProjectId
        if (pid != null) {
            BranchPickerDialog(
                repo = repo,
                onDismiss = { branchPickerRepo = null },
                onSelectBranch = { branch ->
                    branchPickerRepo = null
                    gitBusyKey = "${repo.path}:checkout"
                    scope.launch {
                        runCatching { api.projectGitAction(pid, "checkout", repo.path, branch) }
                            .onSuccess {
                                onToast(it.output.ifBlank { "Switched to $branch" })
                                refreshTick++
                            }
                            .onFailure { onToast("Checkout failed: ${it.message}") }
                        gitBusyKey = null
                    }
                }
            )
        }
    }

    if (showReleaseDialog && selectedProject != null) {
        val codeRepos = summary?.repos?.filter { !it.isDocsRepo && it.exists }.orEmpty()
            .ifEmpty { summary?.repos?.filter { it.exists }.orEmpty() }
        StartReleaseDialog(
            api = api,
            project = selectedProject,
            repos = codeRepos,
            initialRepoPath = releaseRepoPath,
            onDismiss = { showReleaseDialog = false },
            onLaunched = { runId ->
                showReleaseDialog = false
                onOpenRun(runId)
            },
            onToast = onToast
        )
    }

    if (showCleanupDialog && selectedProject != null) {
        ProjectCleanupDialog(
            api = api,
            project = selectedProject,
            onDismiss = { showCleanupDialog = false },
            onCleaned = { refreshTick++ },
            onToast = onToast
        )
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize().padding(horizontal = WbSpace.lg),
        verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
    ) {
        item {
            Spacer(modifier = Modifier.height(WbSpace.xs))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    modifier = Modifier.weight(1f).horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                ) {
                    projects.forEach { p ->
                        FilterChipPill(p.name, p.id == selectedProjectId) { onSelectProject(p.id) }
                    }
                }
                IconButton(onClick = {
                    scope.launch {
                        runCatching { api.scanProjects() }
                            .onSuccess { projects = it; onToast("Scanned ${it.size} projects") }
                    }
                }) {
                    Icon(Icons.Default.Refresh, contentDescription = "Scan for projects", tint = Zinc400, modifier = Modifier.size(18.dp))
                }
            }
        }

        if (!loading && projects.isEmpty() && error == null) {
            item {
                EmptyBox(
                    title = "No projects found",
                    subtitle = "Projects are discovered from the folders Workbench scans.",
                    icon = Icons.Default.Search,
                    actionLabel = "Scan for projects",
                    onAction = {
                        scope.launch {
                            runCatching { api.scanProjects() }
                                .onSuccess { projects = it; onToast("Scanned ${it.size} projects") }
                        }
                    }
                )
            }
        }

        // 2-tab segmented switcher: Summary | Issues
        if (selectedProject != null) {
            item {
                Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                    FilterChipPill("Summary", subTab == "summary") { subTab = "summary" }
                    FilterChipPill("Issues (${filteredIssues.size})", subTab == "issues") { subTab = "issues" }
                }
            }
        }

        if (selectedProject != null && subTab == "summary") {
            projectSummaryItems(
                project = selectedProject,
                summary = summary,
                summaryLoading = summaryLoading,
                epics = epics,
                epicsLoading = epicsLoading,
                epicsError = epicsError,
                openPrs = openPrs,
                prsLoading = prsLoading,
                gitBusyKey = gitBusyKey,
                onStartRelease = { rp ->
                    releaseRepoPath = rp
                    showReleaseDialog = true
                },
                onOpenCleanup = { showCleanupDialog = true },
                onRefresh = { refreshTick++ },
                onSelectEpic = { epic ->
                    epicFilter = epic
                    issueState = "all"
                    subTab = "issues"
                },
                onOpenEpicDetail = { epic ->
                    selectedIssue = GitHubIssue(
                        number = epic.number,
                        title = epic.title,
                        state = "OPEN",
                        url = epic.url,
                        updatedAt = epic.updatedAt,
                        labels = epic.labels.map { LabelInfo(name = it) },
                        githubRepo = epic.githubRepo
                    )
                },
                onOpenPrReview = onOpenPrReview,
                onOpenCoordinator = onOpenCoordinator,
                onPauseCoordinator = { repoDir, id ->
                    scope.launch {
                        runCatching { api.pauseCoordinatorRun(repoDir, id) }
                            .onSuccess { onToast("Coordinator paused"); refreshTick++ }
                            .onFailure { onToast("Pause failed: ${it.message}") }
                    }
                },
                onResumeCoordinator = { repoDir, id ->
                    scope.launch {
                        runCatching { api.resumeCoordinatorRun(repoDir, id) }
                            .onSuccess { onToast("Coordinator resumed"); refreshTick++ }
                            .onFailure { onToast("Resume failed: ${it.message}") }
                    }
                },
                onOpenRun = onOpenRun,
                onOpenPty = onOpenPty,
                onGitAction = { repo, action, branch ->
                    val pid = selectedProjectId ?: return@projectSummaryItems
                    gitBusyKey = "${repo.path}:$action"
                    scope.launch {
                        runCatching { api.projectGitAction(pid, action, repo.path, branch) }
                            .onSuccess {
                                onToast(it.output.ifBlank { "${repo.name}: $action ok" })
                                refreshTick++
                            }
                            .onFailure { onToast("${repo.name}: ${it.message}") }
                        gitBusyKey = null
                    }
                },
                onOpenBranchPicker = { repo -> branchPickerRepo = repo },
                onOpenRepoTerminal = { repo ->
                    gitBusyKey = "${repo.path}:terminal"
                    scope.launch {
                        runCatching { api.createPtySession(command = "shell", cwd = repo.path, name = repo.name) }
                            .onSuccess { pty -> onOpenPty(pty.id) }
                            .onFailure { onToast("Terminal failed: ${it.message}") }
                        gitBusyKey = null
                    }
                }
            )
        } else {
            epicFilter?.let { ef ->
                item {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        StatusPill("Epic #${ef.number}: ${ef.title}", Indigo400)
                        TextButton(onClick = { epicFilter = null; issueState = "open" }) {
                            Text("Clear", color = Zinc400, fontSize = WbType.Caption)
                        }
                    }
                }
            }
            if (error != null) item { ErrorBanner(error!!, onRetry = { error = null; loadProjects(); refreshTick++ }) }
            if (loading) item { LoadingBox("Loading issues…") }
            else if (filteredIssues.isEmpty()) item {
                EmptyBox(
                    title = "No matching issues",
                    subtitle = if (epicFilter != null) "No issues belong to this epic in the current list." else "Issues from this project's GitHub repos appear here.",
                    icon = Icons.Default.Info,
                    actionLabel = "Refresh",
                    onAction = { refreshTick++ }
                )
            }
            else {
                item { SectionLabel("Issues (${filteredIssues.size})") }
                items(filteredIssues, key = { "${it.githubRepo}-${it.number}" }) { issue ->
                    WbCard(onClick = { selectedIssue = issue }) {
                        Text("#${issue.number} · ${issue.title}", color = Zinc100, fontSize = WbType.Body, fontWeight = WbType.Strong)
                        Spacer(modifier = Modifier.height(WbSpace.xs))
                        Text(
                            text = buildList {
                                add(issue.githubRepo)
                                if (issue.state.equals("closed", ignoreCase = true)) add("closed")
                                issue.labels.mapNotNull { it.name }.take(3).forEach { add("#$it") }
                            }.joinToString(" · "),
                            color = Zinc400,
                            fontSize = WbType.Caption
                        )
                    }
                }
            }
        }
        item { Spacer(modifier = Modifier.height(WbSpace.lg)) }
    }
}

/** Number of failing CI checks on a PR; 0 when none fail or checks are unknown. */
private fun failedCheckCount(checks: List<com.workbench.mobile.api.PrCheck>?): Int =
    checks.orEmpty().count {
        (it.conclusion ?: it.state ?: "").lowercase() in setOf("failure", "failed", "timed_out", "action_required", "cancelled", "error")
    }

private fun formatRelativeTime(iso: String?): String {
    if (iso.isNullOrBlank()) return ""
    return runCatching {
        val instant = Instant.parse(iso)
        val mins = Duration.between(instant, Instant.now()).toMinutes().coerceAtLeast(0)
        when {
            mins < 1 -> "just now"
            mins < 60 -> "${mins}m ago"
            mins < 24 * 60 -> "${mins / 60}h ago"
            mins < 30 * 24 * 60 -> "${mins / (24 * 60)}d ago"
            else -> iso.take(10)
        }
    }.getOrElse { iso.take(10) }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun IssueDetailScreen(
    api: WorkbenchApi,
    projectId: String,
    issue: GitHubIssue,
    onBack: () -> Unit,
    onOpenRun: (String) -> Unit,
    onToast: (String) -> Unit
) {
    BackHandler { onBack() }

    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var detail by remember { mutableStateOf<GitHubIssueDetail?>(null) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var launching by remember { mutableStateOf(false) }

    fun load() {
        scope.launch {
            loading = true
            runCatching { api.issueDetail(projectId, issue.number, issue.githubRepo) }
                .onSuccess { detail = it; error = null }
                .onFailure { error = it.message ?: "Failed to load issue details" }
            loading = false
        }
    }

    LaunchedEffect(api.baseUrl, projectId, issue.githubRepo, issue.number) { load() }

    val title = detail?.title?.takeIf { it.isNotBlank() } ?: issue.title
    val state = (detail?.state ?: issue.state).lowercase()
    val body = detail?.body?.takeIf { it.isNotBlank() } ?: issue.body?.takeIf { it.isNotBlank() }
    val labels = (detail?.labels ?: issue.labels).mapNotNull { it.name?.takeIf { n -> n.isNotBlank() } }
    val assignees = (detail?.assignees ?: issue.assignees).mapNotNull { it.login?.takeIf { l -> l.isNotBlank() } }
    val comments = detail?.comments.orEmpty()
    val issueUrl = detail?.url?.takeIf { it.isNotBlank() } ?: issue.url

    Column(modifier = Modifier.fillMaxSize()) {
        // Compact top action bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = WbSpace.sm, vertical = WbSpace.sm),
            verticalAlignment = Alignment.CenterVertically
        ) {
            IconButton(onClick = onBack, modifier = Modifier.size(48.dp)) {
                Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = Zinc100)
            }
            Text(
                text = "${issue.githubRepo.substringAfterLast('/')}#${issue.number}",
                color = Zinc400,
                fontSize = WbType.Caption,
                fontFamily = WbMono,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).padding(horizontal = WbSpace.xs)
            )
            IconButton(onClick = { load() }, modifier = Modifier.size(48.dp)) {
                Icon(Icons.Default.Refresh, contentDescription = "Reload", tint = Zinc400, modifier = Modifier.size(18.dp))
            }
            if (issueUrl.isNotBlank()) {
                IconButton(
                    onClick = {
                        runCatching {
                            context.startActivity(
                                Intent(Intent.ACTION_VIEW, Uri.parse(issueUrl)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                            )
                        }
                    },
                    modifier = Modifier.size(48.dp)
                ) {
                    Icon(Icons.AutoMirrored.Filled.OpenInNew, contentDescription = "Open on GitHub", tint = Zinc400, modifier = Modifier.size(18.dp))
                }
            }
            Spacer(modifier = Modifier.width(WbSpace.xs))
            Button(
                enabled = !launching && !issue.coordinatorClaimed,
                onClick = {
                    if (launching) return@Button
                    launching = true
                    scope.launch {
                        runCatching {
                            api.createRun(
                                prompt = "/blubird:implement-issue ${issue.number}",
                                projectId = projectId,
                                skillId = "implement-issue",
                                title = "#${issue.number} $title",
                                issueNumber = issue.number,
                                githubRepo = issue.githubRepo
                            )
                        }.onSuccess { run ->
                            launching = false
                            onToast("Started #${issue.number}")
                            onOpenRun(run.id)
                        }.onFailure {
                            launching = false
                            onToast(it.message ?: "Failed")
                        }
                    }
                },
                shape = WbRadius.Small,
                contentPadding = PaddingValues(horizontal = WbSpace.sm, vertical = WbSpace.sm),
                colors = ButtonDefaults.buttonColors(containerColor = Indigo500, contentColor = OnAccent),
                modifier = Modifier.heightIn(min = 48.dp)
            ) {
                Icon(Icons.Default.PlayArrow, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(modifier = Modifier.width(WbSpace.xs))
                Text(if (launching) "Starting…" else "Run", fontSize = WbType.Body, fontWeight = WbType.Strong)
            }
        }

        LazyColumn(
            modifier = Modifier
                .weight(1f)
                .padding(horizontal = WbSpace.lg),
            verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
        ) {
            // Title + state + metadata header
            item {
                Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                    Text(
                        text = title,
                        color = Zinc100,
                        fontSize = WbType.Heading,
                        fontWeight = WbType.Strong,
                        lineHeight = WbType.HeadingLine,
                        modifier = Modifier.semantics { heading() }
                    )
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
                        verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
                    ) {
                        if (issue.coordinatorClaimed) StatusPill("Claimed by coordinator", Amber400)
                        StatusPill(
                            text = if (state == "open") "Open" else "Closed",
                            color = if (state == "open") Emerald400 else Indigo400
                        )
                        detail?.author?.login?.let { login ->
                            val created = formatRelativeTime(detail?.createdAt)
                            Text(
                                text = "opened by $login" + if (created.isNotBlank()) " · $created" else "",
                                color = Zinc400,
                                fontSize = WbType.Caption,
                                modifier = Modifier.align(Alignment.CenterVertically)
                            )
                        }
                        val updated = formatRelativeTime(detail?.updatedAt?.ifBlank { issue.updatedAt } ?: issue.updatedAt)
                        if (updated.isNotBlank()) {
                            Text(
                                text = "updated $updated",
                                color = Zinc500,
                                fontSize = WbType.Caption,
                                modifier = Modifier.align(Alignment.CenterVertically)
                            )
                        }
                    }
                    if (labels.isNotEmpty() || assignees.isNotEmpty() || !detail?.milestone?.title.isNullOrBlank()) {
                        WbCard {
                            if (labels.isNotEmpty()) {
                                FlowRow(
                                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
                                    verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
                                ) {
                                    labels.forEach { lbl ->
                                        Box(
                                            modifier = Modifier
                                                .clip(CircleShape)
                                                .background(Zinc800)
                                                .border(1.dp, Zinc700, CircleShape)
                                                .padding(horizontal = WbSpace.sm, vertical = WbSpace.xs)
                                        ) {
                                            Text(lbl, color = Zinc200, fontSize = WbType.Caption)
                                        }
                                    }
                                }
                            }
                            if (assignees.isNotEmpty()) {
                                if (labels.isNotEmpty()) Spacer(modifier = Modifier.height(WbSpace.sm))
                                Text(
                                    text = "Assignees: ${assignees.joinToString(", ") { "@$it" }}",
                                    color = Zinc400,
                                    fontSize = WbType.Caption
                                )
                            }
                            detail?.milestone?.title?.takeIf { it.isNotBlank() }?.let { ms ->
                                Spacer(modifier = Modifier.height(WbSpace.xs))
                                Text("Milestone: $ms", color = Zinc400, fontSize = WbType.Caption)
                            }
                        }
                    }
                }
            }

            // Issue description
            item {
                WbCard {
                    if (body != null) {
                        MarkdownText(markdown = body, fontSize = WbType.Body, lineHeight = WbType.BodyLine)
                    } else if (loading && detail == null) {
                        Text("Loading description…", color = Zinc500, fontSize = WbType.Caption, fontStyle = FontStyle.Italic)
                    } else {
                        Text("No description provided.", color = Zinc500, fontSize = WbType.Caption, fontStyle = FontStyle.Italic)
                    }
                }
            }

            // Comments section
            item {
                SectionLabel(
                    title = if (detail != null) "Comments (${comments.size})" else "Comments"
                )
            }

            if (error != null) {
                item { ErrorBanner(error!!, onRetry = { load() }) }
            }

            if (loading && detail == null) {
                item { LoadingBox("Loading comments…") }
            } else if (comments.isEmpty() && error == null) {
                item {
                    Text(
                        text = "No comments.",
                        color = Zinc500,
                        fontSize = WbType.Caption,
                        modifier = Modifier.padding(vertical = WbSpace.xs)
                    )
                }
            } else {
                items(comments) { c ->
                    WbCard {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = c.author?.login ?: "ghost",
                                    color = Indigo400,
                                    fontSize = WbType.Caption,
                                    fontWeight = WbType.Strong
                                )
                                c.authorAssociation?.takeIf { it.isNotBlank() && it != "NONE" }?.let { assoc ->
                                    Box(
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(4.dp))
                                            .border(1.dp, Zinc700, RoundedCornerShape(4.dp))
                                            .padding(horizontal = WbSpace.xs, vertical = 1.dp)
                                    ) {
                                        Text(assoc.lowercase(), color = Zinc500, fontSize = WbType.Caption)
                                    }
                                }
                            }
                            val ago = formatRelativeTime(c.createdAt)
                            if (ago.isNotBlank()) {
                                Text(ago, color = Zinc500, fontSize = WbType.Caption)
                            }
                        }
                        Spacer(modifier = Modifier.height(WbSpace.sm))
                        HorizontalDivider(color = Zinc800)
                        Spacer(modifier = Modifier.height(WbSpace.sm))
                        MarkdownText(markdown = c.body, fontSize = WbType.Body, lineHeight = WbType.BodyLine)
                    }
                }
            }

            item { Spacer(modifier = Modifier.height(WbSpace.lg)) }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PrReviewScreen(
    api: WorkbenchApi,
    selectedProjectId: String?,
    onSelectProject: (String?) -> Unit,
    onToast: (String) -> Unit
) {
    val scope = rememberCoroutineScope()
    var projects by remember { mutableStateOf<List<ProjectRecord>>(emptyList()) }
    var prs by remember { mutableStateOf<List<GitHubPr>>(emptyList()) }
    var selectedPr by remember { mutableStateOf<GitHubPr?>(null) }
    var prDetail by remember { mutableStateOf<PrDetailResponse?>(null) }
    var prDetailLoading by remember { mutableStateOf(false) }
    var prDetailError by remember { mutableStateOf<String?>(null) }
    var confirmMerge by remember { mutableStateOf(false) }
    var commentText by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(api.baseUrl) {
        runCatching { api.listProjects() }
            .onSuccess { list ->
                projects = list
                if (selectedProjectId == null && list.isNotEmpty()) onSelectProject(list.first().id)
                else if (list.isEmpty()) loading = false
            }
            .onFailure {
                error = it.message
                loading = false
            }
    }

    var refreshTick by remember { mutableStateOf(0) }

    LaunchedEffect(api.baseUrl, selectedProjectId, refreshTick) {
        val pid = selectedProjectId ?: run {
            loading = false
            return@LaunchedEffect
        }
        loading = true
        runCatching { api.projectPrs(pid) }
            .onSuccess { prs = it; error = null }
            .onFailure { error = it.message }
        loading = false
    }

    val curPr = selectedPr
    if (curPr != null && selectedProjectId != null) {
        val context = LocalContext.current
        var prDetailRefreshTick by remember { mutableStateOf(0) }
        var actionBusy by remember { mutableStateOf(false) }
        var checksExpanded by remember(curPr.number) { mutableStateOf<Boolean?>(null) }
        var expandedFiles by remember(curPr.number) { mutableStateOf<Set<String>>(emptySet()) }

        BackHandler { selectedPr = null; prDetail = null }
        LaunchedEffect(api.baseUrl, selectedProjectId, curPr.githubRepo, curPr.number, prDetailRefreshTick) {
            prDetailLoading = true
            prDetailError = null
            runCatching { api.projectPrDetail(selectedProjectId, curPr.number, curPr.githubRepo) }
                .onSuccess { d ->
                    prDetail = d
                    if (checksExpanded == null) {
                        val hasIssue = d.detail.statusCheckRollup.orEmpty().any { ch ->
                            val st = (ch.conclusion ?: ch.state ?: ch.status ?: "").lowercase()
                            st !in setOf("success", "skipped", "neutral")
                        }
                        checksExpanded = hasIssue
                    }
                    if (expandedFiles.isEmpty() && d.diffFiles.size <= 3) {
                        expandedFiles = d.diffFiles.map { it.newPath.ifBlank { it.oldPath } }.toSet()
                    }
                }
                .onFailure { prDetailError = it.message ?: "Failed to load PR detail" }
            prDetailLoading = false
        }

        val prUrl = curPr.url
        val prTitle = prDetail?.detail?.title?.takeIf { it.isNotBlank() } ?: curPr.title

        Column(modifier = Modifier.fillMaxSize()) {
            // Compact top bar
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = WbSpace.sm, vertical = WbSpace.sm),
                verticalAlignment = Alignment.CenterVertically
            ) {
                IconButton(onClick = { selectedPr = null; prDetail = null }, modifier = Modifier.size(48.dp)) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = Zinc100)
                }
                Text(
                    text = "${curPr.githubRepo.substringAfterLast('/')}#${curPr.number}",
                    color = Zinc400,
                    fontSize = WbType.Caption,
                    fontFamily = WbMono,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f).padding(horizontal = WbSpace.xs)
                )
                IconButton(onClick = { prDetailRefreshTick++ }, modifier = Modifier.size(48.dp)) {
                    Icon(Icons.Default.Refresh, contentDescription = "Reload", tint = Zinc400, modifier = Modifier.size(18.dp))
                }
                if (prUrl.isNotBlank()) {
                    IconButton(
                        onClick = {
                            runCatching {
                                context.startActivity(
                                    Intent(Intent.ACTION_VIEW, Uri.parse(prUrl)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                )
                            }
                        },
                        modifier = Modifier.size(48.dp)
                    ) {
                        Icon(Icons.AutoMirrored.Filled.OpenInNew, contentDescription = "Open on GitHub", tint = Zinc400, modifier = Modifier.size(18.dp))
                    }
                }
            }

            LazyColumn(
                modifier = Modifier.weight(1f).padding(horizontal = WbSpace.lg),
                verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
            ) {
                // Full PR Title + branch + stats
                item {
                    Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                        Text(
                            text = prTitle,
                            color = Zinc100,
                            fontSize = WbType.Heading,
                            fontWeight = WbType.Strong,
                            lineHeight = WbType.HeadingLine,
                            modifier = Modifier.semantics { heading() }
                        )
                        Row(
                            modifier = Modifier.horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            if (curPr.isDraft) StatusPill("draft", Zinc400)
                            curPr.reviewDecision?.takeIf { it.isNotBlank() }?.let { rd ->
                                StatusPill(rd.lowercase())
                            }
                            Text(
                                text = "${curPr.headRefName} → ${curPr.baseRefName}",
                                color = Zinc400,
                                fontSize = WbType.Caption,
                                fontFamily = WbMono
                            )
                        }
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            curPr.author?.login?.let { login ->
                                Text("by $login", color = Zinc500, fontSize = WbType.Caption)
                            }
                            val adds = prDetail?.detail?.additions ?: curPr.additions
                            val dels = prDetail?.detail?.deletions ?: curPr.deletions
                            if (adds != null || dels != null) {
                                Text("+${adds ?: 0}", color = Emerald400, fontSize = WbType.Caption, fontFamily = WbMono, fontWeight = WbType.Strong)
                                Text("-${dels ?: 0}", color = Rose400, fontSize = WbType.Caption, fontFamily = WbMono, fontWeight = WbType.Strong)
                            }
                            prDetail?.diffFiles?.size?.let { n ->
                                Text("$n file${if (n == 1) "" else "s"}", color = Zinc500, fontSize = WbType.Caption)
                            }
                        }
                    }
                }

                // Compact action bar
                item {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
                        verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
                    ) {
                        OutlinedButton(
                            enabled = !actionBusy,
                            onClick = {
                                actionBusy = true
                                scope.launch {
                                    runCatching { api.submitPrReview(selectedProjectId, curPr.number, curPr.githubRepo, "APPROVE", "") }
                                        .onSuccess { onToast("PR approved"); prDetailRefreshTick++ }
                                        .onFailure { onToast(it.message ?: "Approve failed") }
                                    actionBusy = false
                                }
                            },
                            shape = WbRadius.Small,
                            contentPadding = PaddingValues(horizontal = WbSpace.md, vertical = WbSpace.sm),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = Emerald400),
                            modifier = Modifier.heightIn(min = 48.dp)
                        ) { Text("Approve", fontSize = WbType.Body, fontWeight = WbType.Strong) }

                        Button(
                            enabled = !actionBusy,
                            onClick = { confirmMerge = true },
                            shape = WbRadius.Small,
                            contentPadding = PaddingValues(horizontal = WbSpace.md, vertical = WbSpace.sm),
                            colors = ButtonDefaults.buttonColors(containerColor = Indigo500, contentColor = OnAccent),
                            modifier = Modifier.heightIn(min = 48.dp)
                        ) { Text("Squash merge", fontSize = WbType.Body, fontWeight = WbType.Strong) }

                        if (curPr.isDraft) {
                            OutlinedButton(
                                enabled = !actionBusy,
                                shape = WbRadius.Small,
                                contentPadding = PaddingValues(horizontal = WbSpace.sm, vertical = WbSpace.sm),
                                modifier = Modifier.heightIn(min = 48.dp),
                                onClick = {
                                    actionBusy = true
                                    scope.launch {
                                        runCatching { api.setPrReady(selectedProjectId, curPr.number, curPr.githubRepo, true) }
                                            .onSuccess { onToast("Marked ready"); prDetailRefreshTick++ }
                                            .onFailure { onToast(it.message ?: "Failed") }
                                        actionBusy = false
                                    }
                                }
                            ) { Text("Mark ready", fontSize = WbType.Body) }
                        }

                        OutlinedButton(
                            enabled = !actionBusy,
                            shape = WbRadius.Small,
                            contentPadding = PaddingValues(horizontal = WbSpace.sm, vertical = WbSpace.sm),
                            modifier = Modifier.heightIn(min = 48.dp),
                            onClick = {
                                actionBusy = true
                                scope.launch {
                                    runCatching { api.updatePrBranch(selectedProjectId, curPr.number, curPr.githubRepo) }
                                        .onSuccess { onToast("Branch updated"); prDetailRefreshTick++ }
                                        .onFailure { onToast(it.message ?: "Update failed") }
                                    actionBusy = false
                                }
                            }
                        ) { Text("Update branch", fontSize = WbType.Body) }

                        OutlinedButton(
                            enabled = !actionBusy,
                            shape = WbRadius.Small,
                            contentPadding = PaddingValues(horizontal = WbSpace.sm, vertical = WbSpace.sm),
                            modifier = Modifier.heightIn(min = 48.dp),
                            onClick = {
                                actionBusy = true
                                scope.launch {
                                    runCatching { api.rerunFailedChecks(selectedProjectId, curPr.number, curPr.githubRepo) }
                                        .onSuccess { onToast("Rerunning failed checks"); prDetailRefreshTick++ }
                                        .onFailure { onToast(it.message ?: "Rerun failed") }
                                    actionBusy = false
                                }
                            }
                        ) { Text("Rerun CI", fontSize = WbType.Body) }
                    }
                }

                val detail = prDetail
                if (detail == null) {
                    if (prDetailLoading) {
                        item { LoadingBox("Loading PR details & diff…") }
                    } else if (prDetailError != null) {
                        item { ErrorBanner(prDetailError!!, onRetry = { prDetailRefreshTick++ }) }
                    }
                } else {
                    if (!detail.detail.body.isNullOrBlank()) {
                        item {
                            WbCard {
                                MarkdownText(markdown = detail.detail.body, fontSize = WbType.Body, lineHeight = WbType.BodyLine)
                            }
                        }
                    }

                    // Compact collapsible CI Checks card
                    val checks = detail.detail.statusCheckRollup.orEmpty()
                    if (checks.isNotEmpty()) {
                        item {
                            val passed = checks.count { (it.conclusion ?: it.state ?: "").equals("success", true) }
                            val failed = checks.count {
                                (it.conclusion ?: it.state ?: "").lowercase() in setOf("failure", "failed", "timed_out", "action_required", "cancelled", "error")
                            }
                            val skipped = checks.count { (it.conclusion ?: it.state ?: "").lowercase() in setOf("skipped", "neutral") }
                            val pending = (checks.size - passed - failed - skipped).coerceAtLeast(0)
                            val summaryColor = when {
                                failed > 0 -> Rose400
                                pending > 0 -> Amber400
                                passed > 0 -> Emerald400
                                else -> Zinc400
                            }
                            val summaryText = buildList {
                                if (failed > 0) add("$failed failed")
                                if (pending > 0) add("$pending running")
                                if (passed > 0) add("$passed passed")
                                if (skipped > 0) add("$skipped skipped")
                            }.joinToString(" · ")
                            val isExpanded = checksExpanded == true

                            WbCard(
                                borderColor = if (failed > 0) Rose400.copy(alpha = 0.5f) else Zinc800,
                                onClick = { checksExpanded = !isExpanded }
                            ) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .semantics { stateDescription = if (isExpanded) "Expanded" else "Collapsed" },
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Text(
                                        text = "CI checks (${checks.size})",
                                        color = Zinc100,
                                        fontSize = WbType.Body,
                                        fontWeight = WbType.Strong
                                    )
                                    Row(
                                        horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        StatusPill(summaryText.ifBlank { "checks" }, color = summaryColor)
                                        Text(
                                            text = if (isExpanded) "▾" else "▸",
                                            color = Zinc400,
                                            fontSize = WbType.Caption
                                        )
                                    }
                                }
                                if (isExpanded) {
                                    Spacer(modifier = Modifier.height(WbSpace.sm))
                                    HorizontalDivider(color = Zinc800)
                                    Spacer(modifier = Modifier.height(WbSpace.sm))
                                    Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                                        checks.forEach { ch ->
                                            val rawStatus = ch.conclusion?.takeIf { it.isNotBlank() }
                                                ?: ch.state?.takeIf { it.isNotBlank() }
                                                ?: ch.status?.takeIf { it.isNotBlank() }
                                                ?: "pending"
                                            Row(
                                                modifier = Modifier.fillMaxWidth(),
                                                horizontalArrangement = Arrangement.SpaceBetween,
                                                verticalAlignment = Alignment.CenterVertically
                                            ) {
                                                Text(
                                                    text = ch.name ?: ch.context ?: "check",
                                                    color = Zinc200,
                                                    fontSize = WbType.Caption,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                    modifier = Modifier.weight(1f)
                                                )
                                                Spacer(modifier = Modifier.width(WbSpace.sm))
                                                StatusPill(rawStatus.lowercase())
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // Collapsible color-coded Changed Files diff cards
                    if (detail.diffFiles.isNotEmpty()) {
                        item { SectionLabel("Changed files (${detail.diffFiles.size})") }
                        items(detail.diffFiles, key = { it.newPath.ifBlank { it.oldPath } }) { f ->
                            val path = f.newPath.ifBlank { f.oldPath }
                            val isFileOpen = path in expandedFiles
                            WbCard(
                                modifier = Modifier.semantics { stateDescription = if (isFileOpen) "Expanded" else "Collapsed" },
                                onClick = {
                                expandedFiles = if (isFileOpen) expandedFiles - path else expandedFiles + path
                            }) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Text(
                                        text = path,
                                        color = Zinc100,
                                        fontSize = WbType.Caption,
                                        fontFamily = WbMono,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f)
                                    )
                                    Spacer(modifier = Modifier.width(WbSpace.sm))
                                    Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.xs), verticalAlignment = Alignment.CenterVertically) {
                                        Text("+${f.additions}", color = Emerald400, fontSize = WbType.Caption, fontFamily = WbMono, fontWeight = WbType.Strong)
                                        Text("-${f.deletions}", color = Rose400, fontSize = WbType.Caption, fontFamily = WbMono, fontWeight = WbType.Strong)
                                        Text(if (isFileOpen) "▾" else "▸", color = Zinc400, fontSize = WbType.Caption)
                                    }
                                }
                                if (isFileOpen && f.hunks.isNotEmpty()) {
                                    Spacer(modifier = Modifier.height(WbSpace.sm))
                                    val coloredDiff = remember(f) {
                                        buildAnnotatedString {
                                            f.hunks.forEachIndexed { hIdx, hunk ->
                                                if (hIdx > 0) append("\n")
                                                if (hunk.header.isNotBlank()) {
                                                    withStyle(SpanStyle(color = Indigo400)) {
                                                        append("${hunk.header}\n")
                                                    }
                                                }
                                                hunk.lines.take(80).forEachIndexed { lIdx, l ->
                                                    val prefix = when (l.kind) { "add" -> "+"; "del" -> "-"; else -> " " }
                                                    val lineColor = when (l.kind) {
                                                        "add" -> Emerald400
                                                        "del" -> Rose400
                                                        else -> Zinc400
                                                    }
                                                    val lineBg = when (l.kind) {
                                                        "add" -> Emerald400.copy(alpha = 0.08f)
                                                        "del" -> Rose400.copy(alpha = 0.08f)
                                                        else -> Color.Unspecified
                                                    }
                                                    withStyle(SpanStyle(color = lineColor, background = lineBg)) {
                                                        append("$prefix${l.content}")
                                                    }
                                                    if (lIdx < hunk.lines.take(80).lastIndex) append("\n")
                                                }
                                            }
                                        }
                                    }
                                    Box(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clip(WbRadius.Small)
                                            .background(Zinc950)
                                            .border(1.dp, Zinc800, WbRadius.Small)
                                            .horizontalScroll(rememberScrollState())
                                            .padding(WbSpace.sm)
                                    ) {
                                        Text(
                                            text = coloredDiff,
                                            fontSize = WbType.Caption,
                                            fontFamily = WbMono,
                                            lineHeight = WbType.CaptionLine,
                                            softWrap = false
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                item {
                    SectionLabel("Post comment")
                    WbCard {
                        VoiceOutlinedTextField(
                            value = commentText,
                            onValueChange = { commentText = it },
                            placeholder = { Text("Write a PR comment…", fontSize = WbType.Caption) },
                            minLines = 2,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Spacer(modifier = Modifier.height(WbSpace.sm))
                        Button(
                            onClick = {
                                scope.launch {
                                    runCatching { api.postPrComment(selectedProjectId, curPr.number, curPr.githubRepo, commentText.trim()) }
                                        .onSuccess { commentText = ""; onToast("Comment posted"); prDetailRefreshTick++ }
                                        .onFailure { onToast(it.message ?: "Failed") }
                                }
                            },
                            enabled = commentText.isNotBlank(),
                            shape = WbRadius.Small,
                            colors = ButtonDefaults.buttonColors(containerColor = Indigo500, contentColor = OnAccent),
                            modifier = Modifier.heightIn(min = 48.dp)
                        ) { Text("Comment", fontSize = WbType.Body) }
                    }
                }
                item { Spacer(modifier = Modifier.height(WbSpace.lg)) }
            }
        }

        if (confirmMerge) {
            AlertDialog(
                onDismissRequest = { confirmMerge = false },
                containerColor = Zinc900,
                title = { Text("Squash merge #${curPr.number}?", color = Zinc100, fontSize = WbType.Heading, fontWeight = WbType.Strong, modifier = Modifier.semantics { heading() }) },
                text = { Text("Merge ${curPr.headRefName} into ${curPr.baseRefName} and delete branch?", color = Zinc400, fontSize = WbType.Body) },
                confirmButton = {
                    Button(
                        onClick = {
                            confirmMerge = false
                            scope.launch {
                                runCatching { api.mergePr(selectedProjectId, curPr.number, curPr.githubRepo) }
                                    .onSuccess { onToast("PR merged"); selectedPr = null; prDetail = null }
                                    .onFailure { onToast(it.message ?: "Merge failed") }
                            }
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = Indigo500, contentColor = OnAccent)
                    ) { Text("Squash merge") }
                },
                dismissButton = {
                    TextButton(onClick = { confirmMerge = false }) { Text("Cancel", color = Zinc400) }
                }
            )
        }
        return
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize().padding(horizontal = WbSpace.lg),
        verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
    ) {
        item {
            Spacer(modifier = Modifier.height(WbSpace.xs))
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    modifier = Modifier.weight(1f).horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                ) {
                    projects.forEach { p ->
                        FilterChipPill(p.name, p.id == selectedProjectId) { onSelectProject(p.id) }
                    }
                }
                IconButton(onClick = { refreshTick++ }) {
                    Icon(Icons.Default.Refresh, contentDescription = "Refresh", tint = Zinc400, modifier = Modifier.size(18.dp))
                }
            }
        }
        if (error != null) item { ErrorBanner(error!!, onRetry = { refreshTick++ }) }
        if (loading) item { LoadingBox("Loading pull requests…") }
        else if (prs.isEmpty()) item {
            EmptyBox(
                title = "No open pull requests",
                subtitle = "Open PRs for this project's repos show up here for review and merge.",
                icon = Icons.Default.Info,
                actionLabel = "Refresh",
                onAction = { refreshTick++ }
            )
        }
        else {
            items(prs, key = { "${it.githubRepo}-${it.number}" }) { pr ->
                WbCard(onClick = { selectedPr = pr }) {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text("#${pr.number} ${pr.title}", color = Zinc100, fontSize = WbType.Body, fontWeight = WbType.Strong, modifier = Modifier.weight(1f))
                        Spacer(modifier = Modifier.width(WbSpace.sm))
                        StatusPill(if (pr.isDraft) "draft" else pr.reviewDecision?.takeIf { it.isNotBlank() } ?: pr.state)
                    }
                    val failedChecks = failedCheckCount(pr.statusCheckRollup)
                    if (failedChecks > 0 || pr.mergeable == "CONFLICTING") {
                        Spacer(modifier = Modifier.height(WbSpace.sm))
                        Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                            if (failedChecks > 0) StatusPill("CI failing ($failedChecks)", Rose400)
                            if (pr.mergeable == "CONFLICTING") StatusPill("Merge conflicts", Amber400)
                        }
                    }
                    Spacer(modifier = Modifier.height(WbSpace.xs))
                    Text("${pr.headRefName} → ${pr.baseRefName} · @${pr.author?.login ?: "?"}", color = Zinc400, fontSize = WbType.Caption)
                }
            }
        }
        item { Spacer(modifier = Modifier.height(WbSpace.lg)) }
    }
}

@Composable
fun FlowsScreen(
    api: WorkbenchApi,
    selectedProjectId: String?,
    onSelectProject: (String?) -> Unit
) {
    var projects by remember { mutableStateOf<List<ProjectRecord>>(emptyList()) }
    var ctx by remember { mutableStateOf<FlowContext?>(null) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(api.baseUrl) {
        runCatching { api.listProjects() }
            .onSuccess { list ->
                projects = list
                if (selectedProjectId == null && list.isNotEmpty()) onSelectProject(list.first().id)
                else if (list.isEmpty()) loading = false
            }
            .onFailure {
                error = it.message
                loading = false
            }
    }

    var refreshTick by remember { mutableStateOf(0) }

    LaunchedEffect(api.baseUrl, selectedProjectId, refreshTick) {
        val pid = selectedProjectId ?: run {
            loading = false
            return@LaunchedEffect
        }
        loading = true
        runCatching { api.projectFlowContext(pid) }
            .onSuccess { ctx = it; error = null }
            .onFailure { ctx = null; error = it.message }
        loading = false
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize().padding(horizontal = WbSpace.lg),
        verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
    ) {
        item {
            Spacer(modifier = Modifier.height(WbSpace.xs))
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    modifier = Modifier.weight(1f).horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                ) {
                    projects.forEach { p ->
                        FilterChipPill(p.name, p.id == selectedProjectId) { onSelectProject(p.id) }
                    }
                }
                IconButton(onClick = { refreshTick++ }) {
                    Icon(Icons.Default.Refresh, contentDescription = "Refresh", tint = Zinc400, modifier = Modifier.size(18.dp))
                }
            }
        }
        if (error != null) item { ErrorBanner(error!!, onRetry = { refreshTick++ }) }
        if (loading) item { LoadingBox("Loading flow context…") }
        else if (ctx == null) item {
            EmptyBox(
                title = "No flow context available",
                subtitle = "Repositories and PRDs for the selected project appear here.",
                icon = Icons.Default.Info,
                actionLabel = "Refresh",
                onAction = { refreshTick++ }
            )
        }
        else {
            val c = ctx!!
            if (c.map.isNotEmpty()) {
                item { SectionLabel("Repositories (${c.map.size})") }
                items(c.map) { repo ->
                    WbCard {
                        Text(repo.name, color = Zinc100, fontSize = WbType.Body, fontWeight = WbType.Strong)
                        Text("${repo.role ?: "repo"} · ${repo.relPath}", color = Zinc400, fontSize = WbType.Caption, fontFamily = WbMono)
                    }
                }
            }
            if (c.prds.isNotEmpty()) {
                item { SectionLabel("PRDs (${c.prds.size})") }
                items(c.prds) { prd ->
                    WbCard {
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            Text(prd.title ?: prd.path.substringAfterLast('/'), color = Zinc100, fontSize = WbType.Body, fontWeight = WbType.Strong, modifier = Modifier.weight(1f))
                            prd.status?.let { StatusPill(it) }
                        }
                        Text(prd.path, color = Zinc400, fontSize = WbType.Caption, fontFamily = WbMono)
                    }
                }
            }
            if (c.map.isEmpty() && c.prds.isEmpty()) {
                item {
                    EmptyBox(
                        title = "No repos or PRDs found for this project",
                        subtitle = "Add a repo map or PRD files to the project, then refresh.",
                        icon = Icons.Default.Search,
                        actionLabel = "Refresh",
                        onAction = { refreshTick++ }
                    )
                }
            }
        }
        item { Spacer(modifier = Modifier.height(WbSpace.lg)) }
    }
}
