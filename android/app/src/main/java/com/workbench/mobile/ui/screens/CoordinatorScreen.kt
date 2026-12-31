package com.workbench.mobile.ui.screens

import androidx.compose.material3.minimumInteractiveComponentSize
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
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Error
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.HourglassEmpty
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.LinkOff
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material.icons.filled.Terminal
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.workbench.mobile.CoordinatorLogic
import com.workbench.mobile.CoordinatorRole
import com.workbench.mobile.api.AgentInfo
import com.workbench.mobile.api.CoordinatorEvent
import com.workbench.mobile.api.CoordinatorIssue
import com.workbench.mobile.api.CoordinatorProxyView
import com.workbench.mobile.api.CoordinatorRunSummary
import com.workbench.mobile.api.CreateCoordinatorRequest
import com.workbench.mobile.api.CreateCoordinatorResponse
import com.workbench.mobile.api.ProjectRecord
import com.workbench.mobile.api.ProxyAttachment
import com.workbench.mobile.api.ProxyDecision
import com.workbench.mobile.api.WorkbenchApi
import com.workbench.mobile.ui.Amber400
import com.workbench.mobile.ui.Emerald400
import com.workbench.mobile.ui.EmptyBox
import com.workbench.mobile.ui.ErrorBanner
import com.workbench.mobile.ui.FilterChipPill
import com.workbench.mobile.ui.Indigo400
import com.workbench.mobile.ui.Indigo500
import com.workbench.mobile.ui.Indigo600
import com.workbench.mobile.ui.LoadingBox
import com.workbench.mobile.ui.MarkdownText
import com.workbench.mobile.ui.OnAccent
import com.workbench.mobile.ui.WbRadius
import com.workbench.mobile.ui.WbSpace
import com.workbench.mobile.ui.WbType
import com.workbench.mobile.ui.wbTapTarget
import com.workbench.mobile.ui.Rose400
import com.workbench.mobile.ui.Sky400
import com.workbench.mobile.ui.WbCard
import com.workbench.mobile.ui.Zinc100
import com.workbench.mobile.ui.Zinc200
import com.workbench.mobile.ui.Zinc400
import com.workbench.mobile.ui.Zinc500
import com.workbench.mobile.ui.Zinc700
import com.workbench.mobile.ui.Zinc800
import com.workbench.mobile.ui.Zinc900
import com.workbench.mobile.ui.Fuchsia400
import com.workbench.mobile.ui.Cyan400
import com.workbench.mobile.ui.Zinc950
import com.workbench.mobile.ui.wbTextFieldColors
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale


private val COORD_TERMINALS = listOf(
    "herdr" to "Herdr",
    "rex" to "Rex",
    "iterm" to "iTerm",
    "tmux" to "tmux",
    "wezterm" to "WezTerm",
    "auto" to "Auto"
)

private val TERMINAL_SECTIONS = setOf("done", "stopped")

private data class CoordSectionMeta(val key: String, val label: String, val color: Color)

private val COORD_SECTIONS get() = listOf(
    CoordSectionMeta("needs_you", "Needs you", Amber400),
    CoordSectionMeta("working", "Working (slot)", Emerald400),
    CoordSectionMeta("grinding", "Grinding (slot)", Fuchsia400),
    CoordSectionMeta("held", "Grind failed / stopped (slot held)", Amber400),
    CoordSectionMeta("merge", "Waiting for merge (pane open, no slot)", Cyan400),
    CoordSectionMeta("no_pane", "No pane (waiting for merge)", Zinc200),
    CoordSectionMeta("done", "Done", Emerald400),
    CoordSectionMeta("stopped", "Stopped", Rose400)
)

private fun fmtDur(secs: Long?): String {
    if (secs == null || secs < 0) return "-"
    if (secs < 60) return "${secs}s"
    val m = secs / 60
    if (m < 60) return "${m}m"
    val h = m / 60
    if (h < 24) return "${h}h ${m % 60}m"
    return "${h / 24}d ${h % 24}h"
}

private fun fmtRuntime(secs: Long): String {
    if (secs < 3600) {
        val m = secs / 60
        val s = secs % 60
        return if (m > 0) "${m}m ${s.toString().padStart(2, '0')}s" else "${s}s"
    }
    return fmtDur(secs)
}

private val CLOCK_FMT = DateTimeFormatter.ofPattern("MMM d, HH:mm:ss", Locale.getDefault())
private val TIME_ONLY_FMT = DateTimeFormatter.ofPattern("HH:mm:ss", Locale.getDefault())

private fun fmtEpochTimeOnly(epochSecs: Long): String = runCatching {
    Instant.ofEpochSecond(epochSecs).atZone(ZoneId.systemDefault()).format(TIME_ONLY_FMT)
}.getOrDefault(epochSecs.toString())

private fun fmtIsoWhen(iso: String?): String {
    if (iso.isNullOrBlank()) return "-"
    return runCatching {
        val normalized = if (iso.contains('T')) iso else iso.replace(' ', 'T') + "Z"
        Instant.parse(normalized).atZone(ZoneId.systemDefault()).format(CLOCK_FMT)
    }.getOrDefault(iso)
}

private fun fmtIsoAgo(iso: String?): String {
    if (iso.isNullOrBlank()) return ""
    return runCatching {
        val normalized = if (iso.contains('T')) iso else iso.replace(' ', 'T') + "Z"
        val s = (Instant.now().epochSecond - Instant.parse(normalized).epochSecond).coerceAtLeast(0)
        "${fmtDur(s)} ago"
    }.getOrDefault("")
}

private fun shortId(id: String): String = if (id.length > 8) id.take(8) else id

private fun issueNumberOf(ref: String?): String? {
    if (ref.isNullOrBlank()) return null
    val m = Regex("(\\d+)\\s*$").find(ref.trim())
    return m?.groupValues?.getOrNull(1)
}

private fun heldIssueNumbers(view: CoordinatorProxyView?): Set<String> {
    val held = mutableSetOf<String>()
    val seen = mutableSetOf<String>()
    for (d in view?.decisions.orEmpty()) {
        val n = issueNumberOf(d.issue) ?: continue
        if (!seen.add(n)) continue
        if (d.decision == "hold") held.add(n)
    }
    return held
}

private fun verdictLabel(v: String): String = when {
    v.startsWith("blocked:") -> "blocked by ${v.removePrefix("blocked:")}"
    v.startsWith("not-ready:") -> v.removePrefix("not-ready:")
    else -> v.replace(":", " ")
}

private fun checksTone(c: String?): Color = when (c) {
    "SUCCESS" -> Emerald400
    "FAILURE", "ERROR" -> Rose400
    "PENDING", "EXPECTED" -> Amber400
    else -> Zinc400
}

private fun eventColor(kind: String): Color = when (kind) {
    "ERROR", "MERGE_FAILED", "GRIND_FAILED", "STOPPED", "LOST" -> Rose400
    "QUESTION" -> Amber400
    "MERGED", "DONE", "FINISHED", "GRIND_DONE" -> Emerald400
    "PR_READY", "PR_FOUND" -> Cyan400
    "LAUNCHED", "PICKED" -> Indigo400
    "POLL_OK", "PULL_OK" -> Zinc500
    else -> Zinc200
}

private fun detectEpicPrefix(issues: List<CoordinatorIssue>): String {
    val titles = issues.mapNotNull { it.title?.takeIf { t -> t.isNotBlank() } }
    if (titles.size < 2) return ""
    val first = titles.first().substringBefore(":", "")
    if (first.isBlank()) return ""
    return if (titles.all { it.startsWith("$first:") }) first else ""
}

@Composable
internal fun CoordPill(
    text: String,
    color: Color = Zinc400,
    modifier: Modifier = Modifier
) {
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(999.dp))
            .background(color.copy(alpha = 0.14f))
            .border(1.dp, color.copy(alpha = 0.35f), RoundedCornerShape(999.dp))
            .padding(horizontal = WbSpace.sm, vertical = WbSpace.xxs)
    ) {
        Text(
            text = text,
            color = color,
            fontSize = WbType.Caption,
            fontWeight = WbType.Strong,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

// ============================================================================
// Coordinator List Tab
// ============================================================================

@Composable
fun CoordinatorsListTab(
    api: WorkbenchApi,
    onSelectCoord: (CoordinatorRunSummary) -> Unit,
    onToast: (String) -> Unit
) {
    val scope = rememberCoroutineScope()
    var runs by remember { mutableStateOf<List<CoordinatorRunSummary>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var filter by remember { mutableStateOf("all") } // all | live | paused | drained
    var search by remember { mutableStateOf("") }
    var showNewDialog by remember { mutableStateOf(false) }

    suspend fun fetchRuns() {
        runCatching { api.listCoordinatorRuns() }
            .onSuccess { runs = it; error = null }
            .onFailure { error = it.message }
        loading = false
    }

    LaunchedEffect(api.baseUrl) {
        while (true) {
            fetchRuns()
            delay(5000)
        }
    }

    val sortedRuns = remember(runs) {
        runs.sortedWith(
            compareByDescending<CoordinatorRunSummary> { it.isLive }
                .thenByDescending { it.id }
        )
    }

    val liveCount = remember(sortedRuns) { sortedRuns.count { it.isLive } }
    val pausedCount = remember(sortedRuns) { sortedRuns.count { !it.isLive && it.loopState == "paused" } }
    val drainedCount = remember(sortedRuns) { sortedRuns.count { !it.isLive && it.loopState != "paused" } }

    val filtered = remember(sortedRuns, filter, search) {
        val q = search.trim()
        sortedRuns.filter { r ->
            val matchesFilter = when (filter) {
                "live" -> r.isLive
                "paused" -> !r.isLive && r.loopState == "paused"
                "drained" -> !r.isLive && r.loopState != "paused"
                else -> true
            }
            val matchesSearch = q.isEmpty() ||
                r.repo.orEmpty().contains(q, ignoreCase = true) ||
                r.repoDir.contains(q, ignoreCase = true) ||
                r.id.contains(q, ignoreCase = true) ||
                r.config.source.orEmpty().contains(q, ignoreCase = true)
            matchesFilter && matchesSearch
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        // Search + New + Refresh
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = WbSpace.lg, vertical = WbSpace.xs),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
        ) {
            OutlinedTextField(
                value = search,
                onValueChange = { search = it },
                placeholder = { Text("Filter by repo, run ID, source…", fontSize = WbType.Caption, color = Zinc500) },
                leadingIcon = { Icon(Icons.Default.Search, contentDescription = null, tint = Zinc500, modifier = Modifier.size(16.dp)) },
                trailingIcon = if (search.isNotEmpty()) {
                    {
                        IconButton(onClick = { search = "" }, modifier = Modifier.size(48.dp)) {
                            Icon(Icons.Default.Close, contentDescription = "Clear search", tint = Zinc400, modifier = Modifier.size(15.dp))
                        }
                    }
                } else null,
                singleLine = true,
                colors = wbTextFieldColors(),
                shape = WbRadius.Small,
                modifier = Modifier.weight(1f)
            )
            Button(
                onClick = { showNewDialog = true },
                colors = ButtonDefaults.buttonColors(containerColor = Indigo600, contentColor = OnAccent),
                contentPadding = PaddingValues(horizontal = WbSpace.sm, vertical = WbSpace.xs),
                modifier = Modifier.heightIn(min = 48.dp)
            ) {
                Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(15.dp))
                Spacer(modifier = Modifier.width(WbSpace.xs))
                Text("New", fontSize = WbType.Caption)
            }
            IconButton(
                onClick = { scope.launch { loading = true; fetchRuns() } },
                modifier = Modifier.size(48.dp)
            ) {
                Icon(Icons.Default.Refresh, contentDescription = "Refresh coordinators", tint = Zinc400, modifier = Modifier.size(18.dp))
            }
        }

        // Filter Chips
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = WbSpace.lg, vertical = WbSpace.xs),
            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
        ) {
            FilterChipPill("All (${sortedRuns.size})", filter == "all") { filter = "all" }
            if (liveCount > 0) FilterChipPill("Live ($liveCount)", filter == "live") { filter = "live" }
            if (pausedCount > 0) FilterChipPill("Paused ($pausedCount)", filter == "paused") { filter = "paused" }
            if (drainedCount > 0) FilterChipPill("Drained ($drainedCount)", filter == "drained") { filter = "drained" }
        }

        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = WbSpace.lg),
            verticalArrangement = Arrangement.spacedBy(WbSpace.sm),
            contentPadding = PaddingValues(top = WbSpace.sm, bottom = WbSpace.xl)
        ) {
            if (error != null) item { ErrorBanner(error!!, onRetry = { scope.launch { loading = true; fetchRuns() } }) }
            if (loading && runs.isEmpty()) {
                item { LoadingBox("Loading coordinators…") }
            } else if (filtered.isEmpty()) {
                item {
                    if (runs.isEmpty()) {
                        EmptyBox(
                            title = "No coordinator runs yet",
                            subtitle = "Runs of coordinator-plus found on disk show up here.",
                            icon = Icons.Default.Terminal,
                            actionLabel = "New run",
                            onAction = { showNewDialog = true }
                        )
                    } else {
                        EmptyBox(
                            title = "No runs match this filter",
                            subtitle = "Try another filter or clear the search.",
                            icon = Icons.Default.Search,
                            actionLabel = if (search.isNotEmpty()) "Clear search" else null,
                            onAction = if (search.isNotEmpty()) ({ search = "" }) else null
                        )
                    }
                }
            } else {
                items(filtered, key = { "coord-${it.repoDir}-${it.id}" }) { coord ->
                    CoordinatorListCard(
                        coord = coord,
                        onClick = { onSelectCoord(coord) }
                    )
                }
            }
        }
    }

    if (showNewDialog) {
        NewCoordinatorDialog(
            api = api,
            onDismiss = { showNewDialog = false },
            onCreated = {
                onToast("Coordinator run created")
                scope.launch { fetchRuns() }
            }
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CoordinatorListCard(
    coord: CoordinatorRunSummary,
    onClick: () -> Unit
) {
    val needs = remember(coord.issues, coord.refines) {
        coord.issues.count { it.needsYou } + coord.refines.count { it.needsYou }
    }
    val working = remember(coord.issues) { coord.issues.count { it.holdsSlot } }
    val doneCount = remember(coord.issues) { coord.issues.count { it.section == "done" } }
    val issueDirs = remember(coord.issues) { coord.issues.map { "${it.tag}#${it.number}" }.toSet() }
    val queuedCount = remember(coord.queue, issueDirs) {
        coord.queue.count { it.verdict == "ok" && "${it.tag}#${it.number}" !in issueDirs }
    }
    val blockedCount = remember(coord.queue, issueDirs) {
        coord.queue.count { it.verdict != "ok" && "${it.tag}#${it.number}" !in issueDirs }
    }

    val accent = when {
        needs > 0 -> Amber400
        coord.isLive -> Emerald400
        coord.loopState == "paused" -> Amber400
        else -> Zinc700
    }
    val stateLabel = when {
        coord.isLive -> "● live"
        coord.loopState == "paused" -> "❚❚ paused"
        else -> "✓ drained"
    }
    val stateColor = when {
        coord.isLive -> Emerald400
        coord.loopState == "paused" -> Amber400
        else -> Zinc400
    }
    val maxSlots = coord.maxSlots ?: 0

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(IntrinsicSize.Min)
            .clip(WbRadius.Medium)
            .background(if (needs > 0) Amber400.copy(alpha = 0.05f) else Zinc900)
            .border(
                1.dp,
                if (needs > 0) Amber400.copy(alpha = 0.4f) else Zinc800,
                WbRadius.Medium
            )
            .clickable(role = Role.Button, onClick = onClick)
    ) {
        Box(
            modifier = Modifier
                .width(4.dp)
                .fillMaxHeight()
                .background(accent)
        )
        Column(
            modifier = Modifier
                .weight(1f)
                .padding(horizontal = WbSpace.md, vertical = WbSpace.md),
            verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = coord.repo.orEmpty().ifBlank { coord.repoDir },
                        color = Zinc100,
                        fontSize = WbType.Body,
                        fontWeight = WbType.Strong,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    if (coord.children.isNotEmpty()) {
                        Text(
                            text = "product · ${coord.children.joinToString(", ") { it.name }}",
                            color = Zinc400,
                            fontSize = WbType.Caption,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
                Spacer(modifier = Modifier.width(WbSpace.sm))
                CoordPill(stateLabel, stateColor)
            }

            // Slots & Run ID row
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
            ) {
                Text(
                    text = coord.id,
                    color = Zinc500,
                    fontSize = WbType.Caption,
                    fontFamily = FontFamily.Monospace
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(WbSpace.xs)
                ) {
                    val dotCount = maxOf(maxSlots, working).coerceAtMost(8)
                    repeat(dotCount) { idx ->
                        Box(
                            modifier = Modifier
                                .size(7.dp)
                                .clip(CircleShape)
                                .background(if (idx < working) Emerald400 else Zinc700)
                        )
                    }
                    Spacer(modifier = Modifier.width(WbSpace.xxs))
                    Text(
                        text = "$working/${if (maxSlots > 0) maxSlots else "?"} slots",
                        color = Zinc400,
                        fontSize = WbType.Caption,
                        fontFamily = FontFamily.Monospace
                    )
                }
            }

            // Metrics & Config Pills
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
                verticalArrangement = Arrangement.spacedBy(WbSpace.xs)
            ) {
                if (needs > 0) {
                    CoordPill("$needs need you", Amber400)
                }
                if (queuedCount > 0) {
                    CoordPill("$queuedCount queued", Indigo400)
                }
                if (blockedCount > 0) {
                    CoordPill("$blockedCount blocked", Zinc400)
                }
                if (doneCount > 0) {
                    CoordPill("$doneCount done", Emerald400)
                }
                if (coord.config.grind) {
                    CoordPill("grind ${coord.config.grindMode ?: "simple"}", Fuchsia400)
                }
                if (coord.config.autoMerge) {
                    CoordPill("auto-merge", Emerald400)
                }
                if (!coord.pullHeld.isNullOrBlank()) {
                    CoordPill("pull held", Rose400)
                }
            }
        }
    }
}

// ============================================================================
// Coordinator Detail Page
// ============================================================================

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun CoordinatorDetailView(
    api: WorkbenchApi,
    initialRun: CoordinatorRunSummary,
    onBack: () -> Unit,
    onOpenPty: (String) -> Unit,
    onToast: (String) -> Unit
) {
    BackHandler(onBack = onBack)

    val repoDir = initialRun.repoDir
    val runId = initialRun.id
    val scope = rememberCoroutineScope()
    var run by remember(repoDir, runId) { mutableStateOf<CoordinatorRunSummary?>(initialRun) }
    var proxyView by remember(repoDir, runId) { mutableStateOf<CoordinatorProxyView?>(null) }
    var loading by remember(repoDir, runId) { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var sessionError by remember { mutableStateOf<String?>(null) }

    // Timeline & collapsible sections state
    var issueFilter by remember { mutableStateOf("") }
    var showPolls by remember { mutableStateOf(false) }
    var showAllBlocked by remember { mutableStateOf(false) }
    var showAllEvents by remember { mutableStateOf(false) }

    // Controls state
    var ctrlBusy by remember { mutableStateOf(false) }
    var ctrlError by remember { mutableStateOf<String?>(null) }
    var ctrlInfo by remember { mutableStateOf<String?>(null) }
    var showPausePicker by remember { mutableStateOf(false) }
    var resumeTerminal by remember { mutableStateOf("herdr") }
    var terminalInitialized by remember { mutableStateOf(false) }

    // Agents, and the one card / banner / dialog action in flight
    var agents by remember { mutableStateOf(api.peekCache<List<AgentInfo>>("/api/agents") ?: CoordinatorLogic.FALLBACK_AGENTS) }
    var engines by remember { mutableStateOf<List<String>>(emptyList()) }
    var busyKey by remember(repoDir, runId) { mutableStateOf<String?>(null) }
    val actionErrors = remember(repoDir, runId) { mutableStateMapOf<String, String>() }
    var showSettings by remember(repoDir, runId) { mutableStateOf(false) }

    // Live server clock
    var clockOffset by remember { mutableLongStateOf(0L) }
    var nowSecs by remember { mutableLongStateOf(Instant.now().epochSecond) }

    suspend fun fetchAll() {
        runCatching { api.listCoordinatorRuns() }
            .onSuccess { list ->
                val found = list.firstOrNull { it.repoDir == repoDir && it.id == runId }
                if (found != null) {
                    run = found
                    if (!terminalInitialized) {
                        resumeTerminal = found.terminal?.takeIf { it.isNotBlank() } ?: "herdr"
                        terminalInitialized = true
                    }
                    if (found.now > 0) {
                        clockOffset = found.now - Instant.now().epochSecond
                        nowSecs = found.now
                    }
                    error = null
                } else if (run == null) {
                    error = "Coordinator run not found."
                }
            }
            .onFailure { error = it.message }

        runCatching { api.coordinatorProxy(repoDir, runId) }
            .onSuccess { proxyView = it }

        loading = false
    }

    LaunchedEffect(api.baseUrl, repoDir, runId) {
        while (true) {
            fetchAll()
            delay(5000)
        }
    }

    LaunchedEffect(api.baseUrl) {
        runCatching { api.listAgents() }.onSuccess { agents = it }
        runCatching { api.coordinatorDefaults() }.onSuccess { engines = it.engines }
    }

    LaunchedEffect(run?.isLive, clockOffset) {
        if (run?.isLive == true) {
            while (true) {
                nowSecs = Instant.now().epochSecond + clockOffset
                delay(1000)
            }
        }
    }

    fun openSession(sessionId: String) {
        sessionError = null
        scope.launch {
            runCatching { api.listPtySessions() }
                .onSuccess { sessions ->
                    if (sessions.any { it.id == sessionId }) {
                        onOpenPty(sessionId)
                    } else {
                        sessionError =
                            "Session $sessionId is not a live Herdr terminal (the run may use another terminal backend, or the pane closed)."
                    }
                }
                .onFailure {
                    sessionError = it.message ?: "Could not check live terminals"
                }
        }
    }

    fun pauseRun(mode: String) {
        showPausePicker = false
        scope.launch {
            ctrlBusy = true
            ctrlError = null
            ctrlInfo = null
            runCatching { api.pauseCoordinatorRun(repoDir, runId, mode) }
                .onSuccess { res ->
                    ctrlInfo = res.message?.trim()?.takeIf { it.isNotBlank() }
                    onToast(if (mode == "all") "Paused all sessions" else "Paused loop")
                    fetchAll()
                }
                .onFailure { ctrlError = it.message ?: "Pause failed" }
            ctrlBusy = false
        }
    }

    fun resumeRun() {
        scope.launch {
            ctrlBusy = true
            ctrlError = null
            ctrlInfo = null
            runCatching { api.resumeCoordinatorRun(repoDir, runId, resumeTerminal) }
                .onSuccess { res ->
                    ctrlInfo = res.message?.trim()?.takeIf { it.isNotBlank() }
                    onToast("Resumed coordinator")
                    fetchAll()
                }
                .onFailure { ctrlError = it.message ?: "Resume failed" }
            ctrlBusy = false
        }
    }

    fun controlsFor(key: String) = CoordControls(
        busy = busyKey != null,
        running = busyKey == key,
        error = actionErrors[key]
    ) { call, onOk ->
        if (busyKey != null) return@CoordControls
        busyKey = key
        actionErrors.remove(key)
        scope.launch {
            runCatching { call() }
                .onSuccess { res ->
                    res.message?.trim()?.takeIf { it.isNotBlank() }?.let(onToast)
                    onOk()
                }
                .onFailure { actionErrors[key] = it.message ?: "Request failed" }
            // Also after a failure: a settings change can be applied in part.
            fetchAll()
            busyKey = null
        }
    }

    val currentRun = run

    Column(modifier = Modifier.fillMaxSize()) {
        // Top App Bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(Zinc950)
                .padding(horizontal = WbSpace.sm, vertical = WbSpace.sm),
            verticalAlignment = Alignment.CenterVertically
        ) {
            IconButton(onClick = onBack, modifier = Modifier.size(48.dp)) {
                Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = Zinc200)
            }
            Column(modifier = Modifier.weight(1f).padding(horizontal = WbSpace.xs)) {
                Text(
                    text = currentRun?.repo.orEmpty().ifBlank { repoDir },
                    color = Zinc100,
                    fontSize = WbType.Body,
                    fontWeight = WbType.Strong,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.semantics { heading() }
                )
                Text(
                    text = "Run $runId",
                    color = Zinc500,
                    fontSize = WbType.Caption,
                    fontFamily = FontFamily.Monospace
                )
            }
            IconButton(
                onClick = { scope.launch { fetchAll() } },
                modifier = Modifier.size(48.dp)
            ) {
                Icon(Icons.Default.Refresh, contentDescription = "Refresh run", tint = Zinc400, modifier = Modifier.size(18.dp))
            }
        }
        HorizontalDivider(color = Zinc800)

        if (loading && currentRun == null) {
            LoadingBox("Loading coordinator run…")
            return
        }
        if (currentRun == null) {
            Box(modifier = Modifier.padding(WbSpace.lg)) {
                ErrorBanner(error ?: "Coordinator run not found.", onRetry = { scope.launch { loading = true; fetchAll() } })
            }
            return
        }

        val heldNumbers = remember(proxyView) { heldIssueNumbers(proxyView) }
        val isHeld: (CoordinatorIssue) -> Boolean = { i -> i.number in heldNumbers }
        val effectiveNow = if (currentRun.isLive) nowSecs else (currentRun.now.takeIf { it > 0 } ?: nowSecs)

        val issueDirs = remember(currentRun.issues) {
            currentRun.issues.map { "${it.tag}#${it.number}" }.toSet()
        }
        val queued = remember(currentRun.queue, issueDirs) {
            currentRun.queue.filter { it.verdict == "ok" && "${it.tag}#${it.number}" !in issueDirs }
        }
        val blocked = remember(currentRun.queue, issueDirs) {
            currentRun.queue.filter { it.verdict != "ok" && "${it.tag}#${it.number}" !in issueDirs }
        }
        val usedSlots = remember(currentRun.issues) { currentRun.issues.count { it.holdsSlot } }
        val refines = remember(currentRun.refines) { CoordinatorLogic.activeRefines(currentRun.refines) }
        val needsCount = remember(currentRun.issues, currentRun.refines, heldNumbers) {
            currentRun.issues.count { it.needsYou || it.number in heldNumbers } +
                currentRun.refines.count { it.needsYou }
        }
        val doneCount = remember(currentRun.issues) { currentRun.issues.count { it.section == "done" } }
        val maxSlots = currentRun.maxSlots ?: 0
        val epicPrefix = remember(currentRun.issues) { detectEpicPrefix(currentRun.issues) }

        val eventIssueKeys = remember(currentRun.events) {
            currentRun.events.mapNotNull { e -> e.issue?.takeIf { it.isNotBlank() }?.let { "${e.tag}#$it" } }.distinct()
        }
        val filteredEvents = remember(currentRun.events, showPolls, issueFilter) {
            currentRun.events
                .asSequence()
                .filter { showPolls || (it.kind != "POLL_OK" && it.kind != "PULL_OK") }
                .filter { issueFilter.isBlank() || "${it.tag}#${it.issue}" == issueFilter }
                .toList()
                .takeLast(80)
                .reversed()
        }

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(WbSpace.lg),
            verticalArrangement = Arrangement.spacedBy(WbSpace.md)
        ) {
            if (error != null) {
                item(key = "err") { ErrorBanner(error!!, onRetry = { scope.launch { fetchAll() } }) }
            }
            if (sessionError != null) {
                item(key = "sess-err") {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(WbRadius.Small)
                            .background(Rose400.copy(alpha = 0.12f))
                            .border(1.dp, Rose400.copy(alpha = 0.35f), WbRadius.Small)
                            .padding(horizontal = WbSpace.sm, vertical = WbSpace.sm),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(sessionError!!, color = Rose400, fontSize = WbType.Caption, modifier = Modifier.weight(1f))
                        IconButton(onClick = { sessionError = null }, modifier = Modifier.size(48.dp)) {
                            Icon(Icons.Default.Close, contentDescription = "Dismiss", tint = Rose400, modifier = Modifier.size(14.dp))
                        }
                    }
                }
            }

            // 1. Header Card
            item(key = "header") {
                WbCard {
                    Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                        // Title + Live badge
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.Top
                        ) {
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(WbSpace.xxs)) {
                                Text(
                                    text = currentRun.repo.orEmpty().ifBlank { currentRun.repoDir },
                                    color = Zinc100,
                                    fontSize = WbType.Heading,
                                    fontWeight = WbType.Strong
                                )
                                if (currentRun.children.isNotEmpty()) {
                                    Text(
                                        text = "product run · ${currentRun.children.joinToString(", ") { it.name }}",
                                        color = Zinc400,
                                        fontSize = WbType.Caption
                                    )
                                }
                                Text(
                                    text = buildString {
                                        append("Run ${currentRun.id} · started ${currentRun.started ?: "-"}")
                                        if (!currentRun.launchPath.isNullOrBlank()) append(" · ${currentRun.launchPath}")
                                    },
                                    color = Zinc500,
                                    fontSize = WbType.Caption,
                                    fontFamily = FontFamily.Monospace
                                )
                                if (epicPrefix.isNotBlank()) {
                                    Text("Epic: $epicPrefix", color = Zinc200, fontSize = WbType.Caption)
                                }
                            }
                            Spacer(modifier = Modifier.width(WbSpace.sm))
                            CoordPill(
                                text = when {
                                    currentRun.isLive -> "● live (PID ${currentRun.loopPid ?: "?"})"
                                    currentRun.loopState == "drained" -> "✓ drained"
                                    else -> "❚❚ paused"
                                },
                                color = when {
                                    currentRun.isLive -> Emerald400
                                    currentRun.loopState == "drained" -> Zinc400
                                    else -> Amber400
                                }
                            )
                        }

                        // Pause / Resume Controls
                        if (currentRun.isLive) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.End
                            ) {
                                OutlinedButton(
                                    onClick = { showPausePicker = true },
                                    enabled = !ctrlBusy,
                                    colors = ButtonDefaults.outlinedButtonColors(contentColor = Amber400),
                                    contentPadding = PaddingValues(horizontal = WbSpace.md, vertical = WbSpace.sm),
                                    modifier = Modifier.heightIn(min = 48.dp)
                                ) {
                                    if (ctrlBusy) {
                                        CircularProgressIndicator(modifier = Modifier.size(13.dp), strokeWidth = 1.5.dp, color = Amber400)
                                    } else {
                                        Icon(Icons.Default.Pause, contentDescription = null, modifier = Modifier.size(14.dp))
                                    }
                                    Spacer(modifier = Modifier.width(WbSpace.xs))
                                    Text("Pause", fontSize = WbType.Caption)
                                }
                            }
                        } else {
                            Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                                Row(
                                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                                    horizontalArrangement = Arrangement.spacedBy(WbSpace.xs),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Text("Terminal:", color = Zinc500, fontSize = WbType.Caption)
                                    COORD_TERMINALS.forEach { (value, label) ->
                                        FilterChipPill(label, resumeTerminal == value) { resumeTerminal = value }
                                    }
                                }
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.End
                                ) {
                                    Button(
                                        onClick = { resumeRun() },
                                        enabled = !ctrlBusy,
                                        colors = ButtonDefaults.buttonColors(containerColor = Indigo600, contentColor = OnAccent),
                                        contentPadding = PaddingValues(horizontal = WbSpace.md, vertical = WbSpace.sm),
                                        modifier = Modifier.heightIn(min = 48.dp)
                                    ) {
                                        if (ctrlBusy) {
                                            CircularProgressIndicator(modifier = Modifier.size(13.dp), strokeWidth = 1.5.dp, color = OnAccent)
                                        } else {
                                            Icon(Icons.Default.PlayArrow, contentDescription = null, modifier = Modifier.size(15.dp))
                                        }
                                        Spacer(modifier = Modifier.width(WbSpace.xs))
                                        Text("Resume", fontSize = WbType.Caption, fontWeight = WbType.Strong)
                                    }
                                }
                            }
                        }

                        if (!ctrlError.isNullOrBlank()) {
                            Text(ctrlError!!, color = Rose400, fontSize = WbType.Caption)
                        } else if (!ctrlInfo.isNullOrBlank()) {
                            Text(ctrlInfo!!, color = Zinc400, fontSize = WbType.Caption)
                        }

                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                            OutlinedButton(
                                onClick = { actionErrors.remove("settings"); showSettings = true },
                                modifier = Modifier.heightIn(min = 48.dp)
                            ) {
                                Icon(Icons.Default.Settings, contentDescription = null, modifier = Modifier.size(14.dp))
                                Spacer(modifier = Modifier.width(WbSpace.xs))
                                Text("Run settings", fontSize = WbType.Caption)
                            }
                        }

                        // Coordinator Session strip
                        currentRun.coordinatorSession?.let { cs ->
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                            ) {
                                CoordPill(
                                    text = "Coordinator session · ${if (cs.alive) "live" else "gone"}",
                                    color = if (cs.alive) Emerald400 else Zinc400
                                )
                                if (cs.alive && !cs.ptyId.isNullOrBlank()) {
                                    OutlinedButton(
                                        onClick = { openSession(cs.ptyId) },
                                        contentPadding = PaddingValues(horizontal = WbSpace.sm, vertical = WbSpace.xs),
                                        modifier = Modifier.heightIn(min = 48.dp)
                                    ) {
                                        Icon(Icons.Default.Terminal, contentDescription = null, modifier = Modifier.size(13.dp))
                                        Spacer(modifier = Modifier.width(WbSpace.xs))
                                        Text("Open terminal", fontSize = WbType.Caption)
                                    }
                                }
                            }
                        }

                        // Slots + Poll Stats
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
                            verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(WbSpace.xs)
                            ) {
                                Text("Slots", color = Zinc400, fontSize = WbType.Caption)
                                val dotCount = maxOf(maxSlots, usedSlots).coerceAtMost(8)
                                repeat(dotCount) { idx ->
                                    Box(
                                        modifier = Modifier
                                            .size(8.dp)
                                            .clip(CircleShape)
                                            .background(if (idx < usedSlots) Emerald400 else Zinc700)
                                    )
                                }
                                Text(
                                    text = "$usedSlots/${if (maxSlots > 0) maxSlots else "?"}",
                                    color = Zinc200,
                                    fontSize = WbType.Caption,
                                    fontFamily = FontFamily.Monospace
                                )
                            }

                            val poll = currentRun.poll
                            if (poll.last != null) {
                                val pollAge = (effectiveNow - poll.last).coerceAtLeast(0)
                                val nextIn = poll.every?.let { (it - (effectiveNow - poll.last)).coerceAtLeast(0) }
                                val ok = poll.result == "ok"
                                Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.xs)) {
                                    Text("poll #${poll.calls ?: 0}", color = Zinc400, fontSize = WbType.Caption, fontFamily = FontFamily.Monospace)
                                    Text(
                                        if (ok) "ok" else "FAILED",
                                        color = if (ok) Emerald400 else Rose400,
                                        fontSize = WbType.Caption,
                                        fontFamily = FontFamily.Monospace,
                                        fontWeight = WbType.Strong
                                    )
                                    Text(
                                        buildString {
                                            append("· ${fmtDur(pollAge)} ago")
                                            if (currentRun.isLive && nextIn != null) append(" · next in ${fmtDur(nextIn)}")
                                        },
                                        color = Zinc400,
                                        fontSize = WbType.Caption,
                                        fontFamily = FontFamily.Monospace
                                    )
                                }
                            } else {
                                Text("waiting for the first poll", color = Zinc500, fontSize = WbType.Caption, fontFamily = FontFamily.Monospace)
                            }
                        }

                        // Config Pills
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
                            verticalArrangement = Arrangement.spacedBy(WbSpace.xs)
                        ) {
                            CoordPill(
                                text = if (currentRun.config.autoMerge)
                                    "merge on (gate ${currentRun.config.mergeGate ?: "both"})"
                                else "merge off",
                                color = if (currentRun.config.autoMerge) Emerald400 else Zinc400
                            )
                            CoordPill(
                                text = if (currentRun.config.grind)
                                    "grind on (${currentRun.config.grindMode ?: "simple"})"
                                else "grind off",
                                color = if (currentRun.config.grind) Fuchsia400 else Zinc400
                            )
                            if (currentRun.config.pushQueue) {
                                CoordPill(
                                    text = "push queue${if (currentRun.config.roundRobin) " · round-robin" else ""}",
                                    color = Zinc400
                                )
                            }
                            if (currentRun.config.refine) CoordPill("refine on", Sky400)
                            CoordPill(CoordinatorLogic.agentLabel(currentRun.config.parentEngine, agents), Zinc400)
                            if (!currentRun.config.implementSkill.isNullOrBlank()) {
                                CoordPill("/${currentRun.config.implementSkill}", Indigo400)
                            }
                        }

                        // Summary counters & source
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
                            verticalArrangement = Arrangement.spacedBy(WbSpace.xs)
                        ) {
                            Text(
                                text = "$needsCount need you",
                                color = if (needsCount > 0) Amber400 else Zinc400,
                                fontSize = WbType.Caption,
                                fontWeight = if (needsCount > 0) WbType.Strong else WbType.Regular
                            )
                            Text("·", color = Zinc700, fontSize = WbType.Caption)
                            Text("${queued.size} queued", color = Zinc400, fontSize = WbType.Caption)
                            Text("·", color = Zinc700, fontSize = WbType.Caption)
                            Text("${blocked.size} blocked", color = Zinc400, fontSize = WbType.Caption)
                            Text("·", color = Zinc700, fontSize = WbType.Caption)
                            Text("$doneCount done", color = Zinc400, fontSize = WbType.Caption)
                            if (!currentRun.config.source.isNullOrBlank()) {
                                Text("·", color = Zinc700, fontSize = WbType.Caption)
                                Text(
                                    text = "source ${currentRun.config.source}",
                                    color = Zinc500,
                                    fontSize = WbType.Caption,
                                    fontFamily = FontFamily.Monospace
                                )
                            }
                        }

                        if (!currentRun.pullHeld.isNullOrBlank()) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(WbRadius.Small)
                                    .background(Rose400.copy(alpha = 0.12f))
                                    .border(1.dp, Rose400.copy(alpha = 0.35f), WbRadius.Small)
                                    .padding(horizontal = WbSpace.sm, vertical = WbSpace.sm),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                            ) {
                                Icon(Icons.Default.Lock, contentDescription = null, tint = Rose400, modifier = Modifier.size(14.dp))
                                Text(
                                    text = "Launches held: git pull failed · ${currentRun.pullHeld}",
                                    color = Rose400,
                                    fontSize = WbType.Caption
                                )
                            }
                        }
                    }
                }
            }

            items(
                CoordinatorLogic.blockedBanners(currentRun.blockedAgents),
                key = { "blocked-agent-${it.agent}" }
            ) { blockedAgent ->
                BlockedAgentBanner(
                    api = api,
                    run = currentRun,
                    blocked = blockedAgent,
                    agents = agents,
                    engines = engines,
                    controls = controlsFor("agent-${blockedAgent.agent}")
                )
            }

            // 2. Proxy Owner Panel
            item(key = "proxy") {
                CoordinatorProxyPanel(
                    api = api,
                    repoDir = repoDir,
                    runId = runId,
                    view = proxyView,
                    onOpenPty = { openSession(it) },
                    onChanged = { scope.launch { fetchAll() } },
                    onToast = onToast
                )
            }

            // 3. Issue Sections in exact web order
            COORD_SECTIONS.forEach { sec ->
                val list = currentRun.issues
                    .filter { i ->
                        if (sec.key == "needs_you") i.section == "needs_you" || isHeld(i)
                        else i.section == sec.key && !isHeld(i)
                    }
                    .let { items ->
                        if (sec.key == "done") items.sortedByDescending { it.ended ?: 0L } else items
                    }

                if (list.isNotEmpty()) {
                    item(key = "sec-hdr-${sec.key}") {
                        Text(
                            text = "${sec.label} (${list.size})",
                            color = sec.color,
                            fontSize = WbType.Body,
                            fontWeight = WbType.Strong,
                            modifier = Modifier.semantics { heading() }
                        )
                    }
                    items(list, key = { "iss-${sec.key}-${it.tag}#${it.number}" }) { issue ->
                        CoordinatorIssueCard(
                            api = api,
                            issue = issue,
                            run = currentRun,
                            agents = agents,
                            controls = controlsFor("issue-${issue.tag}#${issue.number}"),
                            nowSecs = effectiveNow,
                            held = isHeld(issue),
                            onOpenSession = { sid -> openSession(sid) }
                        )
                    }
                }
            }

            if (refines.isNotEmpty()) {
                item(key = "refine-hdr") {
                    Text(
                        text = "Refining (${refines.size})",
                        color = Sky400,
                        fontSize = WbType.Body,
                        fontWeight = WbType.Strong,
                        modifier = Modifier.semantics { heading() }
                    )
                }
                items(refines, key = { "refine-${it.tag}#${it.number}" }) { refine ->
                    CoordinatorRefineCard(
                        api = api,
                        refine = refine,
                        run = currentRun,
                        agents = agents,
                        controls = controlsFor("refine-${refine.tag}#${refine.number}"),
                        onOpenSession = { sid -> openSession(sid) }
                    )
                }
            }

            // 4. Queued Section
            if (queued.isNotEmpty() || currentRun.relaunch.isNotEmpty()) {
                item(key = "queued-hdr") {
                    Text(
                        text = "Queued (${queued.size + currentRun.relaunch.size})",
                        color = Indigo400,
                        fontSize = WbType.Body,
                        fontWeight = WbType.Strong,
                            modifier = Modifier.semantics { heading() }
                        )
                }
                item(key = "queued-card") {
                    WbCard {
                        Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                            currentRun.relaunch.forEachIndexed { idx, n ->
                                if (idx > 0) HorizontalDivider(color = Zinc800)
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                                ) {
                                    Text("#$n", color = Cyan400, fontSize = WbType.Caption, fontFamily = FontFamily.Monospace, fontWeight = WbType.Strong)
                                    Text("(relaunch)", color = Zinc500, fontSize = WbType.Caption)
                                }
                            }
                            queued.forEachIndexed { idx, q ->
                                if (idx > 0 || currentRun.relaunch.isNotEmpty()) HorizontalDivider(color = Zinc800)
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                                ) {
                                    Text(
                                        "${q.tag}#${q.number}",
                                        color = Zinc200,
                                        fontSize = WbType.Caption,
                                        fontFamily = FontFamily.Monospace,
                                        fontWeight = WbType.Strong
                                    )
                                    Text(
                                        q.title,
                                        color = Zinc400,
                                        fontSize = WbType.Caption,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f)
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // 5. Blocked / Not Ready Section
            if (blocked.isNotEmpty()) {
                val visibleBlocked = if (showAllBlocked) blocked else blocked.take(6)
                item(key = "blocked-hdr") {
                    Text(
                        text = "Blocked / not ready (${blocked.size})",
                        color = Zinc400,
                        fontSize = WbType.Body,
                        fontWeight = WbType.Strong,
                            modifier = Modifier.semantics { heading() }
                        )
                }
                item(key = "blocked-card") {
                    WbCard {
                        Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                            visibleBlocked.forEachIndexed { idx, q ->
                                if (idx > 0) HorizontalDivider(color = Zinc800)
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                                ) {
                                    Text(
                                        "${q.tag}#${q.number}",
                                        color = Zinc200,
                                        fontSize = WbType.Caption,
                                        fontFamily = FontFamily.Monospace
                                    )
                                    Text(
                                        q.title,
                                        color = Zinc400,
                                        fontSize = WbType.Caption,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f)
                                    )
                                    CoordPill(
                                        text = verdictLabel(q.verdict),
                                        color = if (q.verdict.startsWith("blocked")) Amber400 else Zinc400
                                    )
                                }
                            }
                            if (blocked.size > 6) {
                                HorizontalDivider(color = Zinc800)
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .minimumInteractiveComponentSize()
                                        .clickable(role = Role.Button) { showAllBlocked = !showAllBlocked }
                                        .padding(vertical = WbSpace.xxs),
                                    horizontalArrangement = Arrangement.Center,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Text(
                                        text = if (showAllBlocked) "Show fewer" else "Show all ${blocked.size} blocked",
                                        color = Indigo400,
                                        fontSize = WbType.Caption,
                                        fontWeight = WbType.Strong
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // 6. Push Queue Section
            currentRun.push?.let { push ->
                item(key = "push-hdr") {
                    Text(
                        text = "Push queue (${if (currentRun.config.roundRobin) "round-robin" else "arrival order"})",
                        color = Zinc400,
                        fontSize = WbType.Body,
                        fontWeight = WbType.Strong,
                            modifier = Modifier.semantics { heading() }
                        )
                }
                item(key = "push-card") {
                    WbCard {
                        Column(verticalArrangement = Arrangement.spacedBy(WbSpace.xs)) {
                            val pushingText = if (!push.ownerIssue.isNullOrBlank()) {
                                buildString {
                                    append("#${push.ownerIssue}")
                                    if (!push.ownerOtherRun.isNullOrBlank()) append(" (another run)")
                                    if (push.ownerSince != null) append(" for ${fmtDur(effectiveNow - push.ownerSince)}")
                                }
                            } else "nobody"
                            Text("pushing $pushingText", color = Zinc200, fontSize = WbType.Caption, fontFamily = FontFamily.Monospace)

                            val waitingText = if (push.waiting.isNotEmpty()) {
                                push.waiting.joinToString(" · ") { arr ->
                                    val n = arr.getOrNull(0)?.jsonPrimitive?.contentOrNull.orEmpty()
                                    val t = arr.getOrNull(1)?.jsonPrimitive?.longOrNull
                                    if (t != null) "#$n ${fmtDur(effectiveNow - t)}" else "#$n"
                                }
                            } else "none"
                            Text("waiting $waitingText", color = Zinc400, fontSize = WbType.Caption, fontFamily = FontFamily.Monospace)

                            if (push.recent.isNotEmpty()) {
                                val recentText = push.recent.joinToString(" · ") { arr ->
                                    val t = arr.getOrNull(0)?.jsonPrimitive?.longOrNull
                                    val n = arr.getOrNull(1)?.jsonPrimitive?.contentOrNull.orEmpty()
                                    val r = arr.getOrNull(2)?.jsonPrimitive?.contentOrNull.orEmpty()
                                    "${if (t != null) fmtEpochTimeOnly(t) else ""} #$n $r".trim()
                                }
                                Text("last $recentText", color = Zinc500, fontSize = WbType.Caption, fontFamily = FontFamily.Monospace)
                            }
                        }
                    }
                }
            }

            // 7. Timeline Section (flat in LazyColumn — no nested verticalScroll fight)
            item(key = "timeline-hdr") {
                Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = "Timeline (${filteredEvents.size})",
                            color = Zinc400,
                            fontSize = WbType.Body,
                            fontWeight = WbType.Strong,
                            modifier = Modifier.semantics { heading() }
                        )
                        FilterChipPill("Show polls", showPolls) { showPolls = !showPolls }
                    }
                    if (eventIssueKeys.isNotEmpty()) {
                        Row(
                            modifier = Modifier.horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                        ) {
                            FilterChipPill("All issues", issueFilter.isBlank()) { issueFilter = "" }
                            eventIssueKeys.forEach { k ->
                                FilterChipPill(k, issueFilter == k) { issueFilter = k }
                            }
                        }
                    }
                }
            }
            item(key = "timeline-box") {
                val visibleEvents = if (showAllEvents) filteredEvents else filteredEvents.take(20)
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(WbRadius.Medium)
                        .background(Zinc950)
                        .border(1.dp, Zinc800, WbRadius.Medium)
                        .padding(WbSpace.sm),
                    verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
                ) {
                    if (visibleEvents.isEmpty()) {
                        EmptyBox(
                            title = "No events yet",
                            subtitle = "Timeline entries appear as the run picks, launches and merges issues.",
                            icon = Icons.Default.Schedule
                        )
                    } else {
                        visibleEvents.forEach { ev ->
                            CoordinatorEventRow(ev)
                        }
                        if (filteredEvents.size > 20) {
                            HorizontalDivider(color = Zinc800)
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .minimumInteractiveComponentSize()
                                    .clickable(role = Role.Button) { showAllEvents = !showAllEvents }
                                    .padding(vertical = WbSpace.xs),
                                horizontalArrangement = Arrangement.Center
                            ) {
                                Text(
                                    text = if (showAllEvents) "Show fewer events" else "Show all ${filteredEvents.size} events",
                                    color = Indigo400,
                                    fontSize = WbType.Caption,
                                    fontWeight = WbType.Strong
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    val settingsRun = run
    if (showSettings && settingsRun != null) {
        RunSettingsDialog(
            api = api,
            run = settingsRun,
            agents = agents,
            engines = engines,
            controls = controlsFor("settings"),
            onDismiss = { showSettings = false }
        )
    }

    if (showPausePicker) {
        PauseModeDialog(
            onPick = { mode -> pauseRun(mode) },
            onDismiss = { showPausePicker = false }
        )
    }
}

@Composable
private fun CoordinatorEventRow(ev: CoordinatorEvent) {
    val timeStr = if (ev.time.length > 11) ev.time.substring(11) else ev.time
    Column(verticalArrangement = Arrangement.spacedBy(WbSpace.xxs)) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(timeStr, color = Zinc500, fontSize = WbType.Caption, fontFamily = FontFamily.Monospace)
            Text(
                ev.kind,
                color = eventColor(ev.kind),
                fontSize = WbType.Caption,
                fontFamily = FontFamily.Monospace,
                fontWeight = WbType.Strong
            )
            if (!ev.issue.isNullOrBlank()) {
                Text("${ev.tag}#${ev.issue}", color = Zinc400, fontSize = WbType.Caption, fontFamily = FontFamily.Monospace)
            }
        }
        if (ev.message.isNotBlank()) {
            Text(
                text = ev.message,
                color = Zinc400,
                fontSize = WbType.Caption,
                fontFamily = FontFamily.Monospace,
                lineHeight = WbType.CaptionLine
            )
        }
    }
}

// ============================================================================
// Issue Card
// ============================================================================

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CoordinatorIssueCard(
    api: WorkbenchApi,
    issue: CoordinatorIssue,
    run: CoordinatorRunSummary,
    agents: List<AgentInfo>,
    controls: CoordControls,
    nowSecs: Long,
    held: Boolean,
    onOpenSession: (String) -> Unit
) {
    val context = LocalContext.current
    val repo = issue.repo ?: run.repo
    val ref = "${issue.tag}#${issue.number}"
    val pr = issue.prInfo
    val g = issue.grind
    val liveSession = issue.section !in setOf("done", "stopped", "no_pane")
    val msg = if (issue.section == "grinding" || issue.status == "grind_hold") g?.lastMessage else issue.lastMessage
    val isDone = issue.section == "done"
    var msgOpen by remember(issue.tag, issue.number) { mutableStateOf(false) }

    val runtime: Pair<Long, Boolean>? = remember(issue.started, issue.ended, issue.section, nowSecs) {
        val started = issue.started ?: return@remember null
        val terminal = issue.section in TERMINAL_SECTIONS
        if (terminal && issue.ended == null) return@remember null
        val end = issue.ended ?: nowSecs
        Pair((end - started).coerceAtLeast(0), !terminal && issue.ended == null)
    }

    val highlight = issue.needsYou || held

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(WbRadius.Medium)
            .background(if (highlight) Amber400.copy(alpha = 0.06f) else Zinc900)
            .border(
                1.dp,
                if (highlight) Amber400.copy(alpha = 0.4f) else Zinc800,
                WbRadius.Medium
            )
            .padding(WbSpace.md),
        verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
    ) {
        // Header row: icon + ref/title + Open session button
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
        ) {
            IssueSectionIcon(issue)
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(WbSpace.xs)) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
                    verticalAlignment = Alignment.Top
                ) {
                    Text(
                        text = ref,
                        color = if (!repo.isNullOrBlank()) Indigo400 else Zinc200,
                        fontSize = WbType.Caption,
                        fontWeight = WbType.Strong,
                        fontFamily = FontFamily.Monospace,
                        textDecoration = if (!repo.isNullOrBlank()) TextDecoration.Underline else TextDecoration.None,
                        modifier = if (!repo.isNullOrBlank()) {
                            Modifier.wbTapTarget().clickable(role = Role.Button) {
                                runCatching {
                                    context.startActivity(
                                        Intent(Intent.ACTION_VIEW, Uri.parse("https://github.com/$repo/issues/${issue.number}"))
                                    )
                                }
                            }
                        } else Modifier
                    )
                    if (!issue.title.isNullOrBlank()) {
                        Text(
                            text = issue.title,
                            color = Zinc100,
                            fontSize = WbType.Body,
                            modifier = Modifier.weight(1f)
                        )
                    }
                }

                // Stage bar + runtime + status pills
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(WbSpace.xs),
                    verticalArrangement = Arrangement.spacedBy(WbSpace.xs)
                ) {
                    StageBar(issue.stage)
                    runtime?.let { (secs, running) ->
                        CoordPill(
                            text = "⏱ ${fmtRuntime(secs)}",
                            color = if (running) Indigo400 else Zinc400
                        )
                    }
                    if (held) CoordPill("held by proxy", Amber400)
                    CoordPill(issue.status ?: "?", Zinc400)
                    CoordinatorLogic.issueAgent(issue, run.config.parentEngine)?.let {
                        CoordPill(CoordinatorLogic.agentLabel(it, agents), Indigo400)
                    }
                    if (issue.agentBlocked) CoordPill("agent blocked", Rose400)
                    if (!issue.state.isNullOrBlank() && issue.state != "ended") {
                        val stColor = when (issue.state) {
                            "waiting" -> Amber400
                            "busy" -> Emerald400
                            else -> Zinc400
                        }
                        val stLabel = if (issue.state == "idle" && issue.stateAgeSecs != null)
                            "idle ${fmtDur(issue.stateAgeSecs)}"
                        else issue.state
                        CoordPill(stLabel, stColor)
                    }
                    if (issue.holdLeftSecs != null) {
                        CoordPill("${fmtDur(issue.holdLeftSecs)} left", Amber400)
                    }
                    if (issue.turns != null) {
                        CoordPill("${issue.turns} turns", Zinc400)
                    }
                }
            }

            if (liveSession && !issue.sessionId.isNullOrBlank()) {
                OutlinedButton(
                    onClick = { onOpenSession(issue.sessionId) },
                    contentPadding = PaddingValues(horizontal = WbSpace.sm, vertical = WbSpace.xs),
                    modifier = Modifier.heightIn(min = 48.dp)
                ) {
                    Icon(Icons.Default.Terminal, contentDescription = null, modifier = Modifier.size(12.dp))
                    Spacer(modifier = Modifier.width(WbSpace.xs))
                    Text("Open", fontSize = WbType.Caption)
                }
            }
        }

        if (!issue.needsYouReason.isNullOrBlank()) {
            Text(
                text = buildString {
                    append(issue.needsYouReason)
                    if (issue.jevWaiting != null) append(" (jev ${"%.2f".format(issue.jevWaiting)})")
                },
                color = Amber400,
                fontSize = WbType.Caption,
                modifier = Modifier.padding(start = WbSpace.xl)
            )
        }

        // PR & Grind row
        if (issue.pr != null || g != null) {
            FlowRow(
                modifier = Modifier.padding(start = WbSpace.xl),
                horizontalArrangement = Arrangement.spacedBy(WbSpace.xs),
                verticalArrangement = Arrangement.spacedBy(WbSpace.xs)
            ) {
                if (issue.pr != null) {
                    Text(
                        text = "PR #${issue.pr}",
                        color = Cyan400,
                        fontSize = WbType.Caption,
                        fontFamily = FontFamily.Monospace,
                        fontWeight = WbType.Strong,
                        textDecoration = if (!repo.isNullOrBlank()) TextDecoration.Underline else TextDecoration.None,
                        modifier = if (!repo.isNullOrBlank()) {
                            Modifier.wbTapTarget().clickable(role = Role.Button) {
                                runCatching {
                                    context.startActivity(
                                        Intent(Intent.ACTION_VIEW, Uri.parse("https://github.com/$repo/pull/${issue.pr}"))
                                    )
                                }
                            }
                        } else Modifier
                    )
                }
                if (pr?.merged == true) CoordPill("merged", Emerald400)
                else if (!pr?.state.isNullOrBlank()) CoordPill(pr!!.state!!.lowercase(), Zinc400)

                if (!pr?.checks.isNullOrBlank()) {
                    CoordPill("CI ${pr!!.checks!!.lowercase()}", checksTone(pr.checks))
                }
                if (!pr?.review.isNullOrBlank() && pr!!.review != "NONE") {
                    val revColor = when (pr.review) {
                        "APPROVED" -> Emerald400
                        "CHANGES_REQUESTED" -> Rose400
                        else -> Zinc400
                    }
                    CoordPill(pr.review!!.lowercase().replace("_", " "), revColor)
                }
                if (!pr?.mergeable.isNullOrBlank() && pr!!.mergeable != "MERGEABLE") {
                    CoordPill(
                        pr.mergeable!!.lowercase(),
                        if (pr.mergeable == "CONFLICTING") Rose400 else Zinc400
                    )
                }
                if ((pr?.reviews ?: 0) > 0) CoordPill("${pr!!.reviews} reviews", Zinc400)
                if (!issue.gate.isNullOrBlank() && issue.gateMet != null) {
                    CoordPill(
                        "gate ${issue.gate}: ${if (issue.gateMet) "met" else "not met"}",
                        if (issue.gateMet) Emerald400 else Zinc400
                    )
                }
                if (!issue.grindOk.isNullOrBlank()) CoordPill("grind ok", Emerald400)
                if (issue.mergeAnyway) CoordPill("gate skipped", Amber400)
                if (issue.noAutomerge) CoordPill("no auto-merge", Zinc400)
                if (!issue.mergeFailed.isNullOrBlank()) CoordPill("merge refused", Rose400)
                if (!issue.mergedByCoordinator.isNullOrBlank()) CoordPill("merged by coordinator", Emerald400)
                if (g != null) {
                    val gLabel = buildString {
                        append("grind ${g.state ?: "?"}")
                        if (g.attempts != null && g.attempts > 0) append(" · try ${g.attempts}")
                        if (g.started != null) append(" · ${fmtDur(nowSecs - g.started)}")
                        if (issue.grindLeft != null) append(" · ${issue.grindLeft} left")
                    }
                    CoordPill(gLabel, Fuchsia400)
                }
            }
        }

        // Last message / Summary; a question is shown whole, with the reply box
        if (issue.asksOwner) {
            OwnerReply(
                api = api,
                run = run,
                tag = issue.tag,
                number = issue.number,
                question = issue.lastMessage.orEmpty(),
                controls = controls
            )
        } else if (!msg.isNullOrBlank()) {
            if (isDone && !msgOpen) {
                Row(
                    modifier = Modifier
                        .padding(start = WbSpace.xl)
                        .wbTapTarget()
                        .clickable(role = Role.Button) { msgOpen = true },
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(WbSpace.xs)
                ) {
                    Icon(Icons.Default.ExpandMore, contentDescription = null, tint = Zinc500, modifier = Modifier.size(14.dp))
                    Text("Summary", color = Zinc500, fontSize = WbType.Caption)
                }
            } else {
                Column(
                    modifier = Modifier
                        .padding(start = WbSpace.xl)
                        .fillMaxWidth()
                        .clip(WbRadius.Small)
                        .background(Zinc950.copy(alpha = 0.8f))
                        .border(1.dp, Zinc800, WbRadius.Small)
                        .padding(WbSpace.sm),
                    verticalArrangement = Arrangement.spacedBy(WbSpace.xs)
                ) {
                    if (msgOpen) {
                        Box(modifier = Modifier.heightIn(max = 280.dp).verticalScroll(rememberScrollState())) {
                            MarkdownText(markdown = msg, color = Zinc200)
                        }
                    } else {
                        Text(
                            text = msg.take(400),
                            color = Zinc400,
                            fontSize = WbType.Caption,
                            fontFamily = FontFamily.Monospace,
                            maxLines = 3,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.clickable(role = Role.Button) { msgOpen = true }
                        )
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .wbTapTarget()
                            .clickable(role = Role.Button) { msgOpen = !msgOpen },
                        horizontalArrangement = Arrangement.End,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            if (msgOpen) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                            contentDescription = if (msgOpen) "Collapse" else "Expand",
                            tint = Zinc500,
                            modifier = Modifier.size(14.dp)
                        )
                        Text(
                            text = if (msgOpen) (if (isDone) "hide summary" else "show less") else "show more",
                            color = Zinc500,
                            fontSize = WbType.Caption
                        )
                    }
                }
            }
        }

        IssueActions(api = api, run = run, issue = issue, controls = controls)
    }
}

private fun issueSectionLabel(issue: CoordinatorIssue): String = when {
    issue.needsYou -> "Needs you"
    !issue.mergeFailed.isNullOrBlank() -> "Merge failed"
    issue.section == "working" -> if (issue.state == "busy") "Working" else "Idle"
    issue.section == "grinding" -> "Grinding"
    issue.section == "merge" -> "Waiting for merge"
    issue.section == "no_pane" -> "No pane"
    issue.section == "done" -> "Done"
    issue.section == "stopped" -> "Stopped"
    else -> "Pending"
}

@Composable
private fun IssueSectionIcon(issue: CoordinatorIssue) {
    val (icon, tint) = when {
        issue.needsYou -> Icons.Default.Warning to Amber400
        !issue.mergeFailed.isNullOrBlank() -> Icons.Default.Error to Rose400
        issue.section == "working" -> if (issue.state == "busy") Icons.Default.PlayArrow to Emerald400 else Icons.Default.Pause to Zinc400
        issue.section == "grinding" -> Icons.Default.Build to Fuchsia400
        issue.section == "merge" -> Icons.Default.HourglassEmpty to Cyan400
        issue.section == "no_pane" -> Icons.Default.Visibility to Zinc400
        issue.section == "done" -> Icons.Default.CheckCircle to Emerald400
        issue.section == "stopped" -> Icons.Default.Stop to Rose400
        else -> Icons.Default.Schedule to Zinc400
    }
    Icon(icon, contentDescription = issueSectionLabel(issue), tint = tint, modifier = Modifier.padding(top = WbSpace.xxs).size(16.dp))
}

@Composable
private fun StageBar(stage: Int) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(WbSpace.xxs),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .padding(vertical = WbSpace.xs)
            .semantics { contentDescription = "Stage $stage of 5" }
    ) {
        for (idx in 0 until 5) {
            val color = when {
                idx < stage && stage == 5 -> Emerald400
                idx < stage -> Indigo400
                else -> Zinc800
            }
            Box(
                modifier = Modifier
                    .width(14.dp)
                    .height(5.dp)
                    .clip(RoundedCornerShape(2.dp))
                    .background(color)
            )
        }
    }
}

// ============================================================================
// Proxy Owner Panel
// ============================================================================

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CoordinatorProxyPanel(
    api: WorkbenchApi,
    repoDir: String,
    runId: String,
    view: CoordinatorProxyView?,
    onOpenPty: (String) -> Unit,
    onChanged: () -> Unit,
    onToast: (String) -> Unit
) {
    val scope = rememberCoroutineScope()
    var busyAction by remember { mutableStateOf<String?>(null) }
    var actionError by remember { mutableStateOf<String?>(null) }
    var confirmDelete by remember { mutableStateOf<ProxyAttachment?>(null) }
    var showAllDecisions by remember { mutableStateOf(false) }

    val active = view?.active
    val past = remember(view?.attachments) {
        view?.attachments.orEmpty().filter { it.status != "attached" }
    }
    val attachmentLabels = remember(view?.attachments) {
        view?.attachments.orEmpty().associate { a -> a.id to "${shortId(a.id)} · ${fmtIsoWhen(a.attachedAt)}" }
    }

    WbCard {
        Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
            ) {
                Icon(Icons.Default.Security, contentDescription = null, tint = Amber400, modifier = Modifier.size(16.dp))
                Text("Proxy owner", color = Zinc100, fontSize = WbType.Body, fontWeight = WbType.Strong)
                if (active != null) {
                    CoordPill("attached", Emerald400)
                } else {
                    val sub = past.firstOrNull()?.let { "${it.status} ${fmtIsoAgo(it.detachedAt)}".trim() } ?: "not attached"
                    Text(sub, color = Zinc500, fontSize = WbType.Caption)
                }
            }

            if (active != null) {
                Text(
                    text = "terminal ${active.ptyId ?: "-"} · since ${fmtIsoWhen(active.attachedAt)} (${fmtIsoAgo(active.attachedAt)})",
                    color = Zinc400,
                    fontSize = WbType.Caption,
                    fontFamily = FontFamily.Monospace
                )
            }

            // Action Buttons
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
                verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
            ) {
                if (!active?.ptyId.isNullOrBlank()) {
                    OutlinedButton(
                        onClick = { onOpenPty(active!!.ptyId!!) },
                        contentPadding = PaddingValues(horizontal = WbSpace.sm, vertical = WbSpace.xs),
                        modifier = Modifier.heightIn(min = 48.dp)
                    ) {
                        Icon(Icons.Default.Terminal, contentDescription = null, modifier = Modifier.size(13.dp))
                        Spacer(modifier = Modifier.width(WbSpace.xs))
                        Text("Open proxy terminal", fontSize = WbType.Caption)
                    }
                }
                if (active != null) {
                    OutlinedButton(
                        onClick = {
                            scope.launch {
                                busyAction = "detach"
                                actionError = null
                                runCatching { api.detachCoordinatorProxy(repoDir, runId) }
                                    .onSuccess { onToast("Proxy disconnected"); onChanged() }
                                    .onFailure { actionError = "Disconnect failed: ${it.message}" }
                                busyAction = null
                            }
                        },
                        enabled = busyAction == null,
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = Rose400),
                        contentPadding = PaddingValues(horizontal = WbSpace.sm, vertical = WbSpace.xs),
                        modifier = Modifier.heightIn(min = 48.dp)
                    ) {
                        Icon(Icons.Default.LinkOff, contentDescription = null, modifier = Modifier.size(13.dp))
                        Spacer(modifier = Modifier.width(WbSpace.xs))
                        Text("Disconnect", fontSize = WbType.Caption)
                    }
                } else {
                    Button(
                        onClick = {
                            scope.launch {
                                busyAction = "attach"
                                actionError = null
                                runCatching { api.attachCoordinatorProxy(repoDir, runId) }
                                    .onSuccess { onToast("Proxy attached"); onChanged() }
                                    .onFailure { actionError = "Attach failed: ${it.message}" }
                                busyAction = null
                            }
                        },
                        enabled = view?.eligible == true && busyAction == null,
                        colors = ButtonDefaults.buttonColors(containerColor = Indigo600, contentColor = OnAccent),
                        contentPadding = PaddingValues(horizontal = WbSpace.md, vertical = WbSpace.xs),
                        modifier = Modifier.heightIn(min = 48.dp)
                    ) {
                        Icon(Icons.Default.Link, contentDescription = null, modifier = Modifier.size(13.dp))
                        Spacer(modifier = Modifier.width(WbSpace.xs))
                        Text("Attach", fontSize = WbType.Caption)
                    }
                }
            }

            if (!actionError.isNullOrBlank()) {
                Text(actionError!!, color = Rose400, fontSize = WbType.Caption)
            }
            if (view != null && !view.eligible && active == null && !view.ineligibleReason.isNullOrBlank()) {
                Text(view.ineligibleReason, color = Zinc500, fontSize = WbType.Caption)
            }
            if (view != null && view.skippedLines > 0) {
                Text("${view.skippedLines} unreadable log line(s) skipped.", color = Amber400, fontSize = WbType.Caption)
            }

            // Decisions (collapsed to latest + any held by default so Issues stay immediately visible)
            if (view != null && view.decisions.isNotEmpty()) {
                val visibleDecisions = if (showAllDecisions) {
                    view.decisions
                } else {
                    val heldOnes = view.decisions.filter { it.decision == "hold" }
                    (heldOnes + view.decisions.take(1)).distinctBy { "${it.proxyId}/${it.id}" }
                }
                Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .wbTapTarget()
                            .clickable(role = Role.Button) { showAllDecisions = !showAllDecisions },
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            "Decisions (${view.decisions.size})",
                            color = Zinc400,
                            fontSize = WbType.Body,
                            fontWeight = WbType.Strong,
                            modifier = Modifier.semantics { heading() }
                        )
                        if (view.decisions.size > visibleDecisions.size || showAllDecisions) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WbSpace.xxs)) {
                                Text(
                                    text = if (showAllDecisions) "Collapse" else "Show all ${view.decisions.size}",
                                    color = Indigo400,
                                    fontSize = WbType.Caption,
                                    fontWeight = WbType.Strong
                                )
                                Icon(
                                    if (showAllDecisions) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                                    contentDescription = if (showAllDecisions) "Show fewer decisions" else "Show all decisions",
                                    tint = Indigo400,
                                    modifier = Modifier.size(14.dp)
                                )
                            }
                        }
                    }
                    visibleDecisions.forEach { d ->
                        ProxyDecisionCard(d, attachmentLabels[d.proxyId] ?: shortId(d.proxyId))
                    }
                }
            } else if (view != null) {
                Text("No proxy decisions yet.", color = Zinc500, fontSize = WbType.Caption)
            }

            // Previous Attachments
            if (past.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                    Text(
                        "Previous attachments",
                        color = Zinc400,
                        fontSize = WbType.Body,
                        fontWeight = WbType.Strong,
                        modifier = Modifier.semantics { heading() }
                    )
                    past.forEach { a ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(WbRadius.Small)
                                .background(Zinc950.copy(alpha = 0.7f))
                                .border(1.dp, Zinc800, WbRadius.Small)
                                .padding(horizontal = WbSpace.sm, vertical = WbSpace.sm),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                        ) {
                            CoordPill(
                                a.status,
                                when (a.status) {
                                    "attached" -> Emerald400
                                    "lost" -> Rose400
                                    else -> Zinc400
                                }
                            )
                            Column(modifier = Modifier.weight(1f)) {
                                Text(shortId(a.id), color = Zinc200, fontSize = WbType.Caption, fontFamily = FontFamily.Monospace)
                                Text(
                                    buildString {
                                        append(fmtIsoWhen(a.attachedAt))
                                        if (!a.detachedAt.isNullOrBlank()) append(" → ${fmtIsoWhen(a.detachedAt)}")
                                        if (!a.detachReason.isNullOrBlank()) append(" · ${a.detachReason}")
                                    },
                                    color = Zinc500,
                                    fontSize = WbType.Caption
                                )
                            }
                            IconButton(
                                onClick = { confirmDelete = a },
                                enabled = busyAction == null,
                                modifier = Modifier.size(48.dp)
                            ) {
                                Icon(Icons.Default.Delete, contentDescription = "Delete attachment", tint = Zinc500, modifier = Modifier.size(15.dp))
                            }
                        }
                    }
                }
            }
        }
    }

    confirmDelete?.let { att ->
        AlertDialog(
            onDismissRequest = { confirmDelete = null },
            containerColor = Zinc900,
            title = { Text("Delete proxy attachment?", color = Zinc100, fontSize = WbType.Heading, fontWeight = WbType.Strong, modifier = Modifier.semantics { heading() }) },
            text = { Text("Delete proxy attachment ${shortId(att.id)} and its decision log?", color = Zinc400, fontSize = WbType.Body) },
            confirmButton = {
                TextButton(onClick = {
                    val id = att.id
                    confirmDelete = null
                    scope.launch {
                        busyAction = "delete"
                        actionError = null
                        runCatching { api.deleteCoordinatorProxy(id) }
                            .onSuccess { onToast("Attachment deleted"); onChanged() }
                            .onFailure { actionError = "Delete failed: ${it.message}" }
                        busyAction = null
                    }
                }) {
                    Text("Delete", color = Rose400)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmDelete = null }) { Text("Cancel", color = Zinc400) }
            }
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ProxyDecisionCard(d: ProxyDecision, attachmentLabel: String) {
    val hold = d.decision == "hold"
    val againstRec = !d.askerRec.isNullOrBlank() && !hold && d.decision != d.askerRec
    val opusOverride = !d.opus.isNullOrBlank() && d.opus != d.jevChoice

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(WbRadius.Small)
            .background(if (hold) Amber400.copy(alpha = 0.08f) else Zinc950.copy(alpha = 0.7f))
            .border(1.dp, if (hold) Amber400.copy(alpha = 0.35f) else Zinc800, WbRadius.Small)
            .padding(WbSpace.sm),
        verticalArrangement = Arrangement.spacedBy(WbSpace.xs)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm), verticalAlignment = Alignment.CenterVertically) {
                Text(d.issue ?: "-", color = Indigo400, fontSize = WbType.Caption, fontFamily = FontFamily.Monospace, fontWeight = WbType.Strong)
                if (!d.pr.isNullOrBlank()) {
                    Text("PR ${d.pr}", color = Zinc500, fontSize = WbType.Caption, fontFamily = FontFamily.Monospace)
                }
            }
            Text(
                fmtIsoAgo(d.receivedAt).ifBlank { fmtIsoWhen(d.receivedAt) },
                color = Zinc500,
                fontSize = WbType.Caption
            )
        }
        Text(d.question, color = Zinc200, fontSize = WbType.Caption)
        if (!d.askerRec.isNullOrBlank()) {
            Text("asker rec: ${d.askerRec}", color = Zinc500, fontSize = WbType.Caption)
        }
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(WbSpace.xs),
            verticalArrangement = Arrangement.spacedBy(WbSpace.xs)
        ) {
            Text(
                text = if (hold) "hold for owner" else d.decision,
                color = if (hold) Amber400 else Emerald400,
                fontSize = WbType.Caption,
                fontWeight = WbType.Strong
            )
            if (againstRec) CoordPill("against rec", Rose400)
            if (opusOverride) CoordPill("Opus override", Fuchsia400)
            if (!d.jevChoice.isNullOrBlank()) {
                val pText = d.jevP?.let { " · ${(it * 100).toInt()}%" }.orEmpty()
                CoordPill("jev: ${d.jevChoice}$pText", Zinc400)
            }
        }
        if (!d.opus.isNullOrBlank()) {
            Text(
                text = "opus: ${d.opus}",
                color = Fuchsia400,
                fontSize = WbType.Caption,
                fontFamily = FontFamily.Monospace
            )
        }
        if (d.why.isNotBlank()) {
            Text(d.why, color = Zinc400, fontSize = WbType.Caption)
        }
        Text(attachmentLabel, color = Zinc500, fontSize = WbType.Caption, fontFamily = FontFamily.Monospace)
    }
}

// ============================================================================
// Pause Mode Dialog
// ============================================================================

@Composable
private fun PauseModeDialog(
    onPick: (mode: String) -> Unit,
    onDismiss: () -> Unit
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Zinc900,
        title = { Text("Pause this run", color = Zinc100, fontSize = WbType.Heading, fontWeight = WbType.Strong, modifier = Modifier.semantics { heading() }) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(WbRadius.Small)
                        .background(Rose400.copy(alpha = 0.1f))
                        .border(1.dp, Rose400.copy(alpha = 0.35f), WbRadius.Small)
                        .clickable(role = Role.Button) { onPick("all") }
                        .padding(WbSpace.md),
                    verticalArrangement = Arrangement.spacedBy(WbSpace.xs)
                ) {
                    Text("Pause all now", color = Rose400, fontSize = WbType.Body, fontWeight = WbType.Strong)
                    Text(
                        "Stops the loop and presses Esc in every open session (implement and pr-grind). Each stops its current turn; panes stay open. Resume tells them to continue.",
                        color = Zinc400,
                        fontSize = WbType.Caption,
                        lineHeight = WbType.CaptionLine
                    )
                }
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(WbRadius.Small)
                        .background(Amber400.copy(alpha = 0.1f))
                        .border(1.dp, Amber400.copy(alpha = 0.35f), WbRadius.Small)
                        .clickable(role = Role.Button) { onPick("next") }
                        .padding(WbSpace.md),
                    verticalArrangement = Arrangement.spacedBy(WbSpace.xs)
                ) {
                    Text("Pause from the next ones", color = Amber400, fontSize = WbType.Body, fontWeight = WbType.Strong)
                    Text(
                        "Stops the loop only. Open sessions keep working, but nothing new launches, no session is woken and nothing is merged until you resume.",
                        color = Zinc400,
                        fontSize = WbType.Caption,
                        lineHeight = WbType.CaptionLine
                    )
                }
            }
        },
        confirmButton = {},
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Cancel", color = Zinc400) }
        }
    )
}

// ============================================================================
// New Coordinator Run Dialog
// ============================================================================

@Composable
private fun NewCoordinatorDialog(
    api: WorkbenchApi,
    onDismiss: () -> Unit,
    onCreated: () -> Unit
) {
    val scope = rememberCoroutineScope()
    var projects by remember { mutableStateOf<List<ProjectRecord>>(emptyList()) }
    var projectId by remember { mutableStateOf("") }
    var source by remember { mutableStateOf("") }
    var destination by remember { mutableStateOf("") }
    var maxSlots by remember { mutableStateOf(3) }
    var grind by remember { mutableStateOf("off") } // off | simple | full
    var autoMergeGate by remember { mutableStateOf("off") } // off | both | approval | either | grind | none
    var upToDate by remember { mutableStateOf(false) }
    var pushMode by remember { mutableStateOf("off") } // off | on | rr
    var terminal by remember { mutableStateOf("herdr") }
    var defaultTerminal by remember { mutableStateOf<String?>(null) }
    var attachProxy by remember { mutableStateOf(false) }
    var refine by remember { mutableStateOf(false) }
    var parentAgent by remember { mutableStateOf("claude") }
    var implementAgent by remember { mutableStateOf(CoordinatorLogic.SAME_AGENT) }
    var implementModel by remember { mutableStateOf("") }
    var grindAgent by remember { mutableStateOf(CoordinatorLogic.SAME_AGENT) }
    var refineAgent by remember { mutableStateOf(CoordinatorLogic.SAME_AGENT) }
    var agents by remember { mutableStateOf(api.peekCache<List<AgentInfo>>("/api/agents") ?: CoordinatorLogic.FALLBACK_AGENTS) }
    var engines by remember { mutableStateOf<List<String>>(emptyList()) }

    var busy by remember { mutableStateOf("") } // "" | plan | create
    var error by remember { mutableStateOf("") }
    var result by remember { mutableStateOf<CreateCoordinatorResponse?>(null) }
    var planned by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        runCatching { api.listProjects() }.onSuccess { list ->
            projects = list
            if (projectId.isBlank() && list.isNotEmpty()) projectId = list.first().id
        }
        runCatching { api.coordinatorDefaults() }.onSuccess { d ->
            if (!d.installed) error = "coordinator-plus is not installed (~/.claude/skills/coordinator-plus)."
            defaultTerminal = d.defaultTerminal
            engines = d.engines
            terminal = d.defaultTerminal?.takeIf { it.isNotBlank() } ?: "auto"
        }
    }

    LaunchedEffect(Unit) {
        runCatching { api.listAgents() }.onSuccess { agents = it }
    }

    LaunchedEffect(
        projectId, source, destination, maxSlots, grind, autoMergeGate, upToDate, pushMode,
        refine, parentAgent, implementAgent, implementModel, grindAgent, refineAgent
    ) {
        planned = false
    }

    val autoMerge = autoMergeGate != "off"
    val proxyEligible = terminal == "herdr" || (terminal == "auto" && defaultTerminal == "herdr")
    val proxyOn = attachProxy && proxyEligible
    val gateNeedsGrind = autoMerge && autoMergeGate !in setOf("approval", "none") && grind == "off"

    fun submit(dry: Boolean) {
        scope.launch {
            busy = if (dry) "plan" else "create"
            error = ""
            val req = CreateCoordinatorRequest(
                projectId = projectId,
                source = source.trim(),
                destination = destination.trim().takeIf { it.isNotBlank() },
                max = maxSlots,
                grind = grind != "off",
                grindMode = if (grind == "off") null else grind,
                autoMerge = autoMerge,
                mergeGate = if (autoMerge) autoMergeGate else null,
                requireUpToDate = autoMerge && upToDate,
                pushQueue = pushMode != "off",
                roundRobin = pushMode == "rr",
                dryRun = dry,
                start = !dry,
                terminal = terminal,
                attachProxy = proxyOn,
                refine = refine,
                // Left out when default: an older coordinator has no role flags.
                parentEngine = parentAgent.takeIf { it != "claude" },
                engine = implementAgent.takeIf { it != CoordinatorLogic.SAME_AGENT },
                engineModel = implementModel.trim().takeIf { implementAgent != CoordinatorLogic.SAME_AGENT },
                grindEngine = grindAgent.takeIf { it != CoordinatorLogic.SAME_AGENT },
                refineEngine = refineAgent.takeIf { it != CoordinatorLogic.SAME_AGENT }
            )
            runCatching { api.createCoordinatorRun(req) }
                .onSuccess { r ->
                    result = r
                    when (r.status) {
                        "no_destination" -> {
                            if (!r.lastDestination.isNullOrBlank() && destination.isBlank()) {
                                destination = r.lastDestination
                            }
                            error = "A destination is required. The last one used in this repo was filled in; check it and try again."
                        }
                        "dry_run" -> planned = true
                        "created" -> {
                            onCreated()
                            if (r.startError.isNullOrBlank() && r.coordinatorSessionError.isNullOrBlank() && r.proxyError.isNullOrBlank()) {
                                onDismiss()
                            }
                        }
                    }
                }
                .onFailure { error = it.message ?: "Request failed" }
            busy = ""
        }
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth(0.94f)
                .heightIn(max = 680.dp)
                .clip(WbRadius.Large)
                .background(Zinc950)
                .border(1.dp, Zinc800, WbRadius.Large)
        ) {
            // Header
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = WbSpace.lg, vertical = WbSpace.md),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("New coordinator-plus run", color = Zinc100, fontSize = WbType.Heading, fontWeight = WbType.Strong, modifier = Modifier.semantics { heading() })
                IconButton(onClick = onDismiss, modifier = Modifier.size(48.dp)) {
                    Icon(Icons.Default.Close, contentDescription = "Close", tint = Zinc400, modifier = Modifier.size(18.dp))
                }
            }
            HorizontalDivider(color = Zinc800)

            // Form Body
            Column(
                modifier = Modifier
                    .weight(1f)
                    .verticalScroll(rememberScrollState())
                    .padding(WbSpace.lg),
                verticalArrangement = Arrangement.spacedBy(WbSpace.md)
            ) {
                // Project picker
                Column(verticalArrangement = Arrangement.spacedBy(WbSpace.xs)) {
                    Text("Project (sessions launch here)", color = Zinc400, fontSize = WbType.Caption)
                    Row(
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                    ) {
                        projects.forEach { p ->
                            FilterChipPill(
                                label = if (p.kind == "product_docs") "${p.name} (product)" else p.name,
                                selected = projectId == p.id
                            ) { projectId = p.id }
                        }
                    }
                }

                OutlinedTextField(
                    value = source,
                    onValueChange = { source = it },
                    label = { Text("Source", fontSize = WbType.Caption) },
                    placeholder = { Text("Issues search, board view, milestone, label, epic link or #", fontSize = WbType.Caption, color = Zinc500) },
                    singleLine = true,
                    colors = wbTextFieldColors(),
                    modifier = Modifier.fillMaxWidth()
                )

                OutlinedTextField(
                    value = destination,
                    onValueChange = { destination = it },
                    label = { Text("Destination (optional)", fontSize = WbType.Caption) },
                    placeholder = { Text("Board view (blank: last one for this repo)", fontSize = WbType.Caption, color = Zinc500) },
                    singleLine = true,
                    colors = wbTextFieldColors(),
                    modifier = Modifier.fillMaxWidth()
                )

                // Max parallel sessions
                Column(verticalArrangement = Arrangement.spacedBy(WbSpace.xs)) {
                    Text("Parallel sessions", color = Zinc400, fontSize = WbType.Caption)
                    Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                        (1..5).forEach { n ->
                            FilterChipPill("$n", maxSlots == n) { maxSlots = n }
                        }
                    }
                }

                // pr-grind
                Column(verticalArrangement = Arrangement.spacedBy(WbSpace.xs)) {
                    Text("pr-grind", color = Zinc400, fontSize = WbType.Caption)
                    Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                        listOf("off" to "Off", "simple" to "Simple", "full" to "Full").forEach { (v, lbl) ->
                            FilterChipPill(lbl, grind == v) { grind = v }
                        }
                    }
                }

                // Auto-merge
                Column(verticalArrangement = Arrangement.spacedBy(WbSpace.xs)) {
                    Text("Auto-merge", color = Zinc400, fontSize = WbType.Caption)
                    Row(
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                    ) {
                        listOf(
                            "off" to "Off",
                            "both" to "Gate both",
                            "approval" to "Gate approval",
                            "either" to "Gate either",
                            "grind" to "Gate grind",
                            "none" to "No gate"
                        ).forEach { (v, lbl) ->
                            FilterChipPill(lbl, autoMergeGate == v) { autoMergeGate = v }
                        }
                    }
                    if (autoMerge) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.clickable(role = Role.Checkbox) { upToDate = !upToDate }
                        ) {
                            Checkbox(
                                checked = upToDate,
                                onCheckedChange = { upToDate = it },
                                colors = CheckboxDefaults.colors(checkedColor = Indigo500, uncheckedColor = Zinc500)
                            )
                            Text("Require up to date with base before merging", color = Zinc200, fontSize = WbType.Caption)
                        }
                    }
                    if (gateNeedsGrind) {
                        Text("Merge gate \"$autoMergeGate\" needs pr-grind; init turns grind on (simple).", color = Amber400, fontSize = WbType.Caption)
                    }
                }

                // Push queue
                Column(verticalArrangement = Arrangement.spacedBy(WbSpace.xs)) {
                    Text("Push queue", color = Zinc400, fontSize = WbType.Caption)
                    Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                        listOf("off" to "Off", "on" to "On", "rr" to "Round-robin").forEach { (v, lbl) ->
                            FilterChipPill(lbl, pushMode == v) { pushMode = v }
                        }
                    }
                }

                // Refine
                SettingCheckbox("Refine issues without the refined label first", refine) { refine = it }

                // Agents
                AgentChoice("Coordinator agent", parentAgent, CoordinatorRole.PARENT, agents, engines, allowSame = false) {
                    parentAgent = it
                }
                AgentChoice("Implement agent", implementAgent, CoordinatorRole.IMPLEMENT, agents, engines) {
                    implementAgent = it
                    implementModel = ""
                }
                if (implementAgent != CoordinatorLogic.SAME_AGENT) {
                    OutlinedTextField(
                        value = implementModel,
                        onValueChange = { implementModel = it },
                        label = { Text("Implement model (optional)", fontSize = WbType.Caption) },
                        placeholder = { Text("Blank: the agent's default", fontSize = WbType.Caption, color = Zinc500) },
                        singleLine = true,
                        colors = wbTextFieldColors(),
                        modifier = Modifier.fillMaxWidth()
                    )
                }
                AgentChoice("pr-grind agent", grindAgent, CoordinatorRole.GRIND, agents, engines) { grindAgent = it }
                AgentChoice("Refine agent", refineAgent, CoordinatorRole.REFINE, agents, engines) { refineAgent = it }

                // Terminal
                Column(verticalArrangement = Arrangement.spacedBy(WbSpace.xs)) {
                    Text("Terminal for sessions", color = Zinc400, fontSize = WbType.Caption)
                    Row(
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                    ) {
                        COORD_TERMINALS.forEach { (v, lbl) ->
                            FilterChipPill(lbl, terminal == v) { terminal = v }
                        }
                    }
                }

                // Attach proxy owner
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.clickable(enabled = proxyEligible, role = Role.Checkbox) { attachProxy = !attachProxy }
                ) {
                    Checkbox(
                        checked = proxyOn,
                        enabled = proxyEligible,
                        onCheckedChange = { attachProxy = it },
                        colors = CheckboxDefaults.colors(checkedColor = Indigo500, uncheckedColor = Zinc500)
                    )
                    Text(
                        text = if (proxyEligible) "Attach proxy owner (Claude answers owner questions)"
                        else "Attach proxy owner (needs Herdr terminal)",
                        color = if (proxyEligible) Zinc200 else Zinc500,
                        fontSize = WbType.Caption
                    )
                }

                if (error.isNotBlank()) ErrorBanner(error)

                result?.startError?.takeIf { it.isNotBlank() }?.let {
                    Text("Run created but loop did not start: $it\nUse Resume on the run to retry.", color = Amber400, fontSize = WbType.Caption)
                }
                result?.coordinatorSessionError?.takeIf { it.isNotBlank() }?.let {
                    Text("Coordinator session did not start: $it", color = Amber400, fontSize = WbType.Caption)
                }
                result?.proxyError?.takeIf { it.isNotBlank() }?.let {
                    Text("Proxy owner did not attach: $it", color = Amber400, fontSize = WbType.Caption)
                }

                result?.output?.takeIf { it.isNotBlank() }?.let { out ->
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(max = 200.dp)
                            .clip(WbRadius.Small)
                            .background(Zinc900)
                            .border(1.dp, Zinc800, WbRadius.Small)
                            .padding(WbSpace.sm)
                            .verticalScroll(rememberScrollState())
                    ) {
                        Text(out, color = Zinc200, fontSize = WbType.Caption, fontFamily = FontFamily.Monospace)
                    }
                }
            }

            HorizontalDivider(color = Zinc800)

            // Footer buttons
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = WbSpace.lg, vertical = WbSpace.sm),
                horizontalArrangement = Arrangement.End,
                verticalAlignment = Alignment.CenterVertically
            ) {
                OutlinedButton(
                    onClick = { submit(true) },
                    enabled = busy.isBlank() && source.isNotBlank() && projectId.isNotBlank(),
                    modifier = Modifier.heightIn(min = 48.dp)
                ) {
                    if (busy == "plan") {
                        CircularProgressIndicator(modifier = Modifier.size(13.dp), strokeWidth = 1.5.dp, color = Zinc200)
                        Spacer(modifier = Modifier.width(WbSpace.sm))
                    }
                    Text("Preview plan", fontSize = WbType.Caption)
                }
                Spacer(modifier = Modifier.width(WbSpace.sm))
                Button(
                    onClick = { submit(false) },
                    enabled = busy.isBlank() && planned,
                    colors = ButtonDefaults.buttonColors(containerColor = Indigo600, contentColor = OnAccent),
                    modifier = Modifier.heightIn(min = 48.dp)
                ) {
                    if (busy == "create") {
                        CircularProgressIndicator(modifier = Modifier.size(13.dp), strokeWidth = 1.5.dp, color = OnAccent)
                        Spacer(modifier = Modifier.width(WbSpace.sm))
                    }
                    Text("Create & start", fontSize = WbType.Caption)
                }
            }
        }
    }
}
