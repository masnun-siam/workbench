package com.workbench.mobile.widget

import com.workbench.mobile.api.AttentionItem
import com.workbench.mobile.api.AttentionSnapshot
import com.workbench.mobile.api.RunRecord
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.time.Instant

enum class WidgetIcon { WAITING, FAILED, PR, TASK, ALERT }

/** Visual weight of an attention item; drives the accent color. */
enum class WidgetTone { URGENT, WARNING, ACTION, INFO }

/** Where a run sits for the runs widget, most pressing first. */
enum class RunPhase { NEEDS_INPUT, ACTIVE, QUEUED, FAILED, DONE }

@Serializable
data class WidgetItem(
    val key: String = "",
    val title: String = "",
    val kind: String = "",
    val runId: String? = null,
    val projectId: String? = null,
    val severity: String = "info",
    val projectName: String? = null,
    val timestamp: String = ""
)

@Serializable
data class WidgetRun(
    val id: String = "",
    val title: String = "",
    val status: String = "",
    val activity: String? = null,
    val projectId: String? = null,
    val createdAt: String = "",
    val needsInput: Boolean = false
)

/** Everything the widgets need to render; persisted as JSON in the widget prefs. No secrets. */
@Serializable
data class WidgetState(
    val items: List<WidgetItem> = emptyList(),
    val totalCount: Int = 0,
    val updatedAtMs: Long = 0L,
    val offline: Boolean = false,
    val runs: List<WidgetRun> = emptyList(),
    val activeRunCount: Int = 0,
    val runsUpdatedAtMs: Long = 0L
)

enum class WidgetMode { NOT_PAIRED, NO_DATA, EMPTY, ITEMS }

/** Where a tap should land inside the app; `tab` is a MainActivity `WbTab` enum name. */
data class WidgetDestination(val tab: String, val runId: String? = null, val projectId: String? = null)

object WidgetModel {
    const val MAX_ITEMS = 8
    const val MAX_RUNS = 6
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

    fun toneFor(severity: String): WidgetTone = when (severity.lowercase()) {
        "urgent", "critical", "error" -> WidgetTone.URGENT
        "warning", "warn" -> WidgetTone.WARNING
        "action" -> WidgetTone.ACTION
        else -> WidgetTone.INFO
    }

    /** The most severe tone among [items], or null when there are none. */
    fun worstTone(items: List<WidgetItem>): WidgetTone? =
        items.map { toneFor(it.severity) }.minByOrNull { it.ordinal }

    fun destinationFor(item: WidgetItem): WidgetDestination = when {
        !item.runId.isNullOrBlank() -> WidgetDestination("RUNS", runId = item.runId)
        item.kind.startsWith("pr_") -> WidgetDestination("PR_REVIEW", projectId = item.projectId)
        item.kind.startsWith("tsk_") -> WidgetDestination("TASKS", projectId = item.projectId)
        item.kind == "coordinator_stall" -> WidgetDestination("RUNS")
        else -> WidgetDestination("ATTENTION")
    }

    /** Top [max] live items in server order (the server already sorts by severity). */
    fun topItems(items: List<AttentionItem>, max: Int = MAX_ITEMS): List<WidgetItem> =
        items.asSequence()
            .filter { !it.dismissed && it.snoozedUntil.isNullOrBlank() }
            .take(max)
            .map {
                WidgetItem(
                    key = it.key,
                    title = it.title.ifBlank { it.kind },
                    kind = it.kind,
                    runId = it.runId,
                    projectId = it.projectId,
                    severity = it.severity,
                    projectName = it.projectName?.takeIf { n -> n.isNotBlank() },
                    timestamp = it.timestamp
                )
            }
            .toList()

    fun fromSnapshot(snapshot: AttentionSnapshot, nowMs: Long, previous: WidgetState? = null): WidgetState =
        (previous ?: WidgetState()).copy(
            items = topItems(snapshot.items),
            totalCount = snapshot.activeCount,
            updatedAtMs = nowMs,
            offline = false
        )

    /** Mirrors the Runs screen ranking: waiting on you, then working, queued, failed. */
    fun runPhase(status: String, activity: String?, hasPendingQuestion: Boolean): RunPhase {
        val inTerminal = status == "interactive" || status == "handed_off"
        return when {
            status == "waiting_for_input" || hasPendingQuestion || (inTerminal && activity == "blocked") -> RunPhase.NEEDS_INPUT
            status == "running" || (inTerminal && (activity.isNullOrBlank() || activity == "working")) -> RunPhase.ACTIVE
            status == "queued" -> RunPhase.QUEUED
            status == "failed" -> RunPhase.FAILED
            inTerminal -> RunPhase.ACTIVE
            else -> RunPhase.DONE
        }
    }

    fun phaseOf(run: WidgetRun): RunPhase = runPhase(run.status, run.activity, run.needsInput)

    /** Unfinished runs, most pressing first, newest first within a phase. */
    fun activeRuns(runs: List<RunRecord>, max: Int = MAX_RUNS): List<WidgetRun> =
        runs.asSequence()
            .map {
                WidgetRun(
                    id = it.id,
                    title = it.title.ifBlank { it.prompt.lineSequence().firstOrNull().orEmpty().take(80) }.ifBlank { it.id },
                    status = it.status,
                    activity = it.activity,
                    projectId = it.projectId,
                    createdAt = it.createdAt,
                    needsInput = !it.pendingQuestionJson.isNullOrBlank()
                )
            }
            .filter { phaseOf(it) != RunPhase.DONE }
            .sortedWith(compareBy<WidgetRun> { phaseOf(it).ordinal }.thenByDescending { parseIsoMs(it.createdAt) ?: 0L })
            .take(max)
            .toList()

    fun withRuns(state: WidgetState?, runs: List<RunRecord>, nowMs: Long): WidgetState {
        val active = activeRuns(runs)
        val count = runs.count { runPhase(it.status, it.activity, !it.pendingQuestionJson.isNullOrBlank()).let { p -> p == RunPhase.ACTIVE || p == RunPhase.NEEDS_INPUT } }
        return (state ?: WidgetState()).copy(runs = active, activeRunCount = count, runsUpdatedAtMs = nowMs)
    }

    fun mode(state: WidgetState?, paired: Boolean): WidgetMode = when {
        !paired -> WidgetMode.NOT_PAIRED
        state == null || state.updatedAtMs == 0L -> WidgetMode.NO_DATA
        state.items.isEmpty() -> WidgetMode.EMPTY
        else -> WidgetMode.ITEMS
    }

    /** Offline when the last refresh failed, or the data is too old to trust as "live". */
    fun isOffline(state: WidgetState?, nowMs: Long): Boolean =
        state != null && (state.offline || (state.updatedAtMs > 0 && nowMs - state.updatedAtMs > STALE_AFTER_MS))

    /** Accepts `2026-01-02T03:04:05Z`, offsets, and SQLite's `2026-01-02 03:04:05` (UTC). */
    fun parseIsoMs(iso: String?): Long? {
        if (iso.isNullOrBlank()) return null
        val normalized = if (iso.contains('T')) iso else iso.trim().replace(' ', 'T') + "Z"
        return runCatching { Instant.parse(normalized).toEpochMilli() }.getOrNull()
            ?: runCatching { java.time.OffsetDateTime.parse(normalized).toInstant().toEpochMilli() }.getOrNull()
    }

    /** Compact age for tight rows: "now", "5m", "3h", "2d". Empty when unknown. */
    fun shortAge(nowMs: Long, iso: String?): String {
        val then = parseIsoMs(iso) ?: return ""
        val s = ((nowMs - then) / 1000).coerceAtLeast(0)
        return when {
            s < 60 -> "now"
            s < 3600 -> "${s / 60}m"
            s < 86_400 -> "${s / 3600}h"
            else -> "${s / 86_400}d"
        }
    }

    fun encode(state: WidgetState): String = json.encodeToString(WidgetState.serializer(), state)

    fun decode(raw: String?): WidgetState? =
        if (raw.isNullOrBlank()) null
        else runCatching { json.decodeFromString(WidgetState.serializer(), raw) }.getOrNull()
}
