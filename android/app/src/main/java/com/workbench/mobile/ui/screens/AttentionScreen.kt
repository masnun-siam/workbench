package com.workbench.mobile.ui.screens

import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.workbench.mobile.api.AttentionItem
import com.workbench.mobile.api.AttentionSnapshot
import com.workbench.mobile.api.WorkbenchApi
import com.workbench.mobile.ui.Amber400
import com.workbench.mobile.ui.EmptyBox
import com.workbench.mobile.ui.ErrorBanner
import com.workbench.mobile.ui.FilterChipPill
import com.workbench.mobile.ui.Indigo400
import com.workbench.mobile.ui.Indigo500
import com.workbench.mobile.ui.LoadingBox
import com.workbench.mobile.ui.Rose400
import com.workbench.mobile.ui.Sky400
import com.workbench.mobile.ui.WbCard
import com.workbench.mobile.ui.WbRadius
import com.workbench.mobile.ui.WbSpace
import com.workbench.mobile.ui.WbType
import com.workbench.mobile.ui.Zinc100
import com.workbench.mobile.ui.Zinc400
import com.workbench.mobile.ui.Zinc500
import com.workbench.mobile.ui.Zinc700
import com.workbench.mobile.ui.Zinc800
import com.workbench.mobile.ui.Zinc850
import com.workbench.mobile.ui.Zinc900
import com.workbench.mobile.ui.wbTextFieldColors
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.OffsetDateTime
import java.time.ZoneId

/** Parses the server's timestamps: RFC 3339 with `Z` or an offset, or SQLite's `YYYY-MM-DD HH:MM:SS` (UTC). */
internal fun parseServerInstant(iso: String?): Instant? {
    if (iso.isNullOrBlank()) return null
    return runCatching { OffsetDateTime.parse(iso).toInstant() }.getOrNull()
        ?: runCatching { Instant.parse(iso) }.getOrNull()
        ?: runCatching { Instant.parse(iso.trim().replace(' ', 'T') + "Z") }.getOrNull()
}

/** "5m ago" for past times, "in 3h" for future ones, "" when unparseable. */
internal fun relativeLabel(iso: String?): String {
    val instant = parseServerInstant(iso) ?: return ""
    val secs = Duration.between(instant, Instant.now()).seconds
    val abs = kotlin.math.abs(secs)
    val span = when {
        abs < 60 -> return if (secs >= 0) "just now" else "in <1m"
        abs < 3600 -> "${abs / 60}m"
        abs < 86400 -> "${abs / 3600}h"
        else -> "${abs / 86400}d"
    }
    return if (secs >= 0) "$span ago" else "in $span"
}

/** Minutes from now until 09:00 local time tomorrow. */
private fun minutesUntilTomorrowMorning(): Int {
    val zone = ZoneId.systemDefault()
    val target = LocalDate.now(zone).plusDays(1).atTime(LocalTime.of(9, 0)).atZone(zone).toInstant()
    return Duration.between(Instant.now(), target).toMinutes().toInt().coerceAtLeast(60)
}

private fun severityColor(severity: String): Color = when (severity) {
    "urgent" -> Rose400
    "warning" -> Amber400
    else -> Sky400
}

private fun kindLabel(kind: String): String = when (kind) {
    "run_waiting" -> "Waiting for you"
    "run_failed" -> "Run failed"
    "run_unhealthy" -> "Run unhealthy"
    "coordinator_stall" -> "Coordinator stalled"
    "pr_failing_ci" -> "CI failing"
    "pr_needs_review" -> "Needs review"
    "tsk_blocked" -> "Task blocked"
    "tsk_reminder" -> "Task reminder"
    "mcp_confirmation" -> "Approval needed"
    "notification" -> "Front door needs you"
    else -> kind.replace('_', ' ')
}

@Composable
fun AttentionScreen(
    api: WorkbenchApi,
    onOpenRun: (String) -> Unit,
    onOpenRunsTab: () -> Unit,
    onOpenPr: (projectId: String) -> Unit,
    onOpenTasks: () -> Unit,
    onToast: (String) -> Unit,
    onOpenAsk: () -> Unit = {}
) {
    val scope = rememberCoroutineScope()
    var snapshot by remember { mutableStateOf(api.peekCache<AttentionSnapshot>("/api/attention")) }
    var snoozedItems by remember { mutableStateOf<List<AttentionItem>?>(null) }
    var showSnoozed by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(snapshot == null) }
    var error by remember { mutableStateOf<String?>(null) }
    var busyKey by remember { mutableStateOf<String?>(null) }
    var replyKey by remember { mutableStateOf<String?>(null) }
    var replyText by remember { mutableStateOf("") }
    var approveTarget by remember { mutableStateOf<AttentionItem?>(null) }

    suspend fun load(forceRefresh: Boolean = false) {
        try {
            snapshot = if (forceRefresh) api.refreshAttention() else api.getAttention()
            if (showSnoozed) snoozedItems = api.getAttention(includeSnoozed = true).items
            error = null
        } catch (e: Exception) {
            error = e.message ?: "Failed to load the attention inbox"
        } finally {
            loading = false
        }
    }

    LaunchedEffect(Unit) {
        while (true) {
            load()
            delay(20_000)
        }
    }
    LaunchedEffect(showSnoozed) {
        if (showSnoozed) load() else snoozedItems = null
    }

    fun act(key: String, label: String?, block: suspend () -> AttentionSnapshot) {
        scope.launch {
            busyKey = key
            try {
                snapshot = block()
                if (showSnoozed) snoozedItems = api.getAttention(includeSnoozed = true).items
                if (label != null) onToast(label)
            } catch (e: Exception) {
                onToast(e.message ?: "Action failed")
            } finally {
                busyKey = null
            }
        }
    }

    fun jump(item: AttentionItem) {
        when {
            !item.runId.isNullOrBlank() -> onOpenRun(item.runId)
            item.kind == "mcp_confirmation" || item.kind == "notification" -> onOpenAsk()
            item.kind == "coordinator_stall" -> onOpenRunsTab()
            !item.projectId.isNullOrBlank() && item.prNumber != null -> onOpenPr(item.projectId)
            !item.taskId.isNullOrBlank() -> onOpenTasks()
        }
    }

    val snap = snapshot
    val displayed = if (showSnoozed) {
        snoozedItems.orEmpty().filter { !it.snoozedUntil.isNullOrBlank() || it.dismissed }
    } else {
        snap?.items.orEmpty()
    }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = WbSpace.lg),
        verticalArrangement = Arrangement.spacedBy(WbSpace.sm),
        contentPadding = PaddingValues(top = WbSpace.xs, bottom = WbSpace.xl)
    ) {
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
            ) {
                Row(
                    modifier = Modifier
                        .weight(1f)
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                ) {
                    FilterChipPill(
                        label = "Inbox (${snap?.totalCount ?: 0})",
                        selected = !showSnoozed
                    ) { showSnoozed = false }
                    FilterChipPill(
                        label = "Snoozed (${snap?.snoozedCount ?: 0})",
                        selected = showSnoozed
                    ) { showSnoozed = true }
                }
                IconButton(onClick = { scope.launch { load(forceRefresh = true); onToast("Refreshed") } }) {
                    Icon(Icons.Default.Refresh, contentDescription = "Refresh inbox", tint = Zinc400, modifier = Modifier.size(20.dp))
                }
            }
        }

        if (error != null) item { ErrorBanner(error!!, onRetry = { scope.launch { load() } }) }

        if (loading && snap == null) {
            item { LoadingBox("Loading inbox…") }
        } else if (showSnoozed && snoozedItems == null) {
            item { LoadingBox("Loading snoozed…") }
        } else if (displayed.isEmpty()) {
            item {
                if (showSnoozed) EmptyBox("Nothing snoozed", "Items you snooze or dismiss from the inbox are kept here.", icon = Icons.Default.Refresh)
                else EmptyBox(
                    "All clear",
                    "Nothing needs your attention right now.",
                    icon = Icons.Default.Refresh,
                    actionLabel = "Refresh now",
                    onAction = { scope.launch { load(forceRefresh = true); onToast("Refreshed") } }
                )
            }
        } else {
            items(displayed, key = { it.key }) { item ->
                AttentionCard(
                    item = item,
                    snoozedView = showSnoozed,
                    busy = busyKey == item.key,
                    replyOpen = replyKey == item.key,
                    replyText = replyText,
                    onReplyTextChange = { replyText = it },
                    onOpen = { jump(item) },
                    onToggleReply = {
                        if (replyKey == item.key) {
                            replyKey = null
                        } else {
                            replyKey = item.key
                            replyText = ""
                        }
                    },
                    onSendReply = {
                        val runId = item.runId ?: return@AttentionCard
                        val text = replyText.trim()
                        if (text.isEmpty()) return@AttentionCard
                        act(item.key, "Reply sent") {
                            api.replyRun(runId, text)
                            replyKey = null
                            replyText = ""
                            api.refreshAttention()
                        }
                    },
                    onRerunCi = {
                        val pid = item.projectId ?: return@AttentionCard
                        val num = item.prNumber ?: return@AttentionCard
                        scope.launch {
                            busyKey = item.key
                            try {
                                api.rerunFailedChecks(pid, num, null)
                                onToast("Re-running failed checks on PR #$num")
                            } catch (e: Exception) {
                                onToast(e.message ?: "Failed to rerun CI")
                            } finally {
                                busyKey = null
                            }
                        }
                    },
                    onApprove = { approveTarget = item },
                    onDeny = {
                        val token = item.token ?: return@AttentionCard
                        act(item.key, "Denied") {
                            api.mcpDeny(token)
                            api.refreshAttention()
                        }
                    },
                    onSnoozeHour = { act(item.key, "Snoozed for 1 hour") { api.snoozeAttention(item.key, 60).snapshot } },
                    onSnoozeTomorrow = {
                        act(item.key, "Snoozed until tomorrow") {
                            api.snoozeAttention(item.key, minutesUntilTomorrowMorning()).snapshot
                        }
                    },
                    onDismiss = { act(item.key, "Dismissed") { api.dismissAttention(item.key).snapshot } },
                    onRestore = { act(item.key, "Restored to inbox") { api.restoreAttention(item.key).snapshot } }
                )
            }
        }
    }
    approveTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { approveTarget = null },
            title = { Text("Approve this action?") },
            text = { Text(target.subtitle.ifBlank { target.title }) },
            confirmButton = {
                TextButton(onClick = {
                    val token = target.token
                    approveTarget = null
                    if (token != null) {
                        act(target.key, "Approved") {
                            api.mcpApprove(token)
                            api.refreshAttention()
                        }
                    }
                }) { Text("Approve") }
            },
            dismissButton = { TextButton(onClick = { approveTarget = null }) { Text("Cancel") } }
        )
    }
}

@Composable
private fun AttentionCard(
    item: AttentionItem,
    snoozedView: Boolean,
    busy: Boolean,
    replyOpen: Boolean,
    replyText: String,
    onReplyTextChange: (String) -> Unit,
    onOpen: () -> Unit,
    onToggleReply: () -> Unit,
    onSendReply: () -> Unit,
    onRerunCi: () -> Unit,
    onApprove: () -> Unit,
    onDeny: () -> Unit,
    onSnoozeHour: () -> Unit,
    onSnoozeTomorrow: () -> Unit,
    onDismiss: () -> Unit,
    onRestore: () -> Unit
) {
    val accent = severityColor(item.severity)
    val canOpen = !item.runId.isNullOrBlank() || item.kind == "coordinator_stall" ||
        (!item.projectId.isNullOrBlank() && item.prNumber != null) || !item.taskId.isNullOrBlank() ||
        item.kind == "mcp_confirmation"
    WbCard(
        borderColor = accent.copy(alpha = 0.35f),
        accentBarColor = accent,
        onClick = if (canOpen) onOpen else null
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
            Box(
                modifier = Modifier
                    .size(7.dp)
                    .clip(CircleShape)
                    .background(accent)
            )
            Text(
                text = kindLabel(item.kind),
                color = accent,
                fontSize = WbType.Caption,
                fontWeight = WbType.Strong
            )
            val meta = listOfNotNull(
                item.projectName?.takeIf { it.isNotBlank() },
                item.prNumber?.let { "#$it" },
                relativeLabel(item.timestamp).takeIf { it.isNotBlank() }
            ).joinToString(" · ")
            Text(
                text = meta,
                color = Zinc400,
                fontSize = WbType.Caption,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f)
            )
        }
        Spacer(modifier = Modifier.height(WbSpace.sm))
        Text(
            text = item.title,
            color = Zinc100,
            fontSize = WbType.Body,
            fontWeight = WbType.Strong,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis
        )
        if (item.subtitle.isNotBlank()) {
            Spacer(modifier = Modifier.height(WbSpace.xxs))
            Text(
                text = item.subtitle,
                color = Zinc400,
                fontSize = WbType.Caption,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis
            )
        }
        if (snoozedView) {
            val label = when {
                item.dismissed -> "Dismissed"
                else -> relativeLabel(item.snoozedUntil).let { if (it.isBlank()) "Snoozed" else "Snoozed · back $it" }
            }
            Spacer(modifier = Modifier.height(WbSpace.xs))
            Text(text = label, color = Zinc400, fontSize = WbType.Caption)
        }

        if (replyOpen) {
            Spacer(modifier = Modifier.height(WbSpace.sm))
            Row(verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    value = replyText,
                    onValueChange = onReplyTextChange,
                    placeholder = { Text("Reply to the session…", fontSize = WbType.Body) },
                    shape = WbRadius.Small,
                    colors = wbTextFieldColors(),
                    maxLines = 4,
                    modifier = Modifier.weight(1f)
                )
                IconButton(onClick = onSendReply, enabled = !busy && replyText.isNotBlank()) {
                    Icon(
                        Icons.AutoMirrored.Filled.Send,
                        contentDescription = "Send reply",
                        tint = if (replyText.isNotBlank()) Indigo400 else Zinc500
                    )
                }
            }
        }

        Spacer(modifier = Modifier.height(WbSpace.sm))
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
        ) {
            if (snoozedView) {
                ActionChip("Restore", enabled = !busy, onClick = onRestore)
            } else {
                if (item.kind == "run_waiting" && !item.runId.isNullOrBlank()) {
                    ActionChip(if (replyOpen) "Cancel reply" else "Reply", enabled = !busy, highlight = true, onClick = onToggleReply)
                }
                if (item.kind == "mcp_confirmation" && !item.token.isNullOrBlank()) {
                    ActionChip("Approve", enabled = !busy, highlight = true, onClick = onApprove)
                    ActionChip("Deny", enabled = !busy, danger = true, onClick = onDeny)
                }
                if (item.kind == "pr_failing_ci" && !item.projectId.isNullOrBlank() && item.prNumber != null) {
                    ActionChip("Rerun CI", enabled = !busy, highlight = true, onClick = onRerunCi)
                }
                ActionChip("Snooze 1h", enabled = !busy, onClick = onSnoozeHour)
                ActionChip("Tomorrow", enabled = !busy, onClick = onSnoozeTomorrow)
                ActionChip("Dismiss", enabled = !busy, onClick = onDismiss)
            }
        }
    }
}

@Composable
internal fun ActionChip(
    label: String,
    enabled: Boolean = true,
    highlight: Boolean = false,
    danger: Boolean = false,
    onClick: () -> Unit
) {
    val bg = when {
        !enabled -> Zinc850
        highlight -> Indigo500
        danger -> Rose400.copy(alpha = 0.12f)
        else -> Zinc850
    }
    val border = when {
        !enabled -> Zinc800
        highlight -> Indigo500
        danger -> Rose400.copy(alpha = 0.45f)
        else -> Zinc700
    }
    val fg = when {
        !enabled -> Zinc500
        highlight -> com.workbench.mobile.ui.OnAccent
        danger -> Rose400
        else -> Zinc100
    }
    Box(
        modifier = Modifier
            .clip(WbRadius.Small)
            .background(bg)
            .border(1.dp, border, WbRadius.Small)
            .minimumInteractiveComponentSize()
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = WbSpace.md, vertical = WbSpace.sm),
        contentAlignment = Alignment.Center
    ) {
        Text(
            text = label,
            color = fg,
            fontSize = WbType.Caption,
            fontWeight = if (highlight || danger) WbType.Strong else WbType.Regular
        )
    }
}
