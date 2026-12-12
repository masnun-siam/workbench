package com.workbench.mobile.ui.screens

import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.workbench.mobile.api.ScheduledRoutine
import com.workbench.mobile.api.WorkbenchApi
import com.workbench.mobile.ui.EmptyBox
import com.workbench.mobile.ui.ErrorBanner
import com.workbench.mobile.ui.FilterChipPill
import com.workbench.mobile.ui.Indigo500
import com.workbench.mobile.ui.LoadingBox
import com.workbench.mobile.ui.SectionLabel
import com.workbench.mobile.ui.StatusPill
import com.workbench.mobile.ui.WbCard
import com.workbench.mobile.ui.Zinc100
import com.workbench.mobile.ui.Zinc400
import com.workbench.mobile.ui.Zinc500
import com.workbench.mobile.ui.Zinc700
import com.workbench.mobile.ui.Zinc900
import kotlinx.coroutines.launch

private fun scheduleLabel(r: ScheduledRoutine): String = when (r.schedulePreset) {
    "daily" -> "Daily"
    "weekdays" -> "Weekdays"
    "weekly" -> "Weekly"
    "monthly" -> "Monthly"
    else -> "Cron"
} + if (r.cronExpr.isNotBlank()) " · ${r.cronExpr}" else ""

private fun routineTarget(r: ScheduledRoutine): String = when (r.kind) {
    "slack" -> "Slack → ${r.slackRecipientLabel?.takeIf { it.isNotBlank() } ?: "recipient"}"
    "skill" -> "Skill ${r.skillId.orEmpty()}"
    "make" -> "make ${r.makeTarget.orEmpty()}"
    else -> "Prompt"
}

/**
 * A light mobile view of scheduled routines: see what's scheduled, pause/resume it, or run it now.
 * Creating and editing routines stays on the web.
 */
@Composable
fun SchedulesScreen(
    api: WorkbenchApi,
    onOpenRun: (String) -> Unit,
    onToast: (String) -> Unit
) {
    val scope = rememberCoroutineScope()
    var routines by remember { mutableStateOf(api.peekCache<List<ScheduledRoutine>>("/api/schedules")) }
    var loading by remember { mutableStateOf(routines == null) }
    var error by remember { mutableStateOf<String?>(null) }
    var busyId by remember { mutableStateOf<String?>(null) }
    var filter by remember { mutableStateOf("all") }

    suspend fun load() {
        try {
            routines = api.listSchedules()
            error = null
        } catch (e: Exception) {
            error = e.message ?: "Failed to load schedules"
        } finally {
            loading = false
        }
    }

    LaunchedEffect(Unit) { load() }

    val all = routines.orEmpty()
    val shown = when (filter) {
        "slack" -> all.filter { it.kind == "slack" }
        "agent" -> all.filter { it.kind != "slack" }
        else -> all
    }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
        contentPadding = PaddingValues(top = 4.dp, bottom = 20.dp)
    ) {
        item {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChipPill("All (${all.size})", filter == "all") { filter = "all" }
                FilterChipPill("Agent", filter == "agent") { filter = "agent" }
                FilterChipPill("Slack", filter == "slack") { filter = "slack" }
                Spacer(modifier = Modifier.weight(1f))
                IconButton(onClick = { scope.launch { load() } }) {
                    Icon(Icons.Default.Refresh, contentDescription = "Refresh", tint = Zinc400, modifier = Modifier.size(20.dp))
                }
            }
        }
        item {
            Text(
                "Pause, resume or run a routine now. Create and edit routines on the web.",
                color = Zinc500,
                fontSize = 11.sp
            )
        }

        if (error != null) item { ErrorBanner(error!!) }

        if (loading && routines == null) {
            item { LoadingBox("Loading schedules…") }
        } else if (shown.isEmpty()) {
            item { EmptyBox("No scheduled routines") }
        } else {
            val active = shown.filter { it.enabled != 0 }
            val paused = shown.filter { it.enabled == 0 }
            if (active.isNotEmpty()) item { SectionLabel("Active (${active.size})") }
            items(active, key = { it.id }) { r ->
                RoutineCard(r, busyId == r.id, onOpenRun,
                    onToggle = { on -> toggle(scope, api, r, on, { busyId = it }, { routines = routines?.map { x -> if (x.id == it.id) it else x } }, onToast) },
                    onRunNow = { runNow(scope, api, r, { busyId = it }, onToast) { load() } })
            }
            if (paused.isNotEmpty()) item { SectionLabel("Paused (${paused.size})") }
            items(paused, key = { it.id }) { r ->
                RoutineCard(r, busyId == r.id, onOpenRun,
                    onToggle = { on -> toggle(scope, api, r, on, { busyId = it }, { routines = routines?.map { x -> if (x.id == it.id) it else x } }, onToast) },
                    onRunNow = { runNow(scope, api, r, { busyId = it }, onToast) { load() } })
            }
        }
    }
}

private fun toggle(
    scope: kotlinx.coroutines.CoroutineScope,
    api: WorkbenchApi,
    r: ScheduledRoutine,
    on: Boolean,
    setBusy: (String?) -> Unit,
    onUpdated: (ScheduledRoutine) -> Unit,
    onToast: (String) -> Unit
) {
    scope.launch {
        setBusy(r.id)
        try {
            onUpdated(api.setScheduleEnabled(r.id, on))
            onToast(if (on) "Resumed ${r.name}" else "Paused ${r.name}")
        } catch (e: Exception) {
            onToast(e.message ?: "Failed to update ${r.name}")
        } finally {
            setBusy(null)
        }
    }
}

private fun runNow(
    scope: kotlinx.coroutines.CoroutineScope,
    api: WorkbenchApi,
    r: ScheduledRoutine,
    setBusy: (String?) -> Unit,
    onToast: (String) -> Unit,
    reload: suspend () -> Unit
) {
    scope.launch {
        setBusy(r.id)
        try {
            api.runScheduleNow(r.id)
            onToast("Started ${r.name}")
            reload()
        } catch (e: Exception) {
            onToast(e.message ?: "Failed to run ${r.name}")
        } finally {
            setBusy(null)
        }
    }
}

@Composable
private fun RoutineCard(
    r: ScheduledRoutine,
    busy: Boolean,
    onOpenRun: (String) -> Unit,
    onToggle: (Boolean) -> Unit,
    onRunNow: () -> Unit
) {
    val enabled = r.enabled != 0
    WbCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = r.name,
                    color = if (enabled) Zinc100 else Zinc400,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Text(
                    text = "${routineTarget(r)} · ${scheduleLabel(r)}",
                    color = Zinc500,
                    fontSize = 11.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            Switch(
                checked = enabled,
                enabled = !busy,
                onCheckedChange = onToggle,
                colors = SwitchDefaults.colors(
                    checkedTrackColor = Indigo500,
                    uncheckedTrackColor = Zinc900,
                    uncheckedBorderColor = Zinc700
                )
            )
        }
        if (r.description.isNotBlank()) {
            Spacer(modifier = Modifier.height(4.dp))
            Text(text = r.description, color = Zinc400, fontSize = 12.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        Spacer(modifier = Modifier.height(8.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            val next = if (enabled) relativeLabel(r.nextRunAt) else ""
            val last = relativeLabel(r.lastRunAt)
            Text(
                text = listOfNotNull(
                    next.takeIf { it.isNotBlank() }?.let { "Next $it" },
                    last.takeIf { it.isNotBlank() }?.let { "Last $it" }
                ).joinToString(" · ").ifBlank { if (enabled) "Not run yet" else "Paused" },
                color = Zinc500,
                fontSize = 11.sp,
                modifier = Modifier.weight(1f)
            )
            r.lastStatus?.takeIf { it.isNotBlank() }?.let { StatusPill(it) }
        }
        Spacer(modifier = Modifier.height(8.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            ActionChip("Run now", enabled = !busy, highlight = true, onClick = onRunNow)
            if (!r.lastRunId.isNullOrBlank() && r.kind != "slack" && r.kind != "make") {
                ActionChip("Last run", enabled = !busy) { onOpenRun(r.lastRunId) }
            }
        }
    }
}
