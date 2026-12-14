package com.workbench.mobile.widget

import com.workbench.mobile.api.AttentionItem
import com.workbench.mobile.api.AttentionSnapshot
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

enum class WidgetIcon { WAITING, FAILED, PR, TASK, ALERT }

@Serializable
data class WidgetItem(
    val key: String = "",
    val title: String = "",
    val kind: String = "",
    val runId: String? = null,
    val projectId: String? = null
)

/** Everything the widget needs to render; persisted as JSON in the widget prefs. No secrets. */
@Serializable
data class WidgetState(
    val items: List<WidgetItem> = emptyList(),
    val totalCount: Int = 0,
    val updatedAtMs: Long = 0L,
    val offline: Boolean = false
)

enum class WidgetMode { NOT_PAIRED, NO_DATA, EMPTY, ITEMS }

/** Where a tap should land inside the app; `tab` is a MainActivity `WbTab` enum name. */
data class WidgetDestination(val tab: String, val runId: String? = null, val projectId: String? = null)

object WidgetModel {
    const val MAX_ITEMS = 3
    const val STALE_AFTER_MS = 45 * 60_000L
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }

    fun iconFor(kind: String): WidgetIcon = when {
        kind == "run_waiting" -> WidgetIcon.WAITING
        kind == "run_failed" || kind == "run_unhealthy" || kind == "pr_failing_ci" ||
            kind == "coordinator_stall" -> WidgetIcon.FAILED
        kind.startsWith("pr_") -> WidgetIcon.PR
        kind.startsWith("tsk_") -> WidgetIcon.TASK
        else -> WidgetIcon.ALERT
    }

    fun destinationFor(item: WidgetItem): WidgetDestination = when {
        !item.runId.isNullOrBlank() -> WidgetDestination("RUNS", runId = item.runId)
        item.kind.startsWith("pr_") -> WidgetDestination("PR_REVIEW", projectId = item.projectId)
        item.kind.startsWith("tsk_") -> WidgetDestination("TASKS", projectId = item.projectId)
        item.kind == "coordinator_stall" -> WidgetDestination("RUNS")
        else -> WidgetDestination("ATTENTION")
    }

    /** Top [MAX_ITEMS] live items in server order (the server already sorts by severity). */
    fun topItems(items: List<AttentionItem>, max: Int = MAX_ITEMS): List<WidgetItem> =
        items.asSequence()
            .filter { !it.dismissed && it.snoozedUntil.isNullOrBlank() }
            .take(max)
            .map { WidgetItem(it.key, it.title.ifBlank { it.kind }, it.kind, it.runId, it.projectId) }
            .toList()

    fun fromSnapshot(snapshot: AttentionSnapshot, nowMs: Long): WidgetState =
        WidgetState(
            items = topItems(snapshot.items),
            totalCount = snapshot.activeCount,
            updatedAtMs = nowMs,
            offline = false
        )

    fun mode(state: WidgetState?, paired: Boolean): WidgetMode = when {
        !paired -> WidgetMode.NOT_PAIRED
        state == null || state.updatedAtMs == 0L -> WidgetMode.NO_DATA
        state.items.isEmpty() -> WidgetMode.EMPTY
        else -> WidgetMode.ITEMS
    }

    /** Offline when the last refresh failed, or the data is too old to trust as "live". */
    fun isOffline(state: WidgetState?, nowMs: Long): Boolean =
        state != null && (state.offline || (state.updatedAtMs > 0 && nowMs - state.updatedAtMs > STALE_AFTER_MS))

    fun encode(state: WidgetState): String = json.encodeToString(WidgetState.serializer(), state)

    fun decode(raw: String?): WidgetState? =
        if (raw.isNullOrBlank()) null
        else runCatching { json.decodeFromString(WidgetState.serializer(), raw) }.getOrNull()
}
