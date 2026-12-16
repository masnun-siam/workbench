package com.workbench.mobile

import com.workbench.mobile.api.GitFileChange
import org.junit.Assert.assertEquals
import org.junit.Test

class GitUsageLogicTest {
    private val now = java.time.Instant.parse("2026-12-16T10:00:00Z").toEpochMilli()

    @Test
    fun groupsFilesLikeTheWebPanel() {
        val files = listOf(
            GitFileChange(path = "a", index = "M", worktree = "."),
            GitFileChange(path = "b", index = ".", worktree = "M"),
            GitFileChange(path = "c", index = "M", worktree = "M"),
            GitFileChange(path = "d", index = "?", worktree = "?", untracked = true),
            GitFileChange(path = "e", index = "U", worktree = "U", conflicted = true)
        )
        val g = GitUsageLogic.groupFiles(files)
        assertEquals(listOf("e"), g.conflicts.map { it.path })
        assertEquals(listOf("a", "c"), g.staged.map { it.path })
        assertEquals(listOf("b", "c", "d"), g.unstaged.map { it.path })
    }

    @Test
    fun statusLetterPicksTheRightColumn() {
        val f = GitFileChange(path = "c", index = "A", worktree = "M")
        assertEquals("A", GitUsageLogic.statusLetter(f, staged = true))
        assertEquals("M", GitUsageLogic.statusLetter(f, staged = false))
        assertEquals("?", GitUsageLogic.statusLetter(GitFileChange(untracked = true), staged = false))
    }

    @Test
    fun resetsLabelFormats() {
        assertEquals("not started", GitUsageLogic.resetsLabel(null, now))
        assertEquals("resetting", GitUsageLogic.resetsLabel("2026-12-16T09:59:00Z", now))
        assertEquals("resets 12m", GitUsageLogic.resetsLabel("2026-12-16T10:12:00Z", now))
        assertEquals("resets 3h 5m", GitUsageLogic.resetsLabel("2026-12-16T13:05:00Z", now))
        assertEquals("resets 2d 4h", GitUsageLogic.resetsLabel("2026-12-18T14:00:00+00:00", now))
    }

    @Test
    fun severityAndPct() {
        assertEquals(GitUsageLogic.Severity.OK, GitUsageLogic.severity(10.0, 75.0, 90.0))
        assertEquals(GitUsageLogic.Severity.WARNING, GitUsageLogic.severity(75.0, 75.0, 90.0))
        assertEquals(GitUsageLogic.Severity.CRITICAL, GitUsageLogic.severity(95.0, 75.0, 90.0))
        assertEquals(50.0, GitUsageLogic.pctOf(5.0, 10.0), 0.001)
        assertEquals(100.0, GitUsageLogic.pctOf(1.0, 0.0), 0.001)
        assertEquals(0.0, GitUsageLogic.pctOf(0.0, 0.0), 0.001)
    }

    @Test
    fun agoFormats() {
        assertEquals("never", GitUsageLogic.ago(null, now))
        assertEquals("just now", GitUsageLogic.ago("2026-12-16T09:59:50Z", now))
        assertEquals("5m ago", GitUsageLogic.ago("2026-12-16T09:55:00Z", now))
        assertEquals("2h ago", GitUsageLogic.ago("2026-12-16T08:00:00Z", now))
    }
}
