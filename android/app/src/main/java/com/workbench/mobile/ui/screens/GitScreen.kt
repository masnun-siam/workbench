package com.workbench.mobile.ui.screens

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
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Remove
import androidx.compose.material.icons.filled.Undo
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.workbench.mobile.GitUsageLogic
import com.workbench.mobile.api.GitBranchInfo
import com.workbench.mobile.api.GitCommitInfo
import com.workbench.mobile.api.GitFileChange
import com.workbench.mobile.api.GitOpRequest
import com.workbench.mobile.api.GitOverview
import com.workbench.mobile.api.GitStashEntry
import com.workbench.mobile.api.ProjectRecord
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
import com.workbench.mobile.ui.MonoBlock
import com.workbench.mobile.ui.Rose400
import com.workbench.mobile.ui.SectionLabel
import com.workbench.mobile.ui.Sky400
import com.workbench.mobile.ui.StatusPill
import com.workbench.mobile.ui.WbCard
import com.workbench.mobile.ui.WbSpace
import com.workbench.mobile.ui.WbType
import com.workbench.mobile.ui.Zinc100
import com.workbench.mobile.ui.Zinc200
import com.workbench.mobile.ui.Zinc400
import com.workbench.mobile.ui.Zinc500
import com.workbench.mobile.ui.Zinc800
import com.workbench.mobile.ui.Zinc900
import com.workbench.mobile.ui.Zinc950
import com.workbench.mobile.ui.wbTextFieldColors
import kotlinx.coroutines.launch

private enum class GitSection(val label: String) { CHANGES("Changes"), BRANCHES("Branches"), COMMITS("Commits"), STASHES("Stashes") }

/** A pending action that needs a yes first (push, discard, delete, merge…). */
private data class GitConfirm(
    val title: String,
    val body: String,
    val confirmLabel: String,
    val danger: Boolean,
    val req: GitOpRequest
)

private data class DiffTarget(val title: String, val path: String? = null, val staged: Boolean = false, val commit: String? = null)

/** The web Git panel on the phone: status, stage/commit, branches, commits, stashes, fetch/pull/push. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun GitScreen(
    api: WorkbenchApi,
    selectedProjectId: String?,
    onSelectProject: (String?) -> Unit,
    onToast: (String) -> Unit
) {
    val scope = rememberCoroutineScope()
    var projects by remember { mutableStateOf<List<ProjectRecord>>(emptyList()) }
    var repos by remember { mutableStateOf<List<RepoSummaryInfo>>(emptyList()) }
    var repoPath by remember(selectedProjectId) { mutableStateOf<String?>(null) }
    var ov by remember { mutableStateOf<GitOverview?>(null) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var busyOp by remember { mutableStateOf<String?>(null) }
    var lastOutput by remember { mutableStateOf<Pair<Boolean, String>?>(null) }
    var section by remember { mutableStateOf(GitSection.CHANGES) }
    var refreshTick by remember { mutableStateOf(0) }
    var confirm by remember { mutableStateOf<GitConfirm?>(null) }
    var diff by remember { mutableStateOf<DiffTarget?>(null) }
    var branchMenu by remember { mutableStateOf<GitBranchInfo?>(null) }
    var showNewBranch by remember { mutableStateOf(false) }
    var newBranchFrom by remember { mutableStateOf<String?>(null) }
    var showStash by remember { mutableStateOf(false) }
    var commitMsg by remember(selectedProjectId, repoPath) { mutableStateOf("") }
    var amend by remember(selectedProjectId, repoPath) { mutableStateOf(false) }

    LaunchedEffect(api.baseUrl) {
        runCatching { api.listProjects() }
            .onSuccess { list ->
                projects = list
                if (selectedProjectId == null && list.isNotEmpty()) onSelectProject(list.first().id)
                else if (list.isEmpty()) loading = false
            }
            .onFailure { error = it.message; loading = false }
    }

    LaunchedEffect(api.baseUrl, selectedProjectId) {
        val pid = selectedProjectId ?: return@LaunchedEffect
        repos = runCatching { api.projectSummary(pid).repos.filter { it.exists } }.getOrDefault(emptyList())
    }

    LaunchedEffect(api.baseUrl, selectedProjectId, repoPath, refreshTick) {
        val pid = selectedProjectId ?: run { loading = false; return@LaunchedEffect }
        loading = ov == null || ov?.repoPath != repoPath && repoPath != null
        runCatching { api.gitOverview(pid, repoPath) }
            .onSuccess { ov = it; error = null }
            .onFailure { error = it.message }
        loading = false
    }

    fun run(req: GitOpRequest, success: String? = null, after: () -> Unit = {}) {
        val pid = selectedProjectId ?: return
        if (busyOp != null) return
        busyOp = req.op
        scope.launch {
            runCatching { api.gitOp(pid, req.copy(repoPath = ov?.repoPath ?: repoPath)) }
                .onSuccess { res ->
                    res.overview?.let { ov = it }
                    if (res.ok) {
                        onToast(success ?: res.output.lineSequence().firstOrNull()?.take(80) ?: "${res.op}: done")
                        // Network ops and failures are worth reading in full; quiet local ones just toast.
                        lastOutput = if (req.op in setOf("fetch", "pull", "push", "merge", "rebase")) true to res.output else null
                        after()
                    } else {
                        lastOutput = false to res.output
                        onToast("${res.op} failed")
                    }
                }
                .onFailure { lastOutput = false to (it.message ?: "Failed"); onToast(it.message ?: "Failed") }
            busyOp = null
        }
    }

    val o = ov
    val target = buildString {
        append(repos.firstOrNull { it.path == o?.repoPath }?.name ?: o?.repoPath?.substringAfterLast('/') ?: "repo")
        o?.branch?.let { append(" · $it") }
    }
    fun ask(title: String, body: String, label: String, req: GitOpRequest, danger: Boolean = false) {
        confirm = GitConfirm(title, "$body\n\n$target", label, danger, req)
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize().padding(horizontal = WbSpace.lg),
        verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
    ) {
        item {
            Spacer(Modifier.height(WbSpace.xs))
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Row(
                    modifier = Modifier.weight(1f).horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                ) {
                    projects.forEach { p -> FilterChipPill(p.name, p.id == selectedProjectId) { onSelectProject(p.id) } }
                }
                IconButton(onClick = { refreshTick++ }, enabled = busyOp == null) {
                    Icon(Icons.Default.Refresh, contentDescription = "Refresh", tint = Zinc400, modifier = Modifier.size(18.dp))
                }
            }
            if (repos.size > 1) {
                Row(
                    modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                ) {
                    repos.forEach { r ->
                        val selected = (o?.repoPath ?: repoPath) == r.path
                        FilterChipPill(r.name.ifBlank { r.path.substringAfterLast('/') }, selected) { repoPath = r.path }
                    }
                }
            }
        }

        error?.let { e -> item { ErrorBanner(e, onRetry = { refreshTick++ }) } }

        if (loading && o == null) {
            item { LoadingBox("Reading repository…") }
        } else if (selectedProjectId == null) {
            item { EmptyBox("No project selected", "Add a project on the desktop to manage its git repository here.", icon = Icons.Default.Folder) }
        } else if (o != null) {
            item {
                GitHeaderCard(
                    o = o,
                    busyOp = busyOp,
                    onFetch = { run(GitOpRequest(op = "fetch"), "Fetched") },
                    onPull = {
                        ask("Pull ${o.upstream ?: "upstream"}?", "Fast-forward only. Fails rather than creating a merge commit.", "Pull", GitOpRequest(op = "pull", mode = "ff-only"))
                    },
                    onPush = {
                        val dest = o.upstream ?: "origin/${o.branch ?: ""} (sets upstream)"
                        ask("Push to $dest?", "Push ${o.ahead} commit${if (o.ahead == 1) "" else "s"}.", "Push", GitOpRequest(op = "push"))
                    },
                    onForcePush = {
                        ask("Force push?", "Overwrites ${o.upstream ?: "the remote branch"} with --force-with-lease.", "Force push", GitOpRequest(op = "push", force = true), danger = true)
                    },
                    onAbort = { ask("Abort ${o.operation}?", "Throws away the in-progress ${o.operation} and restores the branch.", "Abort", GitOpRequest(op = "abort"), danger = true) },
                    onContinue = { run(GitOpRequest(op = "continue")) }
                )
            }
            lastOutput?.let { (ok, text) ->
                item {
                    WbCard(borderColor = if (ok) Zinc800 else Rose400.copy(alpha = 0.5f)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(if (ok) "Output" else "Failed", color = if (ok) Zinc200 else Rose400, fontSize = WbType.Body, fontWeight = WbType.Strong, modifier = Modifier.weight(1f))
                            IconButton(onClick = { lastOutput = null }) {
                                Icon(Icons.Default.Close, contentDescription = "Dismiss output", tint = Zinc400, modifier = Modifier.size(16.dp))
                            }
                        }
                        MonoBlock(text.takeLast(4000))
                    }
                }
            }
            item {
                val groups = GitUsageLogic.groupFiles(o.files)
                Row(
                    modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                ) {
                    GitSection.entries.forEach { s ->
                        val count = when (s) {
                            GitSection.CHANGES -> o.files.size
                            GitSection.BRANCHES -> o.branches.count { !it.isRemote }
                            GitSection.COMMITS -> o.commits.size
                            GitSection.STASHES -> o.stashes.size
                        }
                        FilterChipPill(if (count > 0) "${s.label} $count" else s.label, section == s) { section = s }
                    }
                }
                if (groups.conflicts.isNotEmpty() && section != GitSection.CHANGES) {
                    Spacer(Modifier.height(WbSpace.xs))
                    Text("${groups.conflicts.size} conflicted file(s) — see Changes", color = Rose400, fontSize = WbType.Caption)
                }
            }

            when (section) {
                GitSection.CHANGES -> {
                    val g = GitUsageLogic.groupFiles(o.files)
                    if (o.files.isEmpty()) item { EmptyBox("Working tree clean", "Nothing to commit on ${o.branch ?: "this checkout"}.", icon = Icons.Default.Folder) }
                    if (g.conflicts.isNotEmpty()) {
                        item { SectionLabel("Conflicts (${g.conflicts.size})") }
                        items(g.conflicts, key = { "c-${it.path}" }) { f ->
                            FileRow(f, staged = false, busy = busyOp != null,
                                onOpen = { diff = DiffTarget(f.path, path = f.path) },
                                onToggle = { run(GitOpRequest(op = "stage", paths = listOf(f.path)), "Marked resolved") },
                                toggleLabel = "Mark resolved (stage)",
                                onDiscard = null)
                        }
                    }
                    if (g.staged.isNotEmpty()) {
                        item {
                            SectionLabel("Staged (${g.staged.size})") {
                                TextButton(onClick = { run(GitOpRequest(op = "unstage_all"), "Unstaged all") }, enabled = busyOp == null) {
                                    Text("Unstage all", color = Indigo400, fontSize = WbType.Caption)
                                }
                            }
                        }
                        items(g.staged, key = { "s-${it.path}" }) { f ->
                            FileRow(f, staged = true, busy = busyOp != null,
                                onOpen = { diff = DiffTarget(f.path, path = f.path, staged = true) },
                                onToggle = { run(GitOpRequest(op = "unstage", paths = listOf(f.path)), "Unstaged") },
                                toggleLabel = "Unstage",
                                onDiscard = null)
                        }
                    }
                    if (g.unstaged.isNotEmpty()) {
                        item {
                            SectionLabel("Changes (${g.unstaged.size})") {
                                Row {
                                    TextButton(onClick = {
                                        ask("Discard all changes?", "Reverts ${g.unstaged.size} file(s) and deletes untracked ones. This can't be undone.", "Discard all",
                                            GitOpRequest(op = "discard", paths = g.unstaged.map { it.path }), danger = true)
                                    }, enabled = busyOp == null) { Text("Discard all", color = Rose400, fontSize = WbType.Caption) }
                                    TextButton(onClick = { run(GitOpRequest(op = "stage_all"), "Staged all") }, enabled = busyOp == null) {
                                        Text("Stage all", color = Indigo400, fontSize = WbType.Caption)
                                    }
                                }
                            }
                        }
                        items(g.unstaged, key = { "u-${it.path}" }) { f ->
                            FileRow(f, staged = false, busy = busyOp != null,
                                onOpen = { diff = DiffTarget(f.path, path = f.path) },
                                onToggle = { run(GitOpRequest(op = "stage", paths = listOf(f.path)), "Staged") },
                                toggleLabel = "Stage",
                                onDiscard = {
                                    ask("Discard ${f.path.substringAfterLast('/')}?",
                                        if (f.untracked) "Deletes this untracked file." else "Reverts this file to HEAD. This can't be undone.",
                                        "Discard", GitOpRequest(op = "discard", paths = listOf(f.path)), danger = true)
                                })
                        }
                    }
                    item {
                        CommitCard(
                            message = commitMsg,
                            onMessage = { commitMsg = it },
                            amend = amend,
                            onAmend = { amend = it },
                            stagedCount = g.staged.size,
                            busy = busyOp != null,
                            onCommit = {
                                run(GitOpRequest(op = "commit", message = commitMsg.trim(), amend = amend), if (amend) "Amended" else "Committed") {
                                    commitMsg = ""
                                    amend = false
                                }
                            }
                        )
                    }
                }
                GitSection.BRANCHES -> {
                    val local = o.branches.filter { !it.isRemote }
                    val remote = o.branches.filter { it.isRemote }
                    item {
                        SectionLabel("Local (${local.size})") {
                            TextButton(onClick = { newBranchFrom = null; showNewBranch = true }, enabled = busyOp == null) {
                                Icon(Icons.Default.Add, contentDescription = null, tint = Indigo400, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(WbSpace.xs))
                                Text("New branch", color = Indigo400, fontSize = WbType.Caption)
                            }
                        }
                    }
                    items(local, key = { "lb-${it.name}" }) { b -> BranchRow(b, o.defaultBranch) { branchMenu = b } }
                    if (remote.isNotEmpty()) {
                        item { SectionLabel("Remote (${remote.size})") }
                        items(remote, key = { "rb-${it.name}" }) { b -> BranchRow(b, o.defaultBranch) { branchMenu = b } }
                    }
                }
                GitSection.COMMITS -> {
                    if (o.commits.isEmpty()) item { EmptyBox("No commits yet", "Commits on ${o.branch ?: "HEAD"} appear here.") }
                    items(o.commits, key = { "cm-${it.sha}" }) { c -> CommitRow(c) { diff = DiffTarget("${c.short} ${c.subject}", commit = c.sha) } }
                }
                GitSection.STASHES -> {
                    item {
                        SectionLabel("Stashes (${o.stashes.size})") {
                            TextButton(onClick = { showStash = true }, enabled = busyOp == null && o.files.isNotEmpty()) {
                                Text("Stash changes", color = Indigo400, fontSize = WbType.Caption)
                            }
                        }
                    }
                    if (o.stashes.isEmpty()) item { EmptyBox("No stashes", "Stash your changes to set them aside and get a clean tree.") }
                    items(o.stashes, key = { "st-${it.index}-${it.name}" }) { st ->
                        StashRow(
                            st,
                            busy = busyOp != null,
                            onApply = { run(GitOpRequest(op = "stash_apply", index = st.index), "Applied ${st.name}") },
                            onPop = { run(GitOpRequest(op = "stash_pop", index = st.index), "Popped ${st.name}") },
                            onDrop = { ask("Drop ${st.name}?", "Deletes \"${st.message}\". This can't be undone.", "Drop", GitOpRequest(op = "stash_drop", index = st.index), danger = true) }
                        )
                    }
                }
            }
        }
        item { Spacer(Modifier.height(WbSpace.lg)) }
    }

    confirm?.let { c ->
        AlertDialog(
            onDismissRequest = { confirm = null },
            containerColor = Zinc900,
            title = { Text(c.title, color = Zinc100, fontSize = WbType.Heading, fontWeight = WbType.Strong) },
            text = { Text(c.body, color = Zinc400, fontSize = WbType.Body) },
            confirmButton = {
                Button(
                    onClick = { val r = c.req; confirm = null; run(r) },
                    colors = ButtonDefaults.buttonColors(containerColor = if (c.danger) Rose400 else Indigo500)
                ) { Text(c.confirmLabel) }
            },
            dismissButton = { TextButton(onClick = { confirm = null }) { Text("Cancel", color = Zinc400) } }
        )
    }

    branchMenu?.let { b ->
        val current = o?.branch
        AlertDialog(
            onDismissRequest = { branchMenu = null },
            containerColor = Zinc900,
            title = { Text(b.name, color = Zinc100, fontSize = WbType.Heading, fontWeight = WbType.Strong, fontFamily = FontFamily.Monospace) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(WbSpace.xs)) {
                    Text("${b.sha.take(7)} · ${b.subject}", color = Zinc400, fontSize = WbType.Caption, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    b.worktreePath?.let { Text("Checked out in worktree $it", color = Amber400, fontSize = WbType.Caption) }
                    Spacer(Modifier.height(WbSpace.sm))
                    if (!b.isCurrent) {
                        MenuAction("Switch to ${b.name}") {
                            branchMenu = null
                            ask("Switch to ${b.name}?", if (o?.files.isNullOrEmpty()) "Checks out ${b.name}." else "You have uncommitted changes; git will refuse if they conflict.", "Switch", GitOpRequest(op = "checkout", branch = b.name))
                        }
                        if (current != null) {
                            MenuAction("Merge into $current") {
                                branchMenu = null
                                ask("Merge ${b.name} into $current?", "Fast-forwards when possible, otherwise creates a merge commit.", "Merge", GitOpRequest(op = "merge", branch = b.name))
                            }
                            MenuAction("Rebase $current onto ${b.name}") {
                                branchMenu = null
                                ask("Rebase $current onto ${b.name}?", "Rewrites $current's commits on top of ${b.name}.", "Rebase", GitOpRequest(op = "rebase", branch = b.name))
                            }
                        }
                    }
                    MenuAction("New branch from here") { newBranchFrom = b.name; branchMenu = null; showNewBranch = true }
                    if (!b.isCurrent && b.worktreePath == null) {
                        if (b.isRemote) {
                            MenuAction("Delete remote branch", danger = true) {
                                branchMenu = null
                                ask("Delete ${b.name} on the remote?", "Runs git push --delete. Others lose this branch too.", "Delete remote branch", GitOpRequest(op = "delete_remote_branch", branch = b.name), danger = true)
                            }
                        } else {
                            MenuAction(if (b.merged) "Delete branch" else "Force delete (unmerged)", danger = true) {
                                branchMenu = null
                                ask("Delete ${b.name}?", if (b.merged) "It is merged; nothing is lost." else "Not merged: its commits will only be reachable via reflog.", "Delete",
                                    GitOpRequest(op = "delete_branch", branch = b.name, force = !b.merged), danger = true)
                            }
                        }
                    }
                }
            },
            confirmButton = {},
            dismissButton = { TextButton(onClick = { branchMenu = null }) { Text("Close", color = Zinc400) } }
        )
    }

    if (showNewBranch) {
        NewBranchDialog(
            current = o?.branch,
            onDismiss = { showNewBranch = false },
            onCreate = { name, start, checkout ->
                showNewBranch = false
                run(GitOpRequest(op = "create_branch", branch = name, from = start, checkout = checkout), "Created $name")
            },
            initialFrom = newBranchFrom
        )
    }

    if (showStash) {
        StashDialog(
            onDismiss = { showStash = false },
            onStash = { msg, untracked ->
                showStash = false
                run(GitOpRequest(op = "stash", message = msg, includeUntracked = untracked), "Stashed")
            }
        )
    }

    diff?.let { d ->
        val pid = selectedProjectId
        if (pid != null) DiffDialog(api, pid, o?.repoPath ?: repoPath, d) { diff = null }
    }
}

@Composable
private fun GitHeaderCard(
    o: GitOverview,
    busyOp: String?,
    onFetch: () -> Unit,
    onPull: () -> Unit,
    onPush: () -> Unit,
    onForcePush: () -> Unit,
    onAbort: () -> Unit,
    onContinue: () -> Unit
) {
    WbCard {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
            Text(
                o.branch ?: "detached @ ${o.head.take(7)}",
                color = Zinc100,
                fontSize = WbType.Heading,
                fontWeight = WbType.Strong,
                fontFamily = FontFamily.Monospace,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false)
            )
            if (o.ahead > 0) StatusPill("↑${o.ahead}", Emerald400)
            if (o.behind > 0) StatusPill("↓${o.behind}", Amber400)
        }
        Text(
            o.upstream?.let { "tracks $it" } ?: if (o.branch != null) "no upstream" else "HEAD is detached",
            color = Zinc400,
            fontSize = WbType.Caption
        )
        if (o.busy) {
            Spacer(Modifier.height(WbSpace.sm))
            Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.xs)) {
                Icon(Icons.Default.Warning, contentDescription = null, tint = Amber400, modifier = Modifier.size(14.dp))
                Text("An agent run or terminal is working in this checkout. Switching, merging or discarding changes files under it.", color = Amber400, fontSize = WbType.Caption)
            }
        }
        o.operation?.let { op ->
            Spacer(Modifier.height(WbSpace.sm))
            Surface(color = Rose400.copy(alpha = 0.12f), shape = com.workbench.mobile.ui.WbRadius.Small) {
                Column(Modifier.fillMaxWidth().padding(WbSpace.md)) {
                    Text("A $op is in progress", color = Rose400, fontSize = WbType.Body, fontWeight = WbType.Strong)
                    Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                        TextButton(onClick = onAbort, enabled = busyOp == null) { Text("Abort", color = Rose400) }
                        TextButton(onClick = onContinue, enabled = busyOp == null && o.files.none { it.conflicted }) { Text("Continue", color = Indigo400) }
                    }
                }
            }
        }
        Spacer(Modifier.height(WbSpace.md))
        Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
            OutlinedButton(onClick = onFetch, enabled = busyOp == null, modifier = Modifier.weight(1f)) {
                Text(if (busyOp == "fetch") "Fetching…" else "Fetch", fontSize = WbType.Caption)
            }
            OutlinedButton(onClick = onPull, enabled = busyOp == null && o.upstream != null, modifier = Modifier.weight(1f)) {
                Text(if (busyOp == "pull") "Pulling…" else if (o.behind > 0) "Pull ${o.behind}" else "Pull", fontSize = WbType.Caption)
            }
            Button(
                onClick = onPush,
                enabled = busyOp == null && o.branch != null && (o.ahead > 0 || o.upstream == null),
                modifier = Modifier.weight(1f),
                colors = ButtonDefaults.buttonColors(containerColor = Indigo500)
            ) {
                Text(if (busyOp == "push") "Pushing…" else if (o.ahead > 0) "Push ${o.ahead}" else "Push", fontSize = WbType.Caption)
            }
        }
        if (o.ahead > 0 && o.behind > 0) {
            TextButton(onClick = onForcePush, enabled = busyOp == null) {
                Text("Diverged — force push (with lease)", color = Rose400, fontSize = WbType.Caption)
            }
        }
    }
}

private fun letterColor(letter: String): Color = when (letter) {
    "A", "?" -> Emerald400
    "D", "U" -> Rose400
    "R", "C" -> Sky400
    else -> Amber400
}

@Composable
private fun FileRow(
    f: GitFileChange,
    staged: Boolean,
    busy: Boolean,
    onOpen: () -> Unit,
    onToggle: () -> Unit,
    toggleLabel: String,
    onDiscard: (() -> Unit)?
) {
    val letter = GitUsageLogic.statusLetter(f, staged)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(Zinc900, com.workbench.mobile.ui.WbRadius.Small)
            .clickable(role = Role.Button, onClickLabel = "View diff", onClick = onOpen)
            .padding(start = WbSpace.md),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            letter,
            color = letterColor(letter),
            fontFamily = FontFamily.Monospace,
            fontSize = WbType.Body,
            fontWeight = WbType.Strong,
            modifier = Modifier.width(18.dp)
        )
        Column(Modifier.weight(1f).padding(vertical = WbSpace.sm)) {
            Text(f.path.substringAfterLast('/'), color = Zinc100, fontSize = WbType.Body, maxLines = 1, overflow = TextOverflow.Ellipsis)
            val dir = f.path.substringBeforeLast('/', "")
            val sub = listOfNotNull(
                GitUsageLogic.statusName(letter),
                dir.takeIf { it.isNotBlank() },
                f.origPath?.let { "from $it" }
            ).joinToString(" · ")
            Text(sub, color = Zinc500, fontSize = WbType.Caption, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (onDiscard != null) {
            IconButton(onClick = onDiscard, enabled = !busy) {
                Icon(Icons.Default.Undo, contentDescription = "Discard ${f.path}", tint = Rose400, modifier = Modifier.size(18.dp))
            }
        }
        IconButton(onClick = onToggle, enabled = !busy) {
            Icon(if (staged) Icons.Default.Remove else Icons.Default.Add, contentDescription = "$toggleLabel ${f.path}", tint = Indigo400, modifier = Modifier.size(18.dp))
        }
    }
}

@Composable
private fun CommitCard(
    message: String,
    onMessage: (String) -> Unit,
    amend: Boolean,
    onAmend: (Boolean) -> Unit,
    stagedCount: Int,
    busy: Boolean,
    onCommit: () -> Unit
) {
    WbCard {
        Text("Commit", color = Zinc200, fontSize = WbType.Body, fontWeight = WbType.Strong)
        Spacer(Modifier.height(WbSpace.sm))
        OutlinedTextField(
            value = message,
            onValueChange = onMessage,
            placeholder = { Text("Commit message", fontSize = WbType.Body) },
            modifier = Modifier.fillMaxWidth(),
            minLines = 2,
            maxLines = 6,
            colors = wbTextFieldColors()
        )
        Row(verticalAlignment = Alignment.CenterVertically) {
            Checkbox(
                checked = amend,
                onCheckedChange = onAmend,
                colors = CheckboxDefaults.colors(checkedColor = Indigo500, uncheckedColor = Zinc400)
            )
            Text("Amend last commit", color = Zinc400, fontSize = WbType.Caption, modifier = Modifier.weight(1f))
            Button(
                onClick = onCommit,
                enabled = !busy && message.isNotBlank() && (stagedCount > 0 || amend),
                colors = ButtonDefaults.buttonColors(containerColor = Indigo500)
            ) {
                Text(if (amend) "Amend" else if (stagedCount > 0) "Commit $stagedCount" else "Commit", fontSize = WbType.Caption)
            }
        }
        if (stagedCount == 0 && !amend) {
            Text("Stage files with + to commit them.", color = Zinc500, fontSize = WbType.Caption)
        }
    }
}

@Composable
private fun BranchRow(b: GitBranchInfo, defaultBranch: String?, onClick: () -> Unit) {
    WbCard(onClick = onClick, borderColor = if (b.isCurrent) Indigo500 else Zinc800) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
            Text(
                b.name,
                color = if (b.isCurrent) Indigo400 else Zinc100,
                fontSize = WbType.Body,
                fontWeight = WbType.Strong,
                fontFamily = FontFamily.Monospace,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false)
            )
            if (b.isCurrent) StatusPill("current", Indigo400)
            if (b.name == defaultBranch) StatusPill("default", Zinc400)
            if (b.ahead > 0) StatusPill("↑${b.ahead}", Emerald400)
            if (b.behind > 0) StatusPill("↓${b.behind}", Amber400)
            if (b.gone) StatusPill("gone", Rose400)
            if (b.merged && !b.isCurrent && !b.isRemote) StatusPill("merged", Emerald400)
        }
        Text(
            listOf(b.subject, b.author, b.date.take(10)).filter { it.isNotBlank() }.joinToString(" · "),
            color = Zinc400,
            fontSize = WbType.Caption,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
private fun CommitRow(c: GitCommitInfo, onClick: () -> Unit) {
    WbCard(onClick = onClick) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
            Text(c.short, color = Indigo400, fontFamily = FontFamily.Monospace, fontSize = WbType.Caption)
            Text(c.subject, color = Zinc100, fontSize = WbType.Body, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        }
        Text(
            listOf(c.author, c.date.take(16).replace('T', ' '), c.refs).filter { it.isNotBlank() }.joinToString(" · "),
            color = Zinc400,
            fontSize = WbType.Caption,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
private fun StashRow(st: GitStashEntry, busy: Boolean, onApply: () -> Unit, onPop: () -> Unit, onDrop: () -> Unit) {
    WbCard {
        Text(st.message.ifBlank { st.name }, color = Zinc100, fontSize = WbType.Body, maxLines = 2, overflow = TextOverflow.Ellipsis)
        Text("${st.name} · ${st.date.take(16).replace('T', ' ')}", color = Zinc400, fontSize = WbType.Caption, fontFamily = FontFamily.Monospace)
        Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.xs)) {
            TextButton(onClick = onPop, enabled = !busy) { Text("Pop", color = Indigo400, fontSize = WbType.Caption) }
            TextButton(onClick = onApply, enabled = !busy) { Text("Apply", color = Indigo400, fontSize = WbType.Caption) }
            TextButton(onClick = onDrop, enabled = !busy) { Text("Drop", color = Rose400, fontSize = WbType.Caption) }
        }
    }
}

@Composable
private fun MenuAction(label: String, danger: Boolean = false, onClick: () -> Unit) {
    Text(
        label,
        color = if (danger) Rose400 else Zinc100,
        fontSize = WbType.Body,
        modifier = Modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .padding(vertical = WbSpace.md)
    )
    HorizontalDivider(color = Zinc800)
}

@Composable
private fun NewBranchDialog(current: String?, initialFrom: String?, onDismiss: () -> Unit, onCreate: (String, String?, Boolean) -> Unit) {
    var name by remember { mutableStateOf("") }
    var from by remember { mutableStateOf(initialFrom ?: current ?: "") }
    var checkout by remember { mutableStateOf(true) }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Zinc900,
        title = { Text("New branch", color = Zinc100, fontSize = WbType.Heading, fontWeight = WbType.Strong) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                OutlinedTextField(value = name, onValueChange = { name = it.replace(' ', '-') }, label = { Text("Name") }, singleLine = true, colors = wbTextFieldColors(), modifier = Modifier.fillMaxWidth())
                OutlinedTextField(value = from, onValueChange = { from = it }, label = { Text("From (blank = HEAD)") }, singleLine = true, colors = wbTextFieldColors(), modifier = Modifier.fillMaxWidth())
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked = checkout, onCheckedChange = { checkout = it }, colors = CheckboxDefaults.colors(checkedColor = Indigo500, uncheckedColor = Zinc400))
                    Text("Switch to it", color = Zinc400, fontSize = WbType.Body)
                }
            }
        },
        confirmButton = {
            Button(onClick = { onCreate(name.trim(), from.trim().ifBlank { null }, checkout) }, enabled = name.isNotBlank(), colors = ButtonDefaults.buttonColors(containerColor = Indigo500)) { Text("Create") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel", color = Zinc400) } }
    )
}

@Composable
private fun StashDialog(onDismiss: () -> Unit, onStash: (String?, Boolean) -> Unit) {
    var msg by remember { mutableStateOf("") }
    var untracked by remember { mutableStateOf(true) }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Zinc900,
        title = { Text("Stash changes", color = Zinc100, fontSize = WbType.Heading, fontWeight = WbType.Strong) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                OutlinedTextField(value = msg, onValueChange = { msg = it }, label = { Text("Message (optional)") }, singleLine = true, colors = wbTextFieldColors(), modifier = Modifier.fillMaxWidth())
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked = untracked, onCheckedChange = { untracked = it }, colors = CheckboxDefaults.colors(checkedColor = Indigo500, uncheckedColor = Zinc400))
                    Text("Include untracked files", color = Zinc400, fontSize = WbType.Body)
                }
            }
        },
        confirmButton = {
            Button(onClick = { onStash(msg.trim().ifBlank { null }, untracked) }, colors = ButtonDefaults.buttonColors(containerColor = Indigo500)) { Text("Stash") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel", color = Zinc400) } }
    )
}

@Composable
private fun DiffDialog(api: WorkbenchApi, projectId: String, repoPath: String?, target: DiffTarget, onDismiss: () -> Unit) {
    var text by remember(target) { mutableStateOf<String?>(null) }
    var truncated by remember(target) { mutableStateOf(false) }
    var error by remember(target) { mutableStateOf<String?>(null) }
    LaunchedEffect(target) {
        runCatching { api.gitDiff(projectId, repoPath, target.path, target.staged, target.commit) }
            .onSuccess { text = it.diff; truncated = it.truncated }
            .onFailure { error = it.message ?: "Could not load diff" }
    }
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(color = Zinc950, modifier = Modifier.fillMaxSize()) {
            Column(Modifier.fillMaxSize()) {
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(end = WbSpace.lg)) {
                    IconButton(onClick = onDismiss) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Close diff", tint = Zinc200) }
                    Column(Modifier.weight(1f)) {
                        Text(target.title, color = Zinc100, fontSize = WbType.Body, fontWeight = WbType.Strong, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        if (target.path != null) Text(if (target.staged) "staged" else "working tree", color = Zinc400, fontSize = WbType.Caption)
                    }
                }
                HorizontalDivider(color = Zinc800)
                when {
                    error != null -> Box(Modifier.padding(WbSpace.lg)) { ErrorBanner(error!!) }
                    text == null -> LoadingBox("Loading diff…")
                    text!!.isBlank() -> Box(Modifier.padding(WbSpace.lg)) { EmptyBox("No diff", "Binary file or nothing changed.") }
                    else -> {
                        val lines = remember(text) { text!!.lines() }
                        Box(
                            Modifier
                                .fillMaxSize()
                                .verticalScroll(rememberScrollState())
                                .horizontalScroll(rememberScrollState())
                                .padding(WbSpace.md)
                        ) {
                            Column {
                                lines.forEach { l -> DiffLine(l) }
                                if (truncated) Text("… diff truncated", color = Amber400, fontSize = WbType.Caption)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun DiffLine(l: String) {
    val (fg, bg) = when {
        l.startsWith("+++") || l.startsWith("---") -> Zinc400 to Color.Transparent
        l.startsWith("@@") -> Sky400 to Sky400.copy(alpha = 0.08f)
        l.startsWith("+") -> Emerald400 to Emerald400.copy(alpha = 0.10f)
        l.startsWith("-") -> Rose400 to Rose400.copy(alpha = 0.10f)
        l.startsWith("diff ") || l.startsWith("commit ") -> Zinc100 to Color.Transparent
        else -> Zinc200 to Color.Transparent
    }
    Text(
        l.ifEmpty { " " },
        color = fg,
        fontFamily = FontFamily.Monospace,
        fontSize = WbType.Caption,
        lineHeight = WbType.CaptionLine,
        softWrap = false,
        modifier = Modifier.background(bg)
    )
}
