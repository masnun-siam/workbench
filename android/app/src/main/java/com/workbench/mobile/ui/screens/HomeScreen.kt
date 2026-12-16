package com.workbench.mobile.ui.screens

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.workbench.mobile.api.HealthResponse
import com.workbench.mobile.api.PinnedAction
import com.workbench.mobile.api.ProjectRecord
import com.workbench.mobile.api.RunRecord
import com.workbench.mobile.api.WorkbenchApi
import com.workbench.mobile.ui.Amber400
import com.workbench.mobile.ui.Emerald400
import com.workbench.mobile.ui.EmptyBox
import com.workbench.mobile.ui.ErrorBanner
import com.workbench.mobile.ui.FilterChipPill
import com.workbench.mobile.ui.Indigo400
import com.workbench.mobile.ui.Indigo500
import com.workbench.mobile.ui.OnAccent
import com.workbench.mobile.ui.WbMono
import com.workbench.mobile.ui.WbRadius
import com.workbench.mobile.ui.WbSpace
import com.workbench.mobile.ui.WbType
import com.workbench.mobile.ui.LoadingBox
import com.workbench.mobile.ui.Rose400
import com.workbench.mobile.ui.SectionLabel
import com.workbench.mobile.ui.StatusPill
import com.workbench.mobile.ui.WbCard
import com.workbench.mobile.ui.WbKpiTile
import com.workbench.mobile.ui.Zinc100
import com.workbench.mobile.ui.Zinc400
import com.workbench.mobile.ui.Zinc800
import com.workbench.mobile.ui.Zinc850
import com.workbench.mobile.ui.Zinc900
import com.workbench.mobile.ui.VoiceOutlinedTextField
import com.workbench.mobile.ui.wbTextFieldColors
import kotlinx.coroutines.async
import kotlinx.coroutines.launch

@Composable
fun HomeScreen(
    api: WorkbenchApi,
    selectedProjectId: String?,
    onSelectProject: (String?) -> Unit,
    onOpenRun: (String) -> Unit,
    onToast: (String) -> Unit
) {
    val scope = rememberCoroutineScope()
    var health by remember(api.baseUrl) { mutableStateOf(api.peekCache<HealthResponse>("/api/health")) }
    var projects by remember(api.baseUrl) { mutableStateOf(api.peekCache<List<ProjectRecord>>("/api/projects").orEmpty()) }
    var pinned by remember(api.baseUrl) { mutableStateOf(api.peekCache<List<PinnedAction>>("/api/pinned-actions").orEmpty()) }
    var runs by remember(api.baseUrl) { mutableStateOf(api.peekCache<List<RunRecord>>("/api/runs").orEmpty()) }
    var loading by remember(api.baseUrl) { mutableStateOf(health == null && projects.isEmpty() && runs.isEmpty()) }
    var error by remember { mutableStateOf<String?>(null) }

    var prompt by remember { mutableStateOf("") }
    var engine by remember { mutableStateOf("claude") }
    var launching by remember { mutableStateOf(false) }

    val widgetContext = androidx.compose.ui.platform.LocalContext.current.applicationContext
    fun refresh() {
        scope.launch {
            loading = true
            error = null
            runCatching {
                val h = async { api.health() }
                val p = async { api.listProjects() }
                val a = async { api.listPinnedActions() }
                val r = async { api.listRuns() }
                health = h.await()
                projects = p.await()
                pinned = a.await()
                runs = r.await()
                com.workbench.mobile.WorkbenchWidgetProvider.pushRuns(widgetContext, runs)
                if (selectedProjectId == null && projects.isNotEmpty()) {
                    onSelectProject(projects.first().id)
                }
            }.onFailure { error = it.message ?: "Failed to load" }
            loading = false
        }
    }

    LaunchedEffect(api.baseUrl) { refresh() }

    val waitingRuns = runs.filter { it.status == "waiting_for_input" }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = WbSpace.lg),
        verticalArrangement = Arrangement.spacedBy(WbSpace.md)
    ) {
        item { Spacer(modifier = Modifier.height(WbSpace.xs)) }

        if (error != null) {
            item {
                ErrorBanner(error!!, onRetry = { refresh() })
            }
        }

        if (loading && runs.isEmpty()) {
            item { LoadingBox("Loading command center…") }
            return@LazyColumn
        }

        // Key counts: values are the strongest element, labels secondary (Obsidian Precision KPI strip)
        item {
            val runningCount = runs.count { it.status == "running" }
            val failedCount = runs.count { it.status == "failed" }
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                WbKpiTile(
                    value = runningCount.toString(),
                    label = "Running",
                    valueColor = if (runningCount > 0) Indigo400 else Zinc400,
                    modifier = Modifier.weight(1f)
                )
                WbKpiTile(
                    value = waitingRuns.size.toString(),
                    label = "Needs input",
                    valueColor = if (waitingRuns.isNotEmpty()) Amber400 else Zinc400,
                    modifier = Modifier.weight(1f)
                )
                WbKpiTile(
                    value = if (failedCount > 0) failedCount.toString() else runs.size.toString(),
                    label = if (failedCount > 0) "Failed" else "Recent runs",
                    valueColor = if (failedCount > 0) Rose400 else Zinc100,
                    modifier = Modifier.weight(1f)
                )
            }
        }

        // Project Selector
        if (projects.isNotEmpty()) {
            item {
                SectionLabel(
                    title = "Active project",
                    trailing = {
                        IconButton(onClick = { refresh() }) {
                            Icon(Icons.Default.Refresh, contentDescription = "Refresh", tint = Zinc400, modifier = Modifier.size(20.dp))
                        }
                    }
                )
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                ) {
                    projects.forEach { proj ->
                        FilterChipPill(
                            label = proj.name,
                            selected = proj.id == selectedProjectId,
                            onClick = { onSelectProject(proj.id) }
                        )
                    }
                }
            }
        }

        // Waiting for input alert
        if (waitingRuns.isNotEmpty()) {
            item {
                SectionLabel("Needs your input (${waitingRuns.size})")
            }
            items(waitingRuns, key = { "wait-${it.id}" }) { run ->
                WbCard(
                    borderColor = Amber400.copy(alpha = 0.4f),
                    accentBarColor = Amber400,
                    onClick = { onOpenRun(run.id) }
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = run.title.ifBlank { run.prompt.take(50) },
                            color = Zinc100,
                            fontSize = WbType.Body,
                            fontWeight = WbType.Strong,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f)
                        )
                        Spacer(modifier = Modifier.width(WbSpace.sm))
                        StatusPill("waiting", Amber400)
                    }
                    Spacer(modifier = Modifier.height(WbSpace.xs))
                    Text("Tap to answer question", color = Amber400, fontSize = WbType.Caption)
                }
            }
        }

        // Quick Run Launcher
        item {
            SectionLabel("Quick launch")
            WbCard {
                VoiceOutlinedTextField(
                    value = prompt,
                    onValueChange = { prompt = it },
                    placeholder = { Text("Ask Claude or Agy to run a task…", fontSize = WbType.Body) },
                    minLines = 2,
                    maxLines = 4,
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(modifier = Modifier.height(WbSpace.sm))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                        FilterChipPill("claude", engine == "claude") { engine = "claude" }
                        FilterChipPill("agy", engine == "agy") { engine = "agy" }
                        FilterChipPill("qwen", engine == "qwen") { engine = "qwen" }
                    }
                    Button(
                        onClick = {
                            if (prompt.isBlank() || launching) return@Button
                            launching = true
                            scope.launch {
                                runCatching {
                                    api.createRun(
                                        prompt = prompt.trim(),
                                        projectId = selectedProjectId,
                                        engine = engine
                                    )
                                }.onSuccess { created ->
                                    prompt = ""
                                    onToast("Run started")
                                    onOpenRun(created.id)
                                }.onFailure {
                                    onToast(it.message ?: "Failed to start run")
                                }
                                launching = false
                            }
                        },
                        enabled = prompt.isNotBlank() && !launching,
                        shape = WbRadius.Small,
                        colors = ButtonDefaults.buttonColors(containerColor = Indigo500, contentColor = OnAccent)
                    ) {
                        Icon(Icons.Default.PlayArrow, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(modifier = Modifier.width(WbSpace.xs))
                        Text(if (launching) "Starting…" else "Run", fontSize = WbType.Body, fontWeight = WbType.Strong)
                    }
                }
            }
        }

        // Pinned Actions (compact horizontal rail matching Stitch Home)
        if (pinned.isNotEmpty()) {
            item {
                SectionLabel("Pinned actions")
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                ) {
                    pinned.forEach { action ->
                        WbCard(
                            modifier = Modifier.width(210.dp),
                            onClick = {
                                scope.launch {
                                    runCatching {
                                        api.createRun(
                                            prompt = action.defaultArgs?.takeIf { it.isNotBlank() } ?: "/${action.skillId}",
                                            projectId = action.projectId ?: selectedProjectId,
                                            skillId = action.skillId,
                                            title = action.title,
                                            engine = action.engine,
                                            permissionMode = action.permissionMode
                                        )
                                    }.onSuccess { created ->
                                        onToast("Launched ${action.title}")
                                        onOpenRun(created.id)
                                    }.onFailure { onToast(it.message ?: "Launch failed") }
                                }
                            }
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = action.title,
                                        color = Zinc100,
                                        fontSize = WbType.Body,
                                        fontWeight = WbType.Strong,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                    Spacer(modifier = Modifier.height(WbSpace.xxs))
                                    Text(
                                        text = "${action.skillId} · ${action.engine}",
                                        color = Zinc400,
                                        fontSize = WbType.Caption,
                                        fontFamily = WbMono,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                }
                                Spacer(modifier = Modifier.width(WbSpace.sm))
                                Icon(Icons.Default.PlayArrow, contentDescription = "Run ${action.title}", tint = Indigo400, modifier = Modifier.size(18.dp))
                            }
                        }
                    }
                }
            }
        }

        // Recent Runs
        item { SectionLabel("Recent runs") }
        if (runs.isEmpty()) {
            item { EmptyBox(
                    "No runs yet",
                    "Launch a quick run above or from Projects / Skills.",
                    icon = Icons.Default.PlayArrow,
                    actionLabel = "Refresh",
                    onAction = { refresh() }
                ) }
        } else {
            items(runs.take(8), key = { "run-${it.id}" }) { run ->
                WbCard(onClick = { onOpenRun(run.id) }) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = run.title.ifBlank { run.prompt.take(60) },
                            color = Zinc100,
                            fontSize = WbType.Body,
                            fontWeight = WbType.Strong,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f)
                        )
                        Spacer(modifier = Modifier.width(WbSpace.sm))
                        StatusPill(run.status)
                    }
                    Spacer(modifier = Modifier.height(WbSpace.xs))
                    Text(
                        text = "${run.engine} · ${run.githubRepo ?: run.repoPath.substringAfterLast('/')}",
                        color = Zinc400,
                        fontSize = WbType.Caption,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
        }

        // Local CLIs Strip
        health?.tools?.takeIf { it.isNotEmpty() }?.let { tools ->
            item {
                SectionLabel("Local CLIs")
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                ) {
                    tools.forEach { t ->
                        StatusPill(
                            text = t.name,
                            color = if (t.available) Emerald400 else Rose400
                        )
                    }
                }
            }
        }

        item { Spacer(modifier = Modifier.height(WbSpace.lg)) }
    }
}
