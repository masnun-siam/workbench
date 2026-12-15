package com.workbench.mobile.widget

import com.workbench.mobile.api.AttentionItem
import com.workbench.mobile.api.AttentionSnapshot
import com.workbench.mobile.api.RunRecord
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WidgetModelTest {
    private fun item(k: String, kind: String, run: String? = null, snoozed: String? = null, dismissed: Boolean = false) =
        AttentionItem(key = k, kind = kind, title = "t-$k", runId = run, snoozedUntil = snoozed, dismissed = dismissed, projectId = "proj")

    @Test fun takesTopThreeLiveItemsInOrder() {
        val items = listOf(
            item("a", "run_waiting", "r1"), item("b", "run_failed", dismissed = true),
            item("c", "pr_needs_review"), item("d", "tsk_blocked", snoozed = "2099"),
            item("e", "coordinator_stall"), item("f", "run_failed"), item("g", "run_failed")
        )
        assertEquals(listOf("a", "c", "e"), WidgetModel.topItems(items, max = 3).map { it.key })
        assertEquals(listOf("a", "c", "e", "f", "g"), WidgetModel.topItems(items).map { it.key })
    }

    @Test fun iconsByKind() {
        assertEquals(WidgetIcon.WAITING, WidgetModel.iconFor("run_waiting"))
        assertEquals(WidgetIcon.FAILED, WidgetModel.iconFor("pr_failing_ci"))
        assertEquals(WidgetIcon.PR, WidgetModel.iconFor("pr_needs_review"))
        assertEquals(WidgetIcon.TASK, WidgetModel.iconFor("tsk_blocked"))
        assertEquals(WidgetIcon.ALERT, WidgetModel.iconFor("something_new"))
    }

    @Test fun destinations() {
        assertEquals(WidgetDestination("RUNS", runId = "r1"), WidgetModel.destinationFor(WidgetItem(kind = "run_waiting", runId = "r1")))
        assertEquals(WidgetDestination("PR_REVIEW", projectId = "p"), WidgetModel.destinationFor(WidgetItem(kind = "pr_needs_review", projectId = "p")))
        assertEquals("TASKS", WidgetModel.destinationFor(WidgetItem(kind = "tsk_blocked")).tab)
        assertEquals("ATTENTION", WidgetModel.destinationFor(WidgetItem(kind = "x")).tab)
    }

    @Test fun modes() {
        assertEquals(WidgetMode.NOT_PAIRED, WidgetModel.mode(WidgetState(updatedAtMs = 1), paired = false))
        assertEquals(WidgetMode.NO_DATA, WidgetModel.mode(null, paired = true))
        assertEquals(WidgetMode.EMPTY, WidgetModel.mode(WidgetState(updatedAtMs = 1), paired = true))
        assertEquals(WidgetMode.ITEMS, WidgetModel.mode(WidgetState(items = listOf(WidgetItem("k")), updatedAtMs = 1), paired = true))
    }

    @Test fun offlineWhenFlaggedOrStale() {
        val now = 100_000_000L
        assertFalse(WidgetModel.isOffline(WidgetState(updatedAtMs = now - 1000), now))
        assertTrue(WidgetModel.isOffline(WidgetState(updatedAtMs = now - 1000, offline = true), now))
        assertTrue(WidgetModel.isOffline(WidgetState(updatedAtMs = now - WidgetModel.STALE_AFTER_MS - 1), now))
        assertFalse(WidgetModel.isOffline(null, now))
    }

    @Test fun stateRoundTripsAndSnapshotConversion() {
        val snap = AttentionSnapshot(items = listOf(item("a", "run_waiting", "r1")), activeCount = 4)
        val st = WidgetModel.fromSnapshot(snap, 42L)
        assertEquals(4, st.totalCount)
        assertFalse(st.offline)
        assertEquals(st, WidgetModel.decode(WidgetModel.encode(st)))
        assertNull(WidgetModel.decode("garbage"))
    }

    @Test fun oldPersistedJsonStillDecodes() {
        val old = """{"items":[{"key":"k","title":"T","kind":"run_waiting","runId":"r","projectId":null}],"totalCount":2,"updatedAtMs":5,"offline":false}"""
        val st = WidgetModel.decode(old)!!
        assertEquals("info", st.items.single().severity)
        assertTrue(st.runs.isEmpty())
        assertEquals(2, st.totalCount)
    }

    @Test fun snapshotKeepsRunsAndCopiesMeta() {
        val prev = WidgetState(runs = listOf(WidgetRun("r1")), runsUpdatedAtMs = 9)
        val snap = AttentionSnapshot(items = listOf(AttentionItem(key = "a", kind = "pr_x", severity = "urgent", projectName = "api", timestamp = "t")))
        val st = WidgetModel.fromSnapshot(snap, 1L, prev)
        assertEquals(prev.runs, st.runs)
        assertEquals("urgent", st.items.single().severity)
        assertEquals("api", st.items.single().projectName)
    }

    @Test fun tonesAndWorst() {
        assertEquals(WidgetTone.URGENT, WidgetModel.toneFor("urgent"))
        assertEquals(WidgetTone.WARNING, WidgetModel.toneFor("warning"))
        assertEquals(WidgetTone.ACTION, WidgetModel.toneFor("action"))
        assertEquals(WidgetTone.INFO, WidgetModel.toneFor("whatever"))
        assertEquals(WidgetTone.WARNING, WidgetModel.worstTone(listOf(WidgetItem(severity = "info"), WidgetItem(severity = "warning"))))
        assertNull(WidgetModel.worstTone(emptyList()))
    }

    @Test fun activeRunsOrderedByPhaseThenNewest() {
        val runs = listOf(
            RunRecord(id = "done", status = "completed", createdAt = "2026-01-01 10:00:00"),
            RunRecord(id = "old-run", status = "running", createdAt = "2026-01-01 09:00:00"),
            RunRecord(id = "new-run", status = "running", createdAt = "2026-01-01 11:00:00"),
            RunRecord(id = "failed", status = "failed", createdAt = "2026-01-01 12:00:00"),
            RunRecord(id = "ask", status = "waiting_for_input", createdAt = "2026-01-01 08:00:00"),
            RunRecord(id = "term", status = "interactive", activity = "blocked", createdAt = "2026-01-01 07:00:00")
        )
        assertEquals(listOf("ask", "term", "new-run", "old-run", "failed"), WidgetModel.activeRuns(runs).map { it.id })
        val st = WidgetModel.withRuns(null, runs, 3L)
        assertEquals(4, st.activeRunCount)
        assertEquals(3L, st.runsUpdatedAtMs)
    }

    @Test fun shortAgeAndParsing() {
        val now = WidgetModel.parseIsoMs("2026-01-01T12:00:00Z")!!
        assertEquals(now, WidgetModel.parseIsoMs("2026-01-01 12:00:00"))
        assertEquals(now, WidgetModel.parseIsoMs("2026-01-01T14:00:00+02:00"))
        assertEquals("now", WidgetModel.shortAge(now, "2026-01-01T11:59:30Z"))
        assertEquals("5m", WidgetModel.shortAge(now, "2026-01-01T11:55:00Z"))
        assertEquals("3h", WidgetModel.shortAge(now, "2026-01-01T09:00:00Z"))
        assertEquals("2d", WidgetModel.shortAge(now, "2025-12-30T12:00:00Z"))
        assertEquals("", WidgetModel.shortAge(now, "nope"))
    }
}
