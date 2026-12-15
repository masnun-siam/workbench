package com.workbench.mobile.ui.screens

import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.runtime.key
import androidx.compose.ui.platform.LocalConfiguration
import com.workbench.mobile.ui.useTwoPane
import com.workbench.mobile.ui.widthClassFor
import com.workbench.mobile.ui.EmptyBox
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.CheckBox
import androidx.compose.material.icons.filled.CheckBoxOutlineBlank
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.DoneAll
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import android.content.Context
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.Terminal
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.Font
import com.workbench.mobile.R
import com.workbench.mobile.ui.TerminalEmulator
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.concurrent.atomic.AtomicBoolean
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.workbench.mobile.api.CoordinatorRunSummary
import com.workbench.mobile.api.DisplayEvent
import com.workbench.mobile.api.PendingQuestion
import com.workbench.mobile.api.PtySessionInfo
import com.workbench.mobile.api.RunEventRecord
import com.workbench.mobile.api.RunStreaming
import com.workbench.mobile.api.streamRun
import com.workbench.mobile.api.RunRecord
import com.workbench.mobile.api.WorkbenchApi
import com.workbench.mobile.api.buildDisplayEvents
import com.workbench.mobile.api.stripAnsi
import com.workbench.mobile.ui.Amber400
import com.workbench.mobile.ui.Cyan400
import com.workbench.mobile.ui.Emerald400
import com.workbench.mobile.ui.EmptyBox
import com.workbench.mobile.ui.ErrorBanner
import com.workbench.mobile.ui.FilterChipPill
import com.workbench.mobile.ui.Indigo400
import com.workbench.mobile.ui.Indigo500
import com.workbench.mobile.ui.Indigo600
import com.workbench.mobile.ui.LoadingBox
import com.workbench.mobile.ui.MarkdownText
import com.workbench.mobile.ui.Rose400
import com.workbench.mobile.ui.Sky400
import com.workbench.mobile.ui.StatusPill
import com.workbench.mobile.ui.WbCard
import com.workbench.mobile.ui.Zinc100
import com.workbench.mobile.ui.Zinc200
import com.workbench.mobile.ui.Zinc400
import com.workbench.mobile.ui.Zinc500
import com.workbench.mobile.ui.Zinc800
import com.workbench.mobile.ui.Zinc900
import com.workbench.mobile.ui.Violet400
import com.workbench.mobile.ui.TerminalBackground
import com.workbench.mobile.ui.TerminalForeground
import com.workbench.mobile.ui.Zinc950
import com.workbench.mobile.ui.OnAccent
import com.workbench.mobile.ui.WbRadius
import com.workbench.mobile.ui.WbSpace
import com.workbench.mobile.ui.WbType
import com.workbench.mobile.ui.wbTapTarget
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import com.workbench.mobile.ui.statusColor
import com.workbench.mobile.ui.VoiceOutlinedTextField
import com.workbench.mobile.ui.wbTextFieldColors
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import okhttp3.WebSocket
import java.time.Duration
import java.time.Instant

private fun runPriorityRank(r: RunRecord): Pair<Int, String> {
    val inTerminal = r.status == "interactive" || r.status == "handed_off"
    return when {
        r.status == "waiting_for_input" || !r.pendingQuestionJson.isNullOrBlank() || (inTerminal && r.activity == "blocked") ->
            0 to "attention"
        r.status == "running" || (inTerminal && (r.activity.isNullOrBlank() || r.activity == "working")) ->
            1 to "active"
        r.status == "queued" -> 2 to "queued"
        r.status == "failed" -> 3 to "failed"
        inTerminal -> 4 to "active"
        else -> 5 to "done"
    }
}

private fun relativeTimeLabel(iso: String?): String {
    if (iso.isNullOrBlank()) return ""
    return runCatching {
        val normalized = if (iso.contains('T')) iso else iso.replace(' ', 'T') + "Z"
        val instant = Instant.parse(normalized)
        val secs = Duration.between(instant, Instant.now()).seconds.coerceAtLeast(0)
        when {
            secs < 60 -> "just now"
            secs < 3600 -> "${secs / 60}m ago"
            secs < 86400 -> "${secs / 3600}h ago"
            else -> "${secs / 86400}d ago"
        }
    }.getOrDefault("")
}

private sealed class TimelineItem {
    abstract val key: String
    data class Message(override val key: String, val event: DisplayEvent) : TimelineItem()
    data class ToolGroup(override val key: String, val tools: List<DisplayEvent>) : TimelineItem()
}

private fun groupTimeline(events: List<DisplayEvent>): List<TimelineItem> {
    val result = mutableListOf<TimelineItem>()
    val pendingTools = mutableListOf<DisplayEvent>()

    fun flushTools() {
        if (pendingTools.isNotEmpty()) {
            result.add(TimelineItem.ToolGroup("tg-${pendingTools.first().id}", pendingTools.toList()))
            pendingTools.clear()
        }
    }

    for (ev in events) {
        if (ev.role == "Tool") {
            pendingTools.add(ev)
        } else {
            flushTools()
            result.add(TimelineItem.Message(ev.id, ev))
        }
    }
    flushTools()
    return result
}

@Composable
fun RunsScreen(
    api: WorkbenchApi,
    initialRunId: String?,
    onClearInitialRun: () -> Unit,
    initialSubTab: String? = null,
    initialPtyId: String? = null,
    onClearInitialSubTarget: () -> Unit = {},
    onToast: (String) -> Unit
) {
    var subTab by remember { mutableStateOf("runs") } // runs | coordinators | terminal
    var selectedRunId by remember { mutableStateOf(initialRunId) }
    var selectedCoord by remember { mutableStateOf<CoordinatorRunSummary?>(null) }
    var focusPtyId by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(initialRunId) {
        if (initialRunId != null) {
            selectedRunId = initialRunId
            selectedCoord = null
            subTab = "runs"
            onClearInitialRun()
        }
    }

    LaunchedEffect(initialSubTab, initialPtyId) {
        if (initialSubTab != null || initialPtyId != null) {
            selectedRunId = null
            selectedCoord = null
            if (initialPtyId != null) {
                focusPtyId = initialPtyId
                subTab = "terminal"
            } else if (initialSubTab != null) {
                subTab = initialSubTab
            }
            onClearInitialSubTarget()
        }
    }

    val twoPane = useTwoPane(widthClassFor(LocalConfiguration.current.screenWidthDp))
    if (selectedRunId != null && !twoPane) {
        RunDetailNativeView(
            api = api,
            runId = selectedRunId!!,
            onBack = { selectedRunId = null },
            onJumpToPty = { ptyId ->
                selectedRunId = null
                focusPtyId = ptyId
                subTab = "terminal"
            },
            onToast = onToast
        )
        return
    }

    if (selectedCoord != null) {
        CoordinatorDetailView(
            api = api,
            initialRun = selectedCoord!!,
            onBack = { selectedCoord = null },
            onOpenPty = { ptyId ->
                selectedCoord = null
                focusPtyId = ptyId
                subTab = "terminal"
            },
            onToast = onToast
        )
        return
    }

    Column(modifier = Modifier.fillMaxSize()) {
        // Segmented Sub-Tab Switcher
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = WbSpace.lg, vertical = WbSpace.sm)
                .clip(WbRadius.Medium)
                .background(Zinc900)
                .border(1.dp, Zinc800, WbRadius.Medium)
                .padding(WbSpace.xs),
            horizontalArrangement = Arrangement.spacedBy(WbSpace.xs)
        ) {
            listOf(
                "runs" to "Sessions",
                "coordinators" to "Coordinators",
                "terminal" to "Terminal"
            ).forEach { (id, label) ->
                val selected = subTab == id
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .clip(WbRadius.Small)
                        .background(if (selected) Indigo600 else Color.Transparent)
                        .minimumInteractiveComponentSize()
                        .clickable(role = Role.Tab) { subTab = id }
                        .padding(vertical = WbSpace.sm),
                    contentAlignment = Alignment.Center
                ) {
                    Text(
                        text = label,
                        color = if (selected) OnAccent else Zinc400,
                        fontSize = WbType.Caption,
                        fontWeight = if (selected) WbType.Strong else WbType.Regular
                    )
                }
            }
        }

        when (subTab) {
            "runs" -> if (twoPane) {
                // Expanded width: run list on the left, run detail (or a placeholder) on the right.
                Row(modifier = Modifier.fillMaxSize()) {
                    Box(modifier = Modifier.weight(0.42f).fillMaxHeight()) {
                        RunsListTab(api, onSelectRun = { selectedRunId = it }, onToast = onToast)
                    }
                    Box(modifier = Modifier.width(1.dp).fillMaxHeight().background(Zinc800))
                    Box(modifier = Modifier.weight(0.58f).fillMaxHeight()) {
                        val openId = selectedRunId
                        if (openId != null) {
                            key(openId) {
                                RunDetailNativeView(
                                    api = api,
                                    runId = openId,
                                    onBack = { selectedRunId = null },
                                    onJumpToPty = { ptyId ->
                                        selectedRunId = null
                                        focusPtyId = ptyId
                                        subTab = "terminal"
                                    },
                                    onToast = onToast
                                )
                            }
                        } else {
                            Box(modifier = Modifier.fillMaxSize().padding(WbSpace.xl), contentAlignment = Alignment.Center) {
                                EmptyBox("Select a run", "Pick a session on the left to see its live detail here.", icon = Icons.Default.Terminal)
                            }
                        }
                    }
                }
            } else {
                RunsListTab(api, onSelectRun = { selectedRunId = it }, onToast = onToast)
            }
            "coordinators" -> CoordinatorsListTab(
                api = api,
                onSelectCoord = { coord -> selectedCoord = coord },
                onToast = onToast
            )
            "terminal" -> NativeTerminalTab(
                api = api,
                focusPtyId = focusPtyId,
                onConsumedFocus = { focusPtyId = null },
                onToast = onToast
            )
        }
    }
}

@Composable
private fun RunsListTab(
    api: WorkbenchApi,
    onSelectRun: (String) -> Unit,
    onToast: (String) -> Unit
) {
    var showEndDone by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    var filter by remember { mutableStateOf("all") }
    var search by remember { mutableStateOf("") }
    val prefs = LocalContext.current.getSharedPreferences("workbench_mobile_prefs", Context.MODE_PRIVATE)
    var showFinished by remember { mutableStateOf(prefs.getBoolean("runs_show_finished", false)) }
    var runs by remember(api.baseUrl) { mutableStateOf(api.peekCache<List<RunRecord>>("/api/runs").orEmpty()) }
    var loading by remember(api.baseUrl) { mutableStateOf(runs.isEmpty()) }
    var error by remember { mutableStateOf<String?>(null) }

    val appContext = LocalContext.current.applicationContext
    suspend fun fetchRuns() {
        runCatching { api.listRuns() }
            .onSuccess {
                runs = it; error = null
                com.workbench.mobile.WorkbenchWidgetProvider.pushRuns(appContext, it)
            }
            .onFailure { error = it.message }
        loading = false
    }

    LaunchedEffect(api.baseUrl) {
        while (true) {
            fetchRuns()
            delay(15_000) // list view only; the detail view streams over SSE
        }
    }

    val sortedRuns = remember(runs) {
        runs.sortedWith(compareBy<RunRecord> { runPriorityRank(it).first }.thenByDescending { it.createdAt })
    }

    val attentionCount = remember(sortedRuns) { sortedRuns.count { runPriorityRank(it).second == "attention" } }
    val activeCount = remember(sortedRuns) { sortedRuns.count { runPriorityRank(it).second == "active" } }
    val failedCount = remember(sortedRuns) { sortedRuns.count { runPriorityRank(it).second == "failed" } }

    val doneCount = remember(sortedRuns) { sortedRuns.count { runPriorityRank(it).second == "done" } }
    val allCount = sortedRuns.size - if (showFinished) 0 else doneCount + failedCount

    val filtered = remember(sortedRuns, filter, search, showFinished) {
        sortedRuns.filter { r ->
            val group = runPriorityRank(r).second
            // Completed/cancelled/failed runs stay hidden unless toggled on (or their own chip is picked).
            if ((group == "done" || group == "failed") && !showFinished && filter != group) return@filter false
            val matchesFilter = when (filter) {
                "attention" -> group == "attention"
                "active" -> group == "active" || group == "queued"
                "failed" -> group == "failed"
                "done" -> group == "done"
                else -> true
            }
            val q = search.trim()
            val matchesQuery = q.isEmpty() ||
                r.title.contains(q, ignoreCase = true) ||
                r.prompt.contains(q, ignoreCase = true) ||
                (r.githubRepo?.contains(q, ignoreCase = true) == true) ||
                r.repoPath.contains(q, ignoreCase = true)
            matchesFilter && matchesQuery
        }
    }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = WbSpace.lg),
        verticalArrangement = Arrangement.spacedBy(WbSpace.sm),
        contentPadding = PaddingValues(bottom = WbSpace.xl)
    ) {
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
            ) {
                OutlinedTextField(
                    value = search,
                    onValueChange = { search = it },
                    placeholder = { Text("Filter sessions…", fontSize = WbType.Body) },
                    leadingIcon = { Icon(Icons.Default.Search, contentDescription = null, tint = Zinc400, modifier = Modifier.size(18.dp)) },
                    singleLine = true,
                    shape = WbRadius.Medium,
                    colors = wbTextFieldColors(),
                    modifier = Modifier.weight(1f)
                )
                IconButton(onClick = {
                    showFinished = !showFinished
                    prefs.edit().putBoolean("runs_show_finished", showFinished).apply()
                }) {
                    Icon(
                        if (showFinished) Icons.Default.Visibility else Icons.Default.VisibilityOff,
                        contentDescription = if (showFinished) "Hide finished sessions" else "Show finished sessions",
                        tint = if (showFinished) Zinc100 else Zinc400,
                        modifier = Modifier.size(20.dp)
                    )
                }
                IconButton(onClick = { showEndDone = true }) {
                    Icon(Icons.Default.DoneAll, contentDescription = "End finished sessions", tint = Zinc400, modifier = Modifier.size(20.dp))
                }
                IconButton(onClick = { scope.launch { fetchRuns() } }) {
                    Icon(Icons.Default.Refresh, contentDescription = "Refresh", tint = Zinc400, modifier = Modifier.size(20.dp))
                }
            }
        }

        item {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
            ) {
                FilterChipPill("All ($allCount)", filter == "all") { filter = "all" }
                FilterChipPill(
                    if (attentionCount > 0) "Needs you ($attentionCount)" else "Needs you",
                    filter == "attention"
                ) { filter = "attention" }
                FilterChipPill(
                    if (activeCount > 0) "Active ($activeCount)" else "Active",
                    filter == "active"
                ) { filter = "active" }
                if (failedCount > 0) {
                    FilterChipPill("Failed ($failedCount)", filter == "failed") { filter = "failed" }
                }
                FilterChipPill(if (doneCount > 0) "Done ($doneCount)" else "Done", filter == "done") { filter = "done" }
            }
        }

        if (error != null) item { ErrorBanner(error!!, onRetry = { scope.launch { fetchRuns() } }) }
        if (loading && runs.isEmpty()) {
            item { LoadingBox("Loading sessions…") }
        } else if (filtered.isEmpty()) {
            item {
                if (runs.isEmpty()) {
                    EmptyBox("No sessions yet", "Start a new session from Home or Skills and it will show up here.", icon = Icons.Default.Terminal, actionLabel = "Refresh", onAction = { scope.launch { fetchRuns() } })
                } else {
                    EmptyBox("No matching sessions", "Try another filter, or turn on finished sessions with the eye button.", icon = Icons.Default.Search)
                }
            }
        } else {
            items(filtered, key = { "run-${it.id}" }) { run ->
                SessionListCard(run = run, onClick = { onSelectRun(run.id) })
            }
        }
    }

    if (showEndDone) {
        EndDoneDialog(
            api = api,
            onDismiss = { showEndDone = false },
            onEnded = {
                showEndDone = false
                scope.launch { fetchRuns() }
            },
            onToast = onToast
        )
    }
}

@Composable
private fun SessionListCard(
    run: RunRecord,
    onClick: () -> Unit
) {
    val (_, group) = remember(run.status, run.activity, run.pendingQuestionJson) { runPriorityRank(run) }
    val accent = when (group) {
        "attention" -> Amber400
        "active" -> Indigo400
        "failed" -> Rose400
        "queued" -> Sky400
        else -> Zinc800
    }
    val repoName = run.githubRepo?.substringAfterLast('/') ?: run.repoPath.substringAfterLast('/')
    val relTime = remember(run.createdAt) { relativeTimeLabel(run.createdAt) }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(IntrinsicSize.Min)
            .clip(WbRadius.Medium)
            .background(Zinc900)
            .border(
                width = 1.dp,
                color = if (group == "attention") Amber400.copy(alpha = 0.45f) else Zinc800,
                shape = WbRadius.Medium
            )
            .clickable(role = Role.Button, onClick = onClick)
    ) {
        // Left priority accent bar
        Box(
            modifier = Modifier
                .width(4.dp)
                .fillMaxHeight()
                .background(accent)
        )

        Column(
            modifier = Modifier
                .weight(1f)
                .padding(horizontal = WbSpace.md, vertical = WbSpace.md)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = run.title.ifBlank { run.prompt.lines().firstOrNull()?.take(70) ?: "Untitled session" },
                    color = Zinc100,
                    fontSize = WbType.Body,
                    fontWeight = WbType.Strong,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )
                Spacer(modifier = Modifier.width(WbSpace.sm))
                val badgeLabel = when {
                    group == "attention" -> "needs you"
                    !run.activity.isNullOrBlank() && run.status in listOf("interactive", "handed_off") -> run.activity
                    else -> run.status
                }
                StatusPill(
                    text = badgeLabel,
                    color = if (group == "attention") Amber400 else statusColor(badgeLabel)
                )
            }

            Spacer(modifier = Modifier.height(WbSpace.sm))

            // Metadata chips row
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.weight(1f)
                ) {
                    MetaTag(
                        text = run.engine,
                        color = when (run.engine) {
                            "claude" -> Indigo400
                            "qwen" -> Cyan400
                            else -> Sky400
                        }
                    )
                    if (repoName.isNotBlank()) {
                        MetaTag(text = repoName, color = Zinc400)
                    }
                    run.issueNumber?.let { MetaTag("#$it", Emerald400) }
                    run.prNumber?.let { MetaTag("PR #$it", Indigo400) }
                }
                if (relTime.isNotBlank()) {
                    Spacer(modifier = Modifier.width(WbSpace.sm))
                    Text(
                        text = relTime,
                        color = Zinc500,
                        fontSize = WbType.Caption,
                        fontFamily = FontFamily.Monospace
                    )
                }
            }
        }
    }
}

@Composable
private fun MetaTag(text: String, color: Color) {
    Box(
        modifier = Modifier
            .clip(WbRadius.Small)
            .background(Zinc950)
            .border(1.dp, Zinc800, WbRadius.Small)
            .padding(horizontal = WbSpace.sm, vertical = WbSpace.xxs)
    ) {
        Text(
            text = text,
            color = color,
            fontSize = WbType.Caption,
            fontFamily = FontFamily.Monospace,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
private fun RunDetailNativeView(
    api: WorkbenchApi,
    runId: String,
    onBack: () -> Unit,
    onJumpToPty: (String) -> Unit,
    onToast: (String) -> Unit
) {
    BackHandler { onBack() }

    val scope = rememberCoroutineScope()
    var run by remember { mutableStateOf<RunRecord?>(null) }
    var events by remember { mutableStateOf<List<RunEventRecord>>(emptyList()) }
    var error by remember { mutableStateOf<String?>(null) }
    var replyText by remember { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var confirmCancel by remember { mutableStateOf(false) }
    var selectedMultiIndices by remember(runId) { mutableStateOf(setOf<Int>()) }

    suspend fun fetchDetail() {
        runCatching {
            val r = api.getRun(runId)
            val e = api.getRunEvents(runId)
            run = r
            events = e
            error = null
        }.onFailure { error = it.message }
    }

    var live by remember(runId) { mutableStateOf(false) }

    // Live detail over SSE (/api/runs/{id}/stream). If the stream fails we keep polling every 3s
    // and retry the stream with exponential backoff.
    LaunchedEffect(api.baseUrl, runId) {
        var attempt = 0
        while (true) {
            fetchDetail()
            if (RunStreaming.isTerminal(run?.status)) break

            val acc = java.util.TreeMap<Long, RunEventRecord>()
            events.forEach { acc[it.seq] = it }
            var lastPublish = 0L
            var connected = false
            var finished = false
            runCatching {
                api.streamRun(runId) { item ->
                    connected = true
                    live = true
                    when (item.kind) {
                        "event" -> item.event?.let { ev ->
                            acc[ev.seq] = ev
                            val now = System.currentTimeMillis()
                            if (now - lastPublish >= 100) {
                                lastPublish = now
                                events = acc.values.toList()
                            }
                        }
                        else -> {
                            events = acc.values.toList()
                            lastPublish = System.currentTimeMillis()
                            if (item.kind == "status") {
                                runCatching { api.getRun(runId) }.onSuccess { run = it; error = null }
                                if (RunStreaming.isTerminal(item.status)) {
                                    finished = true
                                    throw java.util.concurrent.CancellationException("run finished")
                                }
                            }
                        }
                    }
                }
            }.onFailure { if (it is kotlinx.coroutines.CancellationException && !finished) throw it }
            live = false
            if (finished) {
                fetchDetail()
                break
            }
            events = acc.values.toList()
            if (connected) attempt = 0
            val waitMs = RunStreaming.backoffMs(attempt)
            attempt++
            var waited = 0L
            while (waited < waitMs) {
                val step = minOf(3000L, waitMs - waited)
                delay(step)
                waited += step
                fetchDetail()
                if (RunStreaming.isTerminal(run?.status)) return@LaunchedEffect
            }
        }
    }

    val pendingQuestion = remember(run?.pendingQuestionJson) {
        run?.pendingQuestionJson?.takeIf { it.isNotBlank() }?.let { raw ->
            runCatching { api.json.decodeFromString<PendingQuestion>(raw) }.getOrNull()
        }
    }

    val timeline = remember(events) {
        groupTimeline(buildDisplayEvents(events, api.json, hideToolResults = true).takeLast(120))
    }

    val listState = rememberLazyListState()
    LaunchedEffect(timeline.size) {
        if (timeline.isNotEmpty()) {
            listState.animateScrollToItem(timeline.lastIndex)
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        // Polished Session Header
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(Zinc900)
                .padding(horizontal = WbSpace.sm, vertical = WbSpace.sm)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                IconButton(onClick = onBack) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = Zinc100)
                }
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = run?.title?.ifBlank { "Session" } ?: "Loading…",
                        color = Zinc100,
                        fontSize = WbType.Heading,
                        fontWeight = WbType.Strong,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.semantics { heading() }
                    )
                    run?.let { r ->
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.padding(top = WbSpace.xxs)
                        ) {
                            StatusPill(r.status)
                            if (live) MetaTag("live", Emerald400)
                            MetaTag(r.engine, when (r.engine) { "claude" -> Indigo400; "qwen" -> Cyan400; else -> Sky400 })
                            val repo = r.githubRepo?.substringAfterLast('/') ?: r.repoPath.substringAfterLast('/')
                            if (repo.isNotBlank()) MetaTag(repo, Zinc400)
                        }
                    }
                }
                run?.ptySessionId?.takeIf { it.isNotBlank() }?.let { ptyId ->
                    IconButton(onClick = { onJumpToPty(ptyId) }) {
                        Icon(Icons.Default.Terminal, contentDescription = "Open terminal", tint = Indigo400)
                    }
                }
                IconButton(onClick = { scope.launch { fetchDetail() } }) {
                    Icon(Icons.Default.Refresh, contentDescription = "Refresh", tint = Zinc400, modifier = Modifier.size(18.dp))
                }
                if (run?.status in listOf("running", "waiting_for_input", "queued", "interactive")) {
                    IconButton(onClick = { confirmCancel = true }) {
                        Icon(Icons.Default.Close, contentDescription = "Cancel", tint = Rose400)
                    }
                }
            }
        }
        HorizontalDivider(color = Zinc800)

        // Chat / Timeline Stream
        LazyColumn(
            state = listState,
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
            contentPadding = PaddingValues(horizontal = WbSpace.lg, vertical = WbSpace.md),
            verticalArrangement = Arrangement.spacedBy(WbSpace.md)
        ) {
            if (error != null) item { ErrorBanner(error!!, onRetry = { scope.launch { fetchDetail() } }) }

            if (timeline.isEmpty()) {
                item { EmptyBox("Waiting for output…", "Agent events will appear here live.", icon = Icons.Default.Terminal) }
            } else {
                items(timeline, key = { it.key }) { item ->
                    when (item) {
                        is TimelineItem.Message -> SessionMessageBubble(item.event)
                        is TimelineItem.ToolGroup -> CollapsibleToolGroup(item.tools)
                    }
                }
            }
        }

        // Pinned Pending Question Banner (always visible right above composer!)
        if (pendingQuestion != null) {
            val activeQ = pendingQuestion.questions.getOrNull(pendingQuestion.current)
            val qTitle = activeQ?.question?.ifBlank { pendingQuestion.question } ?: pendingQuestion.question
            val qOptions = activeQ?.options?.takeIf { it.isNotEmpty() } ?: pendingQuestion.options
            val isMulti = activeQ?.multiSelect ?: pendingQuestion.multiSelect
            val headerText = buildString {
                append(activeQ?.header?.takeIf { it.isNotBlank() } ?: "Needs your answer")
                if (pendingQuestion.questions.size > 1) {
                    append(" · ${pendingQuestion.current + 1}/${pendingQuestion.questions.size}")
                }
            }

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(Zinc900)
                    .border(1.dp, Amber400.copy(alpha = 0.5f), RoundedCornerShape(topStart = WbRadius.lg, topEnd = WbRadius.lg))
                    .padding(horizontal = WbSpace.lg, vertical = WbSpace.md)
            ) {
                Text(headerText, color = Amber400, fontSize = WbType.Caption, fontWeight = WbType.Strong)
                Spacer(modifier = Modifier.height(WbSpace.xs))
                Text(qTitle, color = Zinc100, fontSize = WbType.Body, fontWeight = WbType.Regular)
                if (qOptions.isNotEmpty()) {
                    Spacer(modifier = Modifier.height(WbSpace.sm))
                    if (isMulti) {
                        qOptions.forEachIndexed { idx, opt ->
                            val checked = idx in selectedMultiIndices
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(WbRadius.Small)
                                    .wbTapTarget()
                                    .clickable(role = Role.Checkbox) {
                                        selectedMultiIndices = if (checked) selectedMultiIndices - idx else selectedMultiIndices + idx
                                    }
                                    .padding(vertical = WbSpace.xs),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Icon(
                                    if (checked) Icons.Default.CheckBox else Icons.Default.CheckBoxOutlineBlank,
                                    contentDescription = if (checked) "Selected" else "Not selected",
                                    tint = if (checked) Indigo400 else Zinc400,
                                    modifier = Modifier.size(18.dp)
                                )
                                Spacer(modifier = Modifier.width(WbSpace.sm))
                                Column {
                                    Text(opt.label, color = Zinc100, fontSize = WbType.Caption, fontWeight = WbType.Regular)
                                    opt.description?.takeIf { it.isNotBlank() }?.let {
                                        Text(it, color = Zinc400, fontSize = WbType.Caption)
                                    }
                                }
                            }
                        }
                        Spacer(modifier = Modifier.height(WbSpace.sm))
                        Button(
                            onClick = {
                                val picks = selectedMultiIndices.sorted()
                                val labels = picks.mapNotNull { qOptions.getOrNull(it)?.label }.joinToString(", ")
                                scope.launch {
                                    runCatching { api.replyRun(runId, labels, picks) }
                                        .onSuccess {
                                            selectedMultiIndices = emptySet()
                                            onToast("Sent selection")
                                            fetchDetail()
                                        }
                                        .onFailure { onToast(it.message ?: "Reply failed") }
                                }
                            },
                            enabled = selectedMultiIndices.isNotEmpty(),
                            modifier = Modifier.fillMaxWidth(),
                            colors = ButtonDefaults.buttonColors(containerColor = Indigo500, contentColor = OnAccent)
                        ) { Text("Submit selection", fontSize = WbType.Body) }
                    } else {
                        Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                            qOptions.forEachIndexed { idx, opt ->
                                Column(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(WbRadius.Small)
                                        .background(Zinc950)
                                        .border(1.dp, Zinc800, WbRadius.Small)
                                        .wbTapTarget()
                                        .clickable(role = Role.Button) {
                                            scope.launch {
                                                runCatching { api.replyRun(runId, opt.label, listOf(idx)) }
                                                    .onSuccess { onToast("Sent: ${opt.label}"); fetchDetail() }
                                                    .onFailure { onToast(it.message ?: "Reply failed") }
                                            }
                                        }
                                        .padding(horizontal = WbSpace.md, vertical = WbSpace.sm)
                                ) {
                                    Text("${idx + 1}. ${opt.label}", color = Zinc100, fontSize = WbType.Body, fontWeight = WbType.Regular)
                                    opt.description?.takeIf { it.isNotBlank() }?.let {
                                        Spacer(modifier = Modifier.height(WbSpace.xxs))
                                        Text(it, color = Zinc400, fontSize = WbType.Caption, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // Composer Bar
        HorizontalDivider(color = Zinc800)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(Zinc900)
                .padding(horizontal = WbSpace.md, vertical = WbSpace.sm),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
        ) {
            VoiceOutlinedTextField(
                value = replyText,
                onValueChange = { replyText = it },
                placeholder = { Text("Reply to session…", fontSize = WbType.Body) },
                maxLines = 4,
                shape = WbRadius.Large,
                modifier = Modifier.weight(1f)
            )
            FilledIconButton(
                onClick = {
                    if (replyText.isBlank() || sending) return@FilledIconButton
                    sending = true
                    scope.launch {
                        runCatching { api.replyRun(runId, replyText.trim()) }
                            .onSuccess { replyText = ""; onToast("Reply sent"); fetchDetail() }
                            .onFailure { onToast(it.message ?: "Reply failed") }
                        sending = false
                    }
                },
                enabled = replyText.isNotBlank() && !sending,
                colors = IconButtonDefaults.filledIconButtonColors(
                    containerColor = Indigo600,
                    contentColor = OnAccent,
                    disabledContainerColor = Zinc800,
                    disabledContentColor = Zinc500
                )
            ) {
                Icon(Icons.AutoMirrored.Filled.Send, contentDescription = "Send", modifier = Modifier.size(18.dp))
            }
        }
    }

    if (confirmCancel) {
        AlertDialog(
            onDismissRequest = { confirmCancel = false },
            containerColor = Zinc900,
            title = { Text("Cancel session?", color = Zinc100, fontSize = WbType.Heading, fontWeight = WbType.Strong) },
            text = { Text("This will stop the active run session.", color = Zinc400, fontSize = WbType.Body) },
            confirmButton = {
                Button(
                    onClick = {
                        confirmCancel = false
                        scope.launch {
                            runCatching { api.cancelRun(runId) }
                                .onSuccess { onToast("Session cancelled"); fetchDetail() }
                                .onFailure { onToast(it.message ?: "Cancel failed") }
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = Rose400, contentColor = Zinc950)
                ) { Text("Cancel session") }
            },
            dismissButton = {
                TextButton(onClick = { confirmCancel = false }) { Text("Keep running", color = Zinc400) }
            }
        )
    }
}

@Composable
private fun SessionMessageBubble(ev: DisplayEvent) {
    if (ev.text.contains("<task-notification>")) {
        TaskNotificationMessage(raw = ev.text)
        return
    }
    when {
        ev.isUser -> {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End
            ) {
                Box(
                    modifier = Modifier
                        .widthIn(max = 310.dp)
                        .clip(RoundedCornerShape(topStart = WbRadius.lg, topEnd = WbRadius.lg, bottomStart = WbRadius.lg, bottomEnd = 4.dp))
                        .background(Indigo600.copy(alpha = 0.28f))
                        .border(1.dp, Indigo500.copy(alpha = 0.5f), RoundedCornerShape(topStart = WbRadius.lg, topEnd = WbRadius.lg, bottomStart = WbRadius.lg, bottomEnd = 4.dp))
                        .padding(horizontal = WbSpace.md, vertical = WbSpace.sm)
                ) {
                    MarkdownText(
                        markdown = ev.text.take(4000),
                        color = Zinc100,
                        fontSize = WbType.Body,
                        lineHeight = WbType.BodyLine
                    )
                }
            }
        }

        ev.isError -> {
            ErrorBanner(ev.text.take(2000))
        }

        else -> {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = WbSpace.xxs)
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
                    modifier = Modifier.padding(bottom = WbSpace.xs)
                ) {
                    Box(
                        modifier = Modifier
                            .size(6.dp)
                            .clip(CircleShape)
                            .background(if (ev.role == "Question") Amber400 else Indigo400)
                    )
                    Text(
                        text = ev.role,
                        color = if (ev.role == "Question") Amber400 else Zinc400,
                        fontSize = WbType.Caption,
                        fontWeight = WbType.Strong
                    )
                }
                MarkdownText(
                    markdown = ev.text.take(5000),
                    color = Zinc100,
                    fontSize = WbType.Body,
                    lineHeight = WbType.BodyLine
                )
            }
        }
    }
}

private val TASK_NOTIF_BLOCK_REGEX = Regex("<task-notification>([\\s\\S]*?)</task-notification>")
private val TASK_NOTIF_EVENT_REGEX = Regex("<event>([\\s\\S]*?)</event>")
private val TASK_NOTIF_FIELD_REGEX = Regex("<([\\w-]+)>([\\s\\S]*?)</\\1>")
private val ERROR_EVENT_REGEX = Regex("\\t(ERROR|FATAL)\\t", RegexOption.IGNORE_CASE)
private val ERROR_STATUS_REGEX = Regex("fail|error|killed", RegexOption.IGNORE_CASE)
private val DIGITS_ONLY_REGEX = Regex("^\\d+$")

private data class ParsedTaskNotification(
    val fields: Map<String, String>,
    val events: List<String>
)

private fun parseTaskNotifications(raw: String): Pair<List<ParsedTaskNotification>, String> {
    val items = mutableListOf<ParsedTaskNotification>()
    val rest = TASK_NOTIF_BLOCK_REGEX.replace(raw) { match ->
        val body = match.groupValues[1]
        val events = TASK_NOTIF_EVENT_REGEX.findAll(body)
            .map { it.groupValues[1].trim() }
            .filter { it.isNotEmpty() }
            .toList()
        val bodyWithoutEvents = TASK_NOTIF_EVENT_REGEX.replace(body, "")
        val fields = linkedMapOf<String, String>()
        for (fm in TASK_NOTIF_FIELD_REGEX.findAll(bodyWithoutEvents)) {
            fields[fm.groupValues[1]] = fm.groupValues[2].trim()
        }
        items.add(ParsedTaskNotification(fields, events))
        ""
    }.trim()
    return items to rest
}

@Composable
private fun TaskNotificationMessage(raw: String) {
    val (items, rest) = remember(raw) { parseTaskNotifications(raw) }
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
    ) {
        items.forEachIndexed { idx, notif ->
            val summary = notif.fields["summary"]
            val status = notif.fields["status"]
            val taskId = notif.fields["task-id"]
            val extras = notif.fields.filterKeys { it != "summary" && it != "status" && it != "task-id" }
            val hasError = notif.events.any { ERROR_EVENT_REGEX.containsMatchIn(it) } ||
                (!status.isNullOrBlank() && ERROR_STATUS_REGEX.containsMatchIn(status))
            val accent = if (hasError) Rose400 else Violet400

            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(WbRadius.Medium)
                    .background(accent.copy(alpha = 0.07f))
                    .border(1.dp, accent.copy(alpha = 0.32f), WbRadius.Medium)
                    .padding(horizontal = WbSpace.md, vertical = WbSpace.sm),
                verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                ) {
                    Icon(
                        imageVector = Icons.Default.Notifications,
                        contentDescription = null,
                        tint = accent,
                        modifier = Modifier.size(14.dp)
                    )
                    Text(
                        text = "Task notification",
                        color = accent,
                        fontSize = WbType.Caption,
                        fontWeight = WbType.Strong
                    )
                    if (!status.isNullOrBlank()) {
                        MetaTag(text = status, color = if (hasError) Rose400 else Zinc200)
                    }
                    Spacer(modifier = Modifier.weight(1f))
                    if (!taskId.isNullOrBlank()) {
                        Text(
                            text = taskId,
                            color = Zinc500,
                            fontSize = WbType.Caption,
                            fontFamily = FontFamily.Monospace,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }

                if (!summary.isNullOrBlank()) {
                    Text(
                        text = summary,
                        color = Zinc100,
                        fontSize = WbType.Caption,
                        lineHeight = WbType.BodyLine
                    )
                }

                if (notif.events.isNotEmpty()) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(WbRadius.Small)
                            .background(Zinc950.copy(alpha = 0.75f))
                            .border(1.dp, Zinc800, WbRadius.Small)
                            .padding(horizontal = WbSpace.sm, vertical = WbSpace.sm),
                        verticalArrangement = Arrangement.spacedBy(WbSpace.xs)
                    ) {
                        notif.events.forEach { line ->
                            NotificationEventLine(line)
                        }
                    }
                }

                extras.forEach { (k, v) ->
                    if (v.isNotBlank()) {
                        CollapsibleNotifField(key = k, value = v)
                    }
                }
            }
        }

        if (rest.isNotBlank()) {
            SessionMessageBubble(
                DisplayEvent(id = "rest-${raw.hashCode()}", role = "You", isUser = true, text = rest)
            )
        }
    }
}

@Composable
private fun NotificationEventLine(line: String) {
    val parts = line.split("\t")
    val levelIdx = parts.indexOfFirst { p ->
        p.trim().uppercase() in setOf("ERROR", "FATAL", "WARN", "WARNING", "INFO", "DEBUG")
    }
    if (parts.size < 2 || levelIdx < 0) {
        Text(
            text = line,
            color = Zinc200,
            fontSize = WbType.Caption,
            fontFamily = FontFamily.Monospace,
            lineHeight = WbType.CaptionLine
        )
        return
    }
    val level = parts[levelIdx].trim().uppercase()
    val levelColor = when (level) {
        "ERROR", "FATAL" -> Rose400
        "WARN", "WARNING" -> Amber400
        "INFO" -> Sky400
        else -> Zinc400
    }
    val before = parts.take(levelIdx).joinToString(" ").trim()
    val after = parts.drop(levelIdx + 1).toMutableList()
    val code = if (after.size > 1 && DIGITS_ONLY_REGEX.matches(after[0].trim())) after.removeAt(0).trim() else ""
    val msg = after.joinToString(" ").trim()

    Column(verticalArrangement = Arrangement.spacedBy(WbSpace.xxs)) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
        ) {
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(4.dp))
                    .background(levelColor.copy(alpha = 0.16f))
                    .padding(horizontal = WbSpace.xs, vertical = WbSpace.xxs)
            ) {
                Text(
                    text = level,
                    color = levelColor,
                    fontSize = WbType.Caption,
                    fontWeight = WbType.Strong,
                    fontFamily = FontFamily.Monospace
                )
            }
            if (code.isNotBlank()) {
                Text("#$code", color = Zinc500, fontSize = WbType.Caption, fontFamily = FontFamily.Monospace)
            }
            if (before.isNotBlank()) {
                Text(
                    text = before,
                    color = Zinc500,
                    fontSize = WbType.Caption,
                    fontFamily = FontFamily.Monospace,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
        if (msg.isNotBlank()) {
            Text(
                text = msg,
                color = Zinc200,
                fontSize = WbType.Caption,
                lineHeight = WbType.CaptionLine
            )
        }
    }
}

@Composable
private fun CollapsibleNotifField(key: String, value: String) {
    var expanded by remember(key) { mutableStateOf(false) }
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .clip(WbRadius.Small)
                .minimumInteractiveComponentSize()
                .clickable { expanded = !expanded }
                .padding(vertical = WbSpace.xxs),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(WbSpace.xs)
        ) {
            Icon(
                if (expanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                contentDescription = if (expanded) "Collapse" else "Expand",
                tint = Zinc500,
                modifier = Modifier.size(14.dp)
            )
            Text(
                text = key,
                color = Zinc400,
                fontSize = WbType.Caption,
                fontFamily = FontFamily.Monospace
            )
        }
        AnimatedVisibility(visible = expanded) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = WbSpace.xs)
                    .clip(WbRadius.Small)
                    .background(Zinc950)
                    .border(1.dp, Zinc800, WbRadius.Small)
                    .padding(WbSpace.sm)
            ) {
                Text(
                    text = value.take(2000),
                    color = Zinc400,
                    fontSize = WbType.Caption,
                    fontFamily = FontFamily.Monospace,
                    lineHeight = WbType.CaptionLine
                )
            }
        }
    }
}

@Composable
private fun CollapsibleToolGroup(tools: List<DisplayEvent>) {
    var expanded by remember(tools.first().id) { mutableStateOf(false) }
    val toolNames = remember(tools) {
        tools.flatMap { it.text.lines() }
            .mapNotNull { line -> line.removePrefix("▸ ").substringBefore(":").trim().takeIf { it.isNotBlank() } }
            .distinct()
            .take(4)
            .joinToString(", ")
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(WbRadius.Small)
            .background(Zinc900.copy(alpha = 0.7f))
            .border(1.dp, Zinc800, WbRadius.Small)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .minimumInteractiveComponentSize()
                .clickable { expanded = !expanded }
                .padding(horizontal = WbSpace.md, vertical = WbSpace.sm),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
                modifier = Modifier.weight(1f)
            ) {
                Icon(Icons.Default.Build, contentDescription = null, tint = Zinc400, modifier = Modifier.size(13.dp))
                Text(
                    text = "${tools.size} tool ${if (tools.size == 1) "call" else "calls"}" +
                        if (toolNames.isNotBlank()) " · $toolNames" else "",
                    color = Zinc400,
                    fontSize = WbType.Caption,
                    fontFamily = FontFamily.Monospace,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            Icon(
                if (expanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                contentDescription = if (expanded) "Collapse" else "Expand",
                tint = Zinc400,
                modifier = Modifier.size(16.dp)
            )
        }

        AnimatedVisibility(visible = expanded) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(Zinc950)
                    .padding(horizontal = WbSpace.md, vertical = WbSpace.sm),
                verticalArrangement = Arrangement.spacedBy(WbSpace.xs)
            ) {
                tools.forEach { t ->
                    Text(
                        text = t.text.take(600),
                        color = Zinc200,
                        fontSize = WbType.Caption,
                        fontFamily = FontFamily.Monospace,
                        lineHeight = WbType.CaptionLine
                    )
                }
            }
        }
    }
}

private val NerdMonoFont = FontFamily(
    Font(R.font.nerd_mono_regular, FontWeight.Normal),
    Font(R.font.nerd_mono_bold, FontWeight.Bold)
)

@Composable
private fun NativeTerminalTab(
    api: WorkbenchApi,
    focusPtyId: String?,
    onConsumedFocus: () -> Unit,
    onToast: (String) -> Unit
) {
    val scope = rememberCoroutineScope()
    var sessions by remember { mutableStateOf<List<PtySessionInfo>>(emptyList()) }
    var activeSession by remember { mutableStateOf<PtySessionInfo?>(null) }
    var activeWs by remember { mutableStateOf<WebSocket?>(null) }
    val emulator = remember(api.baseUrl, activeSession?.id) { TerminalEmulator(initialCols = 54, initialRows = 28) }
    val dirty = remember(api.baseUrl, activeSession?.id) { AtomicBoolean(false) }
    var renderedScreen by remember(api.baseUrl, activeSession?.id) { mutableStateOf(AnnotatedString("")) }
    var renderSeq by remember(api.baseUrl, activeSession?.id) { mutableLongStateOf(0L) }
    var termCols by remember { mutableStateOf(54) }
    var termRows by remember { mutableStateOf(28) }
    var wsConnected by remember { mutableStateOf(false) }
    var cmdInput by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var confirmKill by remember { mutableStateOf(false) }

    fun loadSessions() {
        scope.launch {
            runCatching { api.listPtySessions() }
                .onSuccess { list ->
                    sessions = list
                    error = null
                    if (focusPtyId != null) {
                        list.firstOrNull { it.id == focusPtyId }?.let { activeSession = it }
                        onConsumedFocus()
                    } else if (activeSession == null || list.none { it.id == activeSession?.id }) {
                        activeSession = list.firstOrNull()
                    }
                }
                .onFailure { error = it.message }
            loading = false
        }
    }

    LaunchedEffect(api.baseUrl, focusPtyId) { loadSessions() }

    // Throttled 25fps screen renderer on Dispatchers.Default so fast PTY bursts never lag UI
    LaunchedEffect(api.baseUrl, activeSession?.id) {
        while (true) {
            if (dirty.compareAndSet(true, false)) {
                val snap = withContext(Dispatchers.Default) { emulator.renderAnnotatedString() }
                renderedScreen = snap
                renderSeq++
            }
            delay(40)
        }
    }

    // Sync resize to server PTY whenever viewport dimensions or WebSocket connection change
    LaunchedEffect(wsConnected, activeWs, termCols, termRows) {
        val ws = activeWs
        if (ws != null && wsConnected) {
            if (emulator.resize(termCols, termRows)) {
                dirty.set(true)
            }
            api.sendPtyWsResize(ws, termCols, termRows)
        }
    }

    DisposableEffect(api.baseUrl, activeSession?.id) {
        val sess = activeSession
        var ws: WebSocket? = null
        if (sess != null) {
            ws = api.openPtyWebSocket(
                sessionId = sess.id,
                onOutput = { chunk ->
                    emulator.feed(chunk)
                    dirty.set(true)
                },
                onStateChange = { connected ->
                    scope.launch { wsConnected = connected }
                }
            )
            activeWs = ws
        }
        onDispose {
            ws?.close(1000, "closed")
            if (activeWs == ws) activeWs = null
            wsConnected = false
        }
    }

    fun startSession(cmd: String) {
        scope.launch {
            runCatching { api.createPtySession(command = cmd) }
                .onSuccess { created ->
                    loadSessions()
                    activeSession = created
                    onToast("Started $cmd")
                }
                .onFailure { onToast(it.message ?: "Failed") }
        }
    }

    fun sendRawKey(seq: String) {
        val ws = activeWs
        if (ws != null && wsConnected) {
            api.sendPtyWsInput(ws, seq)
        } else {
            onToast("Terminal not connected")
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = WbSpace.md)
    ) {
        // Session chips + Quick launch (Shell / Claude / Agy / Qwen)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
            verticalAlignment = Alignment.CenterVertically
        ) {
            listOf("shell" to "+ Shell", "claude" to "+ Claude", "agy" to "+ Agy", "qwen" to "+ Qwen").forEach { (cmd, label) ->
                Box(
                    modifier = Modifier
                        .clip(CircleShape)
                        .background(Indigo600.copy(alpha = 0.2f))
                        .border(1.dp, Indigo500.copy(alpha = 0.5f), CircleShape)
                        .wbTapTarget()
                        .clickable(role = Role.Button) { startSession(cmd) }
                        .padding(horizontal = WbSpace.sm, vertical = WbSpace.sm)
                ) {
                    Text(label, color = Indigo400, fontSize = WbType.Caption, fontWeight = WbType.Strong)
                }
            }
            sessions.forEach { s ->
                FilterChipPill(
                    label = s.name?.takeIf { it.isNotBlank() } ?: s.command,
                    selected = s.id == activeSession?.id,
                    onClick = { activeSession = s }
                )
            }
            IconButton(onClick = { loadSessions() }, modifier = Modifier.size(48.dp)) {
                Icon(Icons.Default.Refresh, contentDescription = "Refresh", tint = Zinc400, modifier = Modifier.size(16.dp))
            }
        }

        if (error != null) {
            Spacer(modifier = Modifier.height(WbSpace.sm))
            ErrorBanner(error!!, onRetry = { loadSessions() })
        }

        Spacer(modifier = Modifier.height(WbSpace.sm))

        if (loading) {
            LoadingBox("Loading terminal sessions…")
        } else if (activeSession == null) {
            EmptyBox("No active terminal sessions", "Start one with + Shell, + Claude, + Agy or + Qwen above.", icon = Icons.Default.Terminal, actionLabel = "Start shell", onAction = { startSession("shell") })
        } else {
            val scrollState = rememberScrollState()
            LaunchedEffect(renderSeq) {
                scrollState.scrollTo(scrollState.maxValue)
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                    StatusPill(
                        text = if (wsConnected) "live" else "connecting",
                        color = if (wsConnected) Emerald400 else Amber400
                    )
                    Text(
                        text = activeSession?.cwd?.substringAfterLast('/').orEmpty(),
                        color = Zinc400,
                        fontSize = WbType.Caption,
                        fontFamily = FontFamily.Monospace,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        text = "${termCols}×${termRows}",
                        color = Zinc500,
                        fontSize = WbType.Caption,
                        fontFamily = FontFamily.Monospace
                    )
                }
                TextButton(onClick = { confirmKill = true }) {
                    Text("Kill", fontSize = WbType.Caption, color = Rose400)
                }
            }

            // Full-bleed dark VT100 terminal canvas with auto-sized cols × rows + 2D scroll
            val hScrollState = rememberScrollState()
            BoxWithConstraints(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .clip(WbRadius.Medium)
                    .background(TerminalBackground)
                    .border(1.dp, Zinc800, WbRadius.Medium)
                    .padding(WbSpace.sm)
            ) {
                // JetBrainsMono Nerd Font 12sp ≈ 7.2dp char advance (8.0 used as a safe cell), 16.6sp line height
                // Cell size is sp-based, so divide by the font scale to keep cols/rows matching what fits.
                val fontScale = LocalDensity.current.fontScale.coerceAtLeast(1f)
                val calcCols = ((maxWidth.value / (8.0f * fontScale)).toInt()).coerceIn(32, 140)
                val calcRows = ((maxHeight.value / (16.9f * fontScale)).toInt()).coerceIn(12, 80)
                LaunchedEffect(calcCols, calcRows) {
                    termCols = calcCols
                    termRows = calcRows
                }
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .verticalScroll(scrollState)
                        .horizontalScroll(hScrollState)
                ) {
                    Text(
                        text = if (renderedScreen.isEmpty()) {
                            AnnotatedString("Connected to ${activeSession?.command}. Type a command below…")
                        } else {
                            renderedScreen
                        },
                        color = TerminalForeground,
                        fontSize = WbType.Caption,
                        fontFamily = NerdMonoFont,
                        lineHeight = 16.6.sp,
                        softWrap = false
                    )
                }
            }

            Spacer(modifier = Modifier.height(WbSpace.sm))

            // Native terminal quick-key accessory bar
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
            ) {
                TerminalKeyChip("Ctrl+C", Rose400) {
                    scope.launch {
                        runCatching { api.interruptPty(activeSession!!.id) }
                            .onFailure { sendRawKey("\u0003") }
                    }
                }
                TerminalKeyChip("Esc") { sendRawKey("\u001B") }
                TerminalKeyChip("Tab") { sendRawKey("\t") }
                TerminalKeyChip("S-Tab") { sendRawKey("\u001B[Z") }
                TerminalKeyChip("↑") { sendRawKey("\u001B[A") }
                TerminalKeyChip("↓") { sendRawKey("\u001B[B") }
                TerminalKeyChip("←") { sendRawKey("\u001B[D") }
                TerminalKeyChip("→") { sendRawKey("\u001B[C") }
                TerminalKeyChip("Enter", Indigo400) { sendRawKey("\r") }
                TerminalKeyChip("1") { sendRawKey("1") }
                TerminalKeyChip("2") { sendRawKey("2") }
                TerminalKeyChip("3") { sendRawKey("3") }
                TerminalKeyChip("Clear") {
                    emulator.clearAll()
                    dirty.set(true)
                }
            }

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = WbSpace.sm),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
            ) {
                VoiceOutlinedTextField(
                    value = cmdInput,
                    onValueChange = { cmdInput = it },
                    placeholder = { Text("Command…", fontSize = WbType.Body) },
                    singleLine = true,
                    shape = WbRadius.Large,
                    modifier = Modifier.weight(1f)
                )
                FilledIconButton(
                    onClick = {
                        val sess = activeSession ?: return@FilledIconButton
                        val toSend = cmdInput
                        cmdInput = ""
                        val ws = activeWs
                        if (ws != null && wsConnected) {
                            api.sendPtyWsInput(ws, "$toSend\r")
                        } else if (toSend.isNotBlank()) {
                            scope.launch {
                                runCatching { api.sendPtyText(sess.id, toSend) }
                                    .onFailure { onToast(it.message ?: "Send failed") }
                            }
                        }
                    },
                    colors = IconButtonDefaults.filledIconButtonColors(
                        containerColor = Indigo600,
                        contentColor = OnAccent
                    )
                ) {
                    Icon(Icons.AutoMirrored.Filled.Send, contentDescription = "Send", modifier = Modifier.size(18.dp))
                }
            }
        }
    }

    if (confirmKill && activeSession != null) {
        AlertDialog(
            onDismissRequest = { confirmKill = false },
            containerColor = Zinc900,
            title = { Text("Kill terminal session?", color = Zinc100, fontSize = WbType.Heading, fontWeight = WbType.Strong) },
            text = { Text("This will terminate the active PTY process.", color = Zinc400, fontSize = WbType.Body) },
            confirmButton = {
                Button(
                    onClick = {
                        val id = activeSession!!.id
                        confirmKill = false
                        scope.launch {
                            runCatching { api.deletePtySession(id) }
                                .onSuccess { activeSession = null; loadSessions(); onToast("Session closed") }
                                .onFailure { onToast(it.message ?: "Kill failed") }
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = Rose400, contentColor = Zinc950)
                ) { Text("Kill") }
            },
            dismissButton = {
                TextButton(onClick = { confirmKill = false }) { Text("Cancel", color = Zinc400) }
            }
        )
    }
}

@Composable
private fun TerminalKeyChip(
    label: String,
    color: Color = Zinc200,
    onClick: () -> Unit
) {
    Box(
        modifier = Modifier
            .minimumInteractiveComponentSize()
            .clip(WbRadius.Small)
            .background(Zinc900)
            .border(1.dp, Zinc800, WbRadius.Small)
            .minimumInteractiveComponentSize()
            .clickable(role = androidx.compose.ui.semantics.Role.Button, onClick = onClick)
            .padding(horizontal = WbSpace.sm, vertical = WbSpace.xs)
    ) {
        Text(
            text = label,
            color = color,
            fontSize = WbType.Caption,
            fontFamily = FontFamily.Monospace,
            fontWeight = WbType.Regular
        )
    }
}
