package com.workbench.mobile.ui.screens

import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.workbench.mobile.api.CleanupIssueTarget
import com.workbench.mobile.api.CleanupPreviewResponse
import com.workbench.mobile.api.CleanupRunReq
import com.workbench.mobile.api.CleanupRunResult
import com.workbench.mobile.api.CleanupWorktreeTarget
import com.workbench.mobile.api.GitHubPr
import com.workbench.mobile.api.ProjectCleanupConfig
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
import com.workbench.mobile.ui.Zinc800
import com.workbench.mobile.ui.Zinc900
import com.workbench.mobile.ui.Zinc950
import com.workbench.mobile.ui.VoiceOutlinedTextField
import com.workbench.mobile.ui.wbTextFieldColors
import kotlinx.coroutines.launch

internal fun formatDiskBytes(bytes: Long): String {
    if (bytes <= 0L) return "0 B"
    val units = listOf("B", "KB", "MB", "GB", "TB")
    var idx = 0
    var value = bytes.toDouble()
    while (value >= 1024.0 && idx < units.lastIndex) {
        value /= 1024.0
        idx++
    }
    return if (value >= 10.0 || idx == 0) "${value.toInt()} ${units[idx]}" else String.format("%.1f %s", value, units[idx])
}

@OptIn(ExperimentalLayoutApi::class)
internal fun LazyListScope.projectSummaryItems(
    project: ProjectRecord,
    summary: ProjectSummaryResponse?,
    summaryLoading: Boolean,
    epics: List<ProjectEpicSummary>,
    epicsLoading: Boolean,
    epicsError: String?,
    openPrs: List<GitHubPr>,
    prsLoading: Boolean,
    gitBusyKey: String?,
    onStartRelease: (repoPath: String?) -> Unit,
    onOpenCleanup: () -> Unit,
    onRefresh: () -> Unit,
    onSelectEpic: (ProjectEpicSummary) -> Unit,
    onOpenEpicDetail: (ProjectEpicSummary) -> Unit,
    onOpenPrReview: () -> Unit,
    onOpenCoordinator: () -> Unit,
    onPauseCoordinator: (repoDir: String, id: String) -> Unit,
    onResumeCoordinator: (repoDir: String, id: String) -> Unit,
    onOpenRun: (String) -> Unit,
    onOpenPty: (String) -> Unit,
    onGitAction: (repo: RepoSummaryInfo, action: String, branch: String?) -> Unit,
    onOpenBranchPicker: (RepoSummaryInfo) -> Unit,
    onOpenRepoTerminal: (RepoSummaryInfo) -> Unit
) {
    // Top actions
    item {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
            verticalAlignment = Alignment.CenterVertically
        ) {
            val codeRepos = summary?.repos?.filter { !it.isDocsRepo && it.exists }.orEmpty()
                .ifEmpty { summary?.repos?.filter { it.exists }.orEmpty() }
            Button(
                onClick = { onStartRelease(codeRepos.firstOrNull()?.path) },
                colors = ButtonDefaults.buttonColors(containerColor = Indigo500, contentColor = OnAccent)
            ) {
                Icon(Icons.Default.PlayArrow, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(modifier = Modifier.width(WbSpace.xs))
                Text("Start release", fontSize = WbType.Body)
            }
            OutlinedButton(onClick = onOpenCleanup) {
                Text("Cleanup", color = Amber400, fontSize = WbType.Body)
            }
            Spacer(modifier = Modifier.weight(1f))
            IconButton(onClick = onRefresh) {
                Icon(Icons.Default.Refresh, contentDescription = "Refresh project summary", tint = Zinc400, modifier = Modifier.size(18.dp))
            }
        }
    }

    // 1. Open Epics
    item {
        val totalChildren = epics.sumOf { it.totalChildren }
        val doneChildren = epics.sumOf { it.completedChildren }
        val openChildren = epics.sumOf { it.openChildren }
        WbCard {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("Open epics (${epics.size})", color = Zinc100, fontSize = WbType.Body, fontWeight = WbType.Strong, modifier = Modifier.semantics { heading() })
                if (totalChildren > 0) {
                    Text("$doneChildren done · $openChildren open", color = Zinc400, fontSize = WbType.Caption)
                }
            }
            Spacer(modifier = Modifier.height(WbSpace.sm))
            when {
                epicsLoading -> LoadingBox("Loading epics…")
                epicsError != null -> ErrorBanner(epicsError, onRetry = onRefresh)
                epics.isEmpty() -> Text("No open epics found.", color = Zinc500, fontSize = WbType.Caption)
                else -> {
                    Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                        epics.forEach { epic ->
                            val progress = if (epic.totalChildren > 0) {
                                epic.completedChildren.toFloat() / epic.totalChildren.toFloat()
                            } else 0f
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(WbRadius.Small)
                                    .background(Zinc950)
                                    .clickable(role = Role.Button) { onSelectEpic(epic) }
                                    .padding(WbSpace.md)
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Text(
                                        text = "#${epic.number} · ${epic.title}",
                                        color = Zinc100,
                                        fontSize = WbType.Caption,
                                        fontWeight = WbType.Strong,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f)
                                    )
                                    IconButton(
                                        onClick = { onOpenEpicDetail(epic) },
                                        modifier = Modifier.size(48.dp)
                                    ) {
                                        Icon(
                                            Icons.AutoMirrored.Filled.OpenInNew,
                                            contentDescription = "Open epic #${epic.number} details",
                                            tint = Zinc400,
                                            modifier = Modifier.size(14.dp)
                                        )
                                    }
                                }
                                Spacer(modifier = Modifier.height(WbSpace.sm))
                                LinearProgressIndicator(
                                    progress = { progress },
                                    modifier = Modifier.fillMaxWidth().height(5.dp).clip(RoundedCornerShape(3.dp)),
                                    color = Emerald400,
                                    trackColor = Zinc800
                                )
                                Spacer(modifier = Modifier.height(WbSpace.xs))
                                Text(
                                    text = if (epic.totalChildren > 0) {
                                        "${epic.completedChildren}/${epic.totalChildren} done · ${epic.openChildren} left"
                                    } else {
                                        "No linked children"
                                    },
                                    color = Zinc400,
                                    fontSize = WbType.Caption
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    // 2. Open PRs Snapshot
    item {
        val readyCount = openPrs.count { !it.isDraft && it.reviewDecision == "APPROVED" && it.mergeable != "CONFLICTING" }
        val reviewCount = openPrs.count { !it.isDraft && it.reviewDecision != "APPROVED" }
        WbCard(onClick = onOpenPrReview) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("Open PRs", color = Zinc100, fontSize = WbType.Body, fontWeight = WbType.Strong, modifier = Modifier.semantics { heading() })
                Text("View PRs →", color = Indigo400, fontSize = WbType.Caption)
            }
            Spacer(modifier = Modifier.height(WbSpace.sm))
            if (prsLoading) {
                Text("Loading PRs…", color = Zinc500, fontSize = WbType.Caption)
            } else {
                Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                    StatusPill("${openPrs.size} open", Zinc200)
                    if (readyCount > 0) StatusPill("$readyCount ready", Emerald400)
                    if (reviewCount > 0) StatusPill("$reviewCount review", Amber400)
                }
            }
        }
    }

    // 3. Running Coordinator
    item {
        val coordinators = summary?.coordinators.orEmpty()
        val liveCoords = coordinators.filter { it.isLive }
        val lastDrained = coordinators.firstOrNull { !it.isLive }
        WbCard {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("Coordinator", color = Zinc100, fontSize = WbType.Body, fontWeight = WbType.Strong, modifier = Modifier.semantics { heading() })
                TextButton(onClick = onOpenCoordinator) {
                    Text(if (liveCoords.isEmpty()) "Start / open →" else "Open →", color = Indigo400, fontSize = WbType.Body)
                }
            }
            if (summaryLoading && summary == null) {
                Text("Loading…", color = Zinc500, fontSize = WbType.Caption)
            } else if (liveCoords.isEmpty()) {
                Text("No active coordinator for this project.", color = Zinc500, fontSize = WbType.Caption)
                if (lastDrained != null) {
                    Spacer(modifier = Modifier.height(WbSpace.xs))
                    Text(
                        "Last run: ${lastDrained.id} · ${lastDrained.loopState}",
                        color = Zinc400,
                        fontSize = WbType.Caption,
                        fontFamily = WbMono
                    )
                }
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                    liveCoords.forEach { c ->
                        val active = c.issues.count { it.holdsSlot }
                        val done = c.issues.count { it.section == "done" }
                        val needsYou = c.issues.filter { it.needsYou }
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(WbRadius.Small)
                                .background(Zinc950)
                                .padding(WbSpace.md)
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(c.repo ?: c.repoDir, color = Zinc100, fontSize = WbType.Caption, fontWeight = WbType.Strong)
                                    Text("$active active · ${c.queue.size} queued · $done done", color = Zinc400, fontSize = WbType.Caption)
                                }
                                StatusPill(
                                    c.loopState,
                                    if (c.loopState == "paused") Amber400 else Emerald400
                                )
                            }
                            if (needsYou.isNotEmpty()) {
                                Spacer(modifier = Modifier.height(WbSpace.sm))
                                Text(
                                    "Needs you: ${needsYou.joinToString(", ") { "#${it.number}" }}",
                                    color = Amber400,
                                    fontSize = WbType.Caption,
                                    fontWeight = WbType.Strong
                                )
                            }
                            Spacer(modifier = Modifier.height(WbSpace.sm))
                            Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                                if (c.loopState == "paused") {
                                    OutlinedButton(onClick = { onResumeCoordinator(c.repoDir, c.id) }) {
                                        Text("Resume", fontSize = WbType.Body, color = Emerald400)
                                    }
                                } else {
                                    OutlinedButton(onClick = { onPauseCoordinator(c.repoDir, c.id) }) {
                                        Text("Pause", fontSize = WbType.Body, color = Amber400)
                                    }
                                }
                                TextButton(onClick = onOpenCoordinator) {
                                    Text("Inspect", fontSize = WbType.Body, color = Indigo400)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // 4. Active Runs & Sessions
    item {
        val runs = summary?.activeRuns.orEmpty()
        val ptys = summary?.activePtySessions.orEmpty().filter { it.runId == null }
        if (runs.isNotEmpty() || ptys.isNotEmpty()) {
            WbCard {
                Text(
                    "Active runs & sessions (${runs.size + ptys.size})",
                    color = Zinc100,
                    fontSize = WbType.Body,
                    fontWeight = WbType.Strong,
                    modifier = Modifier.semantics { heading() }
                )
                Spacer(modifier = Modifier.height(WbSpace.sm))
                Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                    runs.forEach { r ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(WbRadius.Small)
                                .background(Zinc950)
                                .clickable(role = Role.Button) { onOpenRun(r.id) }
                                .padding(WbSpace.md),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(r.title, color = Zinc100, fontSize = WbType.Caption, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text("${r.engine} · ${r.activity ?: r.status}", color = Zinc400, fontSize = WbType.Caption)
                            }
                            Text("Open →", color = Indigo400, fontSize = WbType.Caption)
                        }
                    }
                    ptys.forEach { p ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(WbRadius.Small)
                                .background(Zinc950)
                                .clickable(role = Role.Button) { onOpenPty(p.id) }
                                .padding(WbSpace.md),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(p.name ?: p.command, color = Zinc100, fontSize = WbType.Caption, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(p.cwd, color = Zinc500, fontSize = WbType.Caption, fontFamily = WbMono, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                            Text("Terminal →", color = Indigo400, fontSize = WbType.Caption)
                        }
                    }
                }
            }
        }
    }

    // 5. Git Status & Release Readiness
    item {
        val repos = summary?.repos.orEmpty()
        WbCard {
            Text(
                "Git status & release readiness (${repos.size})",
                color = Zinc100,
                fontSize = WbType.Body,
                fontWeight = WbType.Strong,
                modifier = Modifier.semantics { heading() }
            )
            Spacer(modifier = Modifier.height(WbSpace.sm))
            if (summaryLoading && summary == null) {
                LoadingBox("Loading git status…")
            } else if (repos.isEmpty()) {
                Text("No local repositories found.", color = Zinc500, fontSize = WbType.Caption)
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                    repos.forEach { repo ->
                        val git = repo.git
                        val dirty = git?.dirtyCount ?: 0
                        val rr = repo.releaseReadiness
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(WbRadius.Small)
                                .background(Zinc950)
                                .padding(WbSpace.md)
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(repo.name, color = Zinc100, fontSize = WbType.Caption, fontWeight = WbType.Strong)
                                if (!repo.exists) {
                                    StatusPill("missing", Rose400)
                                } else {
                                    StatusPill(
                                        if (dirty == 0) "clean" else "$dirty dirty",
                                        if (dirty == 0) Emerald400 else Amber400
                                    )
                                }
                            }
                            if (repo.exists && git != null) {
                                Spacer(modifier = Modifier.height(WbSpace.xs))
                                Text(
                                    buildString {
                                        append(git.branch)
                                        if (git.worktrees.size > 1) append(" · ${git.worktrees.size} worktrees")
                                    },
                                    color = Zinc400,
                                    fontSize = WbType.Caption,
                                    fontFamily = WbMono
                                )
                            }
                            if (rr != null) {
                                Spacer(modifier = Modifier.height(WbSpace.sm))
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                                ) {
                                    StatusPill(
                                        "${rr.headBranch} → ${rr.baseBranch}: ${rr.ahead} ahead" +
                                            if (rr.behind > 0) " · ${rr.behind} behind" else "",
                                        if (rr.behind > 0) Amber400 else if (rr.ahead > 0) Indigo400 else Zinc400
                                    )
                                    if (rr.ahead > 0 && !repo.isDocsRepo) {
                                        Text(
                                            "Release →",
                                            color = Indigo400,
                                            fontSize = WbType.Caption,
                                            fontWeight = WbType.Strong,
                                            modifier = Modifier.wbTapTarget().clickable(role = Role.Button) { onStartRelease(repo.path) }
                                        )
                                    }
                                }
                            }
                            if (repo.exists) {
                                Spacer(modifier = Modifier.height(WbSpace.sm))
                                val busy = gitBusyKey != null
                                FlowRow(
                                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
                                    verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
                                ) {
                                    FilterChipPill("Fetch", false) { if (!busy) onGitAction(repo, "fetch", null) }
                                    FilterChipPill("Pull", false) { if (!busy) onGitAction(repo, "pull", null) }
                                    FilterChipPill(
                                        if (dirty > 0) "Branch (dirty)" else "Switch branch",
                                        false
                                    ) {
                                        if (!busy && dirty == 0) onOpenBranchPicker(repo)
                                    }
                                    FilterChipPill("Prune worktrees", false) {
                                        if (!busy) onGitAction(repo, "prune_worktrees", null)
                                    }
                                    FilterChipPill("Terminal", false) {
                                        if (!busy) onOpenRepoTerminal(repo)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun BranchPickerDialog(
    repo: RepoSummaryInfo,
    onDismiss: () -> Unit,
    onSelectBranch: (String) -> Unit
) {
    var filter by remember { mutableStateOf("") }
    val filtered = remember(repo.branches, filter) {
        val q = filter.trim().lowercase()
        if (q.isEmpty()) repo.branches else repo.branches.filter { it.lowercase().contains(q) }
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Zinc900,
        title = { Text("Switch branch (${repo.name})", color = Zinc100, fontSize = WbType.Heading, fontWeight = WbType.Strong, modifier = Modifier.semantics { heading() }) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                OutlinedTextField(
                    value = filter,
                    onValueChange = { filter = it },
                    placeholder = { Text("Filter branches…", fontSize = WbType.Caption) },
                    singleLine = true,
                    colors = wbTextFieldColors(),
                    modifier = Modifier.fillMaxWidth()
                )
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 260.dp)
                        .verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(WbSpace.xs)
                ) {
                    filtered.forEach { b ->
                        val active = b == repo.git?.branch
                        Text(
                            text = if (active) "• $b (current)" else b,
                            color = if (active) Emerald400 else Zinc200,
                            fontFamily = WbMono,
                            fontSize = WbType.Caption,
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(WbRadius.Small)
                                .minimumInteractiveComponentSize()
                                .clickable(enabled = !active, role = Role.Button) { onSelectBranch(b) }
                                .padding(horizontal = WbSpace.sm, vertical = WbSpace.sm)
                        )
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) { Text("Close", color = Zinc400) }
        }
    )
}

@Composable
internal fun StartReleaseDialog(
    api: WorkbenchApi,
    project: ProjectRecord,
    repos: List<RepoSummaryInfo>,
    initialRepoPath: String?,
    onDismiss: () -> Unit,
    onLaunched: (String) -> Unit,
    onToast: (String) -> Unit
) {
    val scope = rememberCoroutineScope()
    var repoPath by remember { mutableStateOf(initialRepoPath ?: repos.firstOrNull()?.path ?: project.path) }
    val selectedRepo = repos.firstOrNull { it.path == repoPath } ?: repos.firstOrNull()
    var headBranch by remember { mutableStateOf(selectedRepo?.releaseReadiness?.headBranch ?: "staging") }
    var baseBranch by remember { mutableStateOf(selectedRepo?.releaseReadiness?.baseBranch ?: "master") }
    var dryRun by remember { mutableStateOf(false) }
    var notes by remember { mutableStateOf("") }
    var engine by remember { mutableStateOf("claude") }
    var busy by remember { mutableStateOf(false) }

    LaunchedEffect(repoPath) {
        val r = repos.firstOrNull { it.path == repoPath }
        r?.releaseReadiness?.let {
            headBranch = it.headBranch
            baseBranch = it.baseBranch
        }
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Zinc900,
        title = { Text("Start release (/release-pr)", color = Zinc100, fontSize = WbType.Heading, fontWeight = WbType.Strong, modifier = Modifier.semantics { heading() }) },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
            ) {
                if (repos.size > 1) {
                    Text("Repository", color = Zinc400, fontSize = WbType.Caption)
                    Row(
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                    ) {
                        repos.forEach { r ->
                            FilterChipPill(r.name, r.path == repoPath) { repoPath = r.path }
                        }
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                    OutlinedTextField(
                        value = headBranch,
                        onValueChange = { headBranch = it },
                        label = { Text("Head", fontSize = WbType.Caption) },
                        singleLine = true,
                        colors = wbTextFieldColors(),
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedTextField(
                        value = baseBranch,
                        onValueChange = { baseBranch = it },
                        label = { Text("Base", fontSize = WbType.Caption) },
                        singleLine = true,
                        colors = wbTextFieldColors(),
                        modifier = Modifier.weight(1f)
                    )
                }
                VoiceOutlinedTextField(
                    value = notes,
                    onValueChange = { notes = it },
                    label = { Text("Partial release / notes (optional)", fontSize = WbType.Caption) },
                    placeholder = { Text("e.g. skip billing", fontSize = WbType.Caption) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("Dry run (--dry-run)", color = Zinc200, fontSize = WbType.Caption)
                    Switch(checked = dryRun, onCheckedChange = { dryRun = it })
                }
                Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                    FilterChipPill("Claude", engine == "claude") { engine = "claude" }
                    FilterChipPill("Agy", engine == "agy") { engine = "agy" }
                    FilterChipPill("Qwen", engine == "qwen") { engine = "qwen" }
                }
            }
        },
        confirmButton = {
            Button(
                enabled = !busy,
                colors = ButtonDefaults.buttonColors(containerColor = Indigo500, contentColor = OnAccent),
                onClick = {
                    busy = true
                    scope.launch {
                        val parts = buildList {
                            if (dryRun) add("--dry-run")
                            if (headBranch.isNotBlank() && headBranch.trim() != "staging") add("head=${headBranch.trim()}")
                            if (baseBranch.isNotBlank() && baseBranch.trim() != "master") add("base=${baseBranch.trim()}")
                            if (notes.isNotBlank()) add(notes.trim())
                        }
                        runCatching {
                            api.createRun(
                                prompt = parts.joinToString(" "),
                                projectId = project.id,
                                repoPath = repoPath,
                                skillId = "release-pr",
                                title = "Release ${selectedRepo?.name ?: project.name}" + if (dryRun) " (dry-run)" else "",
                                engine = engine
                            )
                        }.onSuccess { run ->
                            onLaunched(run.id)
                        }.onFailure {
                            onToast("Release failed: ${it.message}")
                            busy = false
                        }
                    }
                }
            ) {
                Text(if (busy) "Launching…" else "Launch")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Cancel", color = Zinc400) }
        }
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ProjectCleanupDialog(
    api: WorkbenchApi,
    project: ProjectRecord,
    onDismiss: () -> Unit,
    onCleaned: () -> Unit,
    onToast: (String) -> Unit
) {
    val scope = rememberCoroutineScope()
    var preview by remember { mutableStateOf<CleanupPreviewResponse?>(null) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var running by remember { mutableStateOf(false) }
    var result by remember { mutableStateOf<CleanupRunResult?>(null) }

    var selectedWorktrees by remember { mutableStateOf<Map<String, Boolean>>(emptyMap()) }
    var selectedIssues by remember { mutableStateOf<Map<String, Boolean>>(emptyMap()) }
    var selectedCaches by remember { mutableStateOf<Map<String, Boolean>>(emptyMap()) }

    LaunchedEffect(project.id) {
        loading = true
        error = null
        runCatching { api.projectCleanupPreview(project.id) }
            .onSuccess { data ->
                preview = data
                selectedWorktrees = data.worktrees.associate { it.worktreePath to it.safeToRemove }
                selectedIssues = data.issues.associate { "${it.githubRepo}#${it.issueNumber}" to true }
                selectedCaches = data.caches.associate { it.id to it.allowedByConfig }
            }
            .onFailure { error = it.message }
        loading = false
    }

    fun saveConfig(next: ProjectCleanupConfig) {
        scope.launch {
            runCatching { api.updateProjectCleanupConfig(project.id, next) }
                .onSuccess { saved ->
                    preview = preview?.let { prev ->
                        val updatedCaches = prev.caches.map { c ->
                            val allowed = saved.allowLibraryCleanup && when (c.ecosystem) {
                                "node" -> saved.cleanNode
                                "flutter" -> saved.cleanFlutter
                                "rust" -> saved.cleanRust
                                "gradle" -> saved.cleanGradle
                                "php" -> saved.cleanPhp
                                "python" -> saved.cleanPython
                                else -> false
                            }
                            c.copy(allowedByConfig = allowed)
                        }
                        selectedCaches = updatedCaches.associate { it.id to it.allowedByConfig }
                        prev.copy(config = saved, caches = updatedCaches)
                    }
                }
                .onFailure { onToast("Failed to save cleanup config: ${it.message}") }
        }
    }

    val p = preview
    val selectedBytes = remember(p, selectedWorktrees, selectedCaches) {
        if (p == null) 0L else {
            val wt = p.worktrees.filter { selectedWorktrees[it.worktreePath] == true }.sumOf { it.sizeBytes }
            val c = p.caches.filter { it.allowedByConfig && selectedCaches[it.id] == true }.sumOf { it.sizeBytes }
            wt + c
        }
    }
    val selectedCount = remember(p, selectedWorktrees, selectedIssues, selectedCaches) {
        if (p == null) 0 else {
            p.worktrees.count { selectedWorktrees[it.worktreePath] == true } +
                p.issues.count { selectedIssues["${it.githubRepo}#${it.issueNumber}"] == true } +
                p.caches.count { it.allowedByConfig && selectedCaches[it.id] == true }
        }
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Zinc900,
        title = { Text("Project cleanup", color = Zinc100, fontSize = WbType.Heading, fontWeight = WbType.Strong, modifier = Modifier.semantics { heading() }) },
        text = {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 420.dp)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
            ) {
                when {
                    loading -> LoadingBox("Scanning worktrees, issues & caches…")
                    error != null -> ErrorBanner(error!!)
                    result != null -> {
                        val r = result!!
                        Text(
                            "Reclaimed ${formatDiskBytes(r.reclaimedBytes)}",
                            color = Emerald400,
                            fontWeight = WbType.Strong,
                            fontSize = WbType.Body
                        )
                        Text("Worktrees removed: ${r.removedWorktrees.size}", color = Zinc200, fontSize = WbType.Caption)
                        Text("Issues closed: ${r.closedIssues.size}", color = Zinc200, fontSize = WbType.Caption)
                        Text("Caches cleaned: ${r.cleanedCaches.size}", color = Zinc200, fontSize = WbType.Caption)
                        if (r.errors.isNotEmpty()) {
                            Spacer(modifier = Modifier.height(WbSpace.sm))
                            r.errors.forEach { Text(it, color = Amber400, fontSize = WbType.Caption) }
                        }
                    }
                    p != null -> {
                        SectionLabel("Merged worktrees (${p.worktrees.size})")
                        if (p.worktrees.isEmpty()) {
                            Text("None found.", color = Zinc500, fontSize = WbType.Caption)
                        } else {
                            p.worktrees.forEach { w ->
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Checkbox(
                                        checked = selectedWorktrees[w.worktreePath] == true,
                                        onCheckedChange = {
                                            selectedWorktrees = selectedWorktrees + (w.worktreePath to it)
                                        }
                                    )
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(w.branch ?: "(detached)", color = Zinc100, fontSize = WbType.Caption, fontFamily = WbMono)
                                        Text(
                                            buildString {
                                                append(formatDiskBytes(w.sizeBytes))
                                                if (w.dirtyCount > 0) append(" · ${w.dirtyCount} dirty")
                                                if (w.coordinatorActive) append(" · coordinator active")
                                            },
                                            color = if (!w.safeToRemove) Rose400 else Zinc400,
                                            fontSize = WbType.Caption
                                        )
                                    }
                                }
                            }
                        }

                        HorizontalDivider(color = Zinc800)
                        SectionLabel("Open issues with merged PRs (${p.issues.size})")
                        if (p.issues.isEmpty()) {
                            Text("None found.", color = Zinc500, fontSize = WbType.Caption)
                        } else {
                            p.issues.forEach { i ->
                                val key = "${i.githubRepo}#${i.issueNumber}"
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Checkbox(
                                        checked = selectedIssues[key] == true,
                                        onCheckedChange = { selectedIssues = selectedIssues + (key to it) }
                                    )
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text("#${i.issueNumber} ${i.issueTitle}", color = Zinc100, fontSize = WbType.Caption, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        Text("PR #${i.prNumber} → ${i.prBaseBranch}", color = Emerald400, fontSize = WbType.Caption)
                                    }
                                }
                            }
                        }

                        HorizontalDivider(color = Zinc800)
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text("Allow library/cache cleanup", color = Zinc200, fontSize = WbType.Caption, fontWeight = WbType.Strong)
                            Switch(
                                checked = p.config.allowLibraryCleanup,
                                onCheckedChange = { saveConfig(p.config.copy(allowLibraryCleanup = it)) }
                            )
                        }
                        if (p.config.allowLibraryCleanup) {
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm), verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                                FilterChipPill("Node", p.config.cleanNode) { saveConfig(p.config.copy(cleanNode = !p.config.cleanNode)) }
                                FilterChipPill("Flutter", p.config.cleanFlutter) { saveConfig(p.config.copy(cleanFlutter = !p.config.cleanFlutter)) }
                                FilterChipPill("Rust", p.config.cleanRust) { saveConfig(p.config.copy(cleanRust = !p.config.cleanRust)) }
                                FilterChipPill("Gradle", p.config.cleanGradle) { saveConfig(p.config.copy(cleanGradle = !p.config.cleanGradle)) }
                                FilterChipPill("PHP", p.config.cleanPhp) { saveConfig(p.config.copy(cleanPhp = !p.config.cleanPhp)) }
                                FilterChipPill("Python", p.config.cleanPython) { saveConfig(p.config.copy(cleanPython = !p.config.cleanPython)) }
                            }
                        }
                        if (p.caches.isEmpty()) {
                            Text("No project-local caches detected.", color = Zinc500, fontSize = WbType.Caption)
                        } else {
                            p.caches.forEach { c ->
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Checkbox(
                                        enabled = c.allowedByConfig,
                                        checked = c.allowedByConfig && selectedCaches[c.id] == true,
                                        onCheckedChange = { selectedCaches = selectedCaches + (c.id to it) }
                                    )
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            c.label,
                                            color = if (c.allowedByConfig) Zinc100 else Zinc500,
                                            fontSize = WbType.Caption,
                                            fontFamily = WbMono
                                        )
                                        Text("${c.repoName} · ${formatDiskBytes(c.sizeBytes)}", color = Zinc400, fontSize = WbType.Caption)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            if (result == null) {
                Button(
                    enabled = !loading && !running && selectedCount > 0 && p != null,
                    colors = ButtonDefaults.buttonColors(containerColor = Amber400, contentColor = Zinc950),
                    onClick = {
                        val cur = p ?: return@Button
                        running = true
                        scope.launch {
                            val req = CleanupRunReq(
                                worktrees = cur.worktrees
                                    .filter { selectedWorktrees[it.worktreePath] == true }
                                    .map {
                                        CleanupWorktreeTarget(
                                            repoPath = it.repoPath,
                                            worktreePath = it.worktreePath,
                                            branch = it.branch,
                                            force = !it.safeToRemove
                                        )
                                    },
                                issues = cur.issues
                                    .filter { selectedIssues["${it.githubRepo}#${it.issueNumber}"] == true }
                                    .map {
                                        CleanupIssueTarget(
                                            githubRepo = it.githubRepo,
                                            issueNumber = it.issueNumber,
                                            prNumber = it.prNumber
                                        )
                                    },
                                cacheIds = cur.caches
                                    .filter { it.allowedByConfig && selectedCaches[it.id] == true }
                                    .map { it.id }
                            )
                            runCatching { api.projectCleanupRun(project.id, req) }
                                .onSuccess { res ->
                                    result = res
                                    onCleaned()
                                }
                                .onFailure { error = it.message }
                            running = false
                        }
                    }
                ) {
                    Text(if (running) "Cleaning…" else "Clean (~${formatDiskBytes(selectedBytes)})")
                }
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(if (result != null) "Done" else "Cancel", color = Zinc400)
            }
        }
    )
}
