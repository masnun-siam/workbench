package com.workbench.mobile.widget

import com.workbench.mobile.api.AttentionItem
import com.workbench.mobile.api.AttentionSnapshot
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
        assertEquals(listOf("a", "c", "e"), WidgetModel.topItems(items).map { it.key })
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
}
