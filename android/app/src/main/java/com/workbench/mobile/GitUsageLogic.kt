package com.workbench.mobile

import com.workbench.mobile.api.GitFileChange
import java.time.Instant

/** Changed files split the way the web Git panel shows them (web/src/lib/gitPanel.ts). */
data class GitFileGroups(
    val conflicts: List<GitFileChange>,
    val staged: List<GitFileChange>,
    val unstaged: List<GitFileChange>
)

object GitUsageLogic {
    fun groupFiles(files: List<GitFileChange>): GitFileGroups {
        val conflicts = mutableListOf<GitFileChange>()
        val staged = mutableListOf<GitFileChange>()
        val unstaged = mutableListOf<GitFileChange>()
        for (f in files) {
            if (f.conflicted) {
                conflicts += f
            } else {
                if (!f.untracked && f.index != ".") staged += f
                if (f.untracked || f.worktree != ".") unstaged += f
            }
        }
        return GitFileGroups(conflicts, staged, unstaged)
    }

    /** Status letter for a row: the index letter for staged rows, the work-tree letter otherwise. */
    fun statusLetter(f: GitFileChange, staged: Boolean): String = when {
        f.conflicted -> "U"
        f.untracked -> "?"
        staged -> f.index
        else -> f.worktree
    }

    fun statusName(letter: String): String = when (letter) {
        "M" -> "Modified"
        "A" -> "Added"
        "D" -> "Deleted"
        "R" -> "Renamed"
        "C" -> "Copied"
        "T" -> "Type changed"
        "U" -> "Conflict"
        "?" -> "Untracked"
        else -> letter
    }

    /** "resets 2d 4h" / "resets 3h 5m" / "resets 12m" — matches AgentUsageCard on the web. */
    fun resetsLabel(iso: String?, nowMs: Long): String {
        if (iso.isNullOrBlank()) return "not started"
        val at = parseMs(iso) ?: return "not started"
        val mins = Math.round((at - nowMs) / 60_000.0)
        if (mins <= 0) return "resetting"
        val d = mins / 1440
        val h = (mins % 1440) / 60
        val m = mins % 60
        return when {
            d > 0 -> "resets ${d}d ${h}h"
            h > 0 -> "resets ${h}h ${m}m"
            else -> "resets ${m}m"
        }
    }

    /** Short "5m ago" style label; "never" for null. */
    fun ago(iso: String?, nowMs: Long): String {
        val at = iso?.let { parseMs(it) } ?: return "never"
        val secs = ((nowMs - at) / 1000).coerceAtLeast(0)
        return when {
            secs < 45 -> "just now"
            secs < 3600 -> "${(secs + 30) / 60}m ago"
            secs < 86_400 -> "${secs / 3600}h ago"
            else -> "${secs / 86_400}d ago"
        }
    }

    enum class Severity { OK, WARNING, CRITICAL }

    fun severity(pct: Double, warningAt: Double, criticalAt: Double): Severity = when {
        pct >= criticalAt -> Severity.CRITICAL
        pct >= warningAt -> Severity.WARNING
        else -> Severity.OK
    }

    fun pctOf(spend: Double, cap: Double): Double =
        if (cap <= 0) (if (spend > 0) 100.0 else 0.0) else (spend / cap * 100).coerceIn(0.0, 100.0)

    fun parseMs(iso: String): Long? = runCatching { Instant.parse(iso).toEpochMilli() }.getOrNull()
        ?: runCatching { java.time.OffsetDateTime.parse(iso).toInstant().toEpochMilli() }.getOrNull()
}
