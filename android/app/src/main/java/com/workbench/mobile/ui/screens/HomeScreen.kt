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
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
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
import com.workbench.mobile.ui.Indigo500
import com.workbench.mobile.ui.LoadingBox
import com.workbench.mobile.ui.Rose400
import com.workbench.mobile.ui.SectionLabel
import com.workbench.mobile.ui.StatusPill
import com.workbench.mobile.ui.WbCard
import com.workbench.mobile.ui.Zinc100
import com.workbench.mobile.ui.Zinc400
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
            .padding(horizontal = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item { Spacer(modifier = Modifier.height(4.dp)) }

        if (error != null) {
            item {
                ErrorBanner(error!!)
                Spacer(modifier = Modifier.height(6.dp))
                Button(
                    onClick = { refresh() },
                    colors = ButtonDefaults.buttonColors(containerColor = Indigo500)
                ) { Text("Retry", fontSize = 12.sp) }
            }
        }

        if (loading && runs.isEmpty()) {
            item { LoadingBox("Loading Command Center…") }
            return@LazyColumn
        }

        // Project Selector
        if (projects.isNotEmpty()) {
            item {
                SectionLabel(
                    title = "Active Project",
                    trailing = {
                        IconButton(onClick = { refresh() }, modifier = Modifier.size(48.dp)) {
                            Icon(Icons.Default.Refresh, contentDescription = "Refresh", tint = Zinc400, modifier = Modifier.size(16.dp))
                        }
                    }
                )
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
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
                SectionLabel("Needs Your Input (${waitingRuns.size})")
            }
            items(waitingRuns, key = { "wait-${it.id}" }) { run ->
                WbCard(
                    borderColor = Amber400.copy(alpha = 0.5f),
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
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f)
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        StatusPill("waiting", Amber400)
                    }
                    Spacer(modifier = Modifier.height(4.dp))
                    Text("Tap to answer question", color = Amber400, fontSize = 11.sp)
                }
            }
        }

        // Quick Run Launcher
        item {
            SectionLabel("Quick Launch")
            WbCard {
                VoiceOutlinedTextField(
                    value = prompt,
                    onValueChange = { prompt = it },
                    placeholder = { Text("Ask Claude or Agy to run a task…", fontSize = 13.sp) },
                    minLines = 2,
                    maxLines = 4,
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(modifier = Modifier.height(10.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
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
                        shape = RoundedCornerShape(10.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = Indigo500)
                    ) {
                        Icon(Icons.Default.PlayArrow, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(if (launching) "Starting…" else "Run", fontSize = 13.sp)
                    }
                }
            }
        }

        // Pinned Actions
        if (pinned.isNotEmpty()) {
            item { SectionLabel("Pinned Actions") }
            items(pinned, key = { "pin-${it.id}" }) { action ->
                WbCard(onClick = {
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
                }) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(action.title, color = Zinc100, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                            Text(
                                text = "${action.skillId} · ${action.engine}",
                                color = Zinc400,
                                fontSize = 11.sp,
                                fontFamily = FontFamily.Monospace
                            )
                        }
                        Icon(Icons.Default.PlayArrow, contentDescription = "Run", tint = Indigo500)
                    }
                }
            }
        }

        // Recent Runs
        item { SectionLabel("Recent Runs") }
        if (runs.isEmpty()) {
            item { EmptyBox("No runs yet", "Launch a quick run above or from Projects / Skills.") }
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
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f)
                        )
                        Spacer(modifier = Modifier.width(8.dp))
                        StatusPill(run.status)
                    }
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(
                        text = "${run.engine} · ${run.githubRepo ?: run.repoPath.substringAfterLast('/')}",
                        color = Zinc400,
                        fontSize = 11.sp,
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
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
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

        item { Spacer(modifier = Modifier.height(16.dp)) }
    }
}
