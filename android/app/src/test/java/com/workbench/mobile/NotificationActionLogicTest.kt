package com.workbench.mobile

import com.workbench.mobile.api.PendingQuestion
import com.workbench.mobile.api.QuestionItem
import com.workbench.mobile.api.QuestionOption
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NotificationActionLogicTest {
    private fun payload(kind: String, options: List<String> = emptyList()) = NotifPayload(
        key = "k", kind = kind, title = "t", subtitle = "s",
        runId = "run1", projectId = "proj1", prNumber = 7, token = "tok", options = options
    )

    private fun types(p: NotifPayload) = NotificationActionLogic.actionsFor(p).map { it.type }

    @Test fun runWaitingGetsOptionsReplySnoozeDismiss() {
        val p = payload("run_waiting", listOf("A", "B", "C", "D"))
        assertEquals(
            listOf(
                NotifActionType.OPTION, NotifActionType.OPTION, NotifActionType.OPTION,
                NotifActionType.REPLY, NotifActionType.SNOOZE, NotifActionType.DISMISS
            ),
            types(p)
        )
        assertEquals(listOf(0, 1, 2), NotificationActionLogic.actionsFor(p).filter { it.type == NotifActionType.OPTION }.map { it.optionIndex })
    }

    @Test fun runWaitingWithoutOptionsStillCanReply() {
        assertEquals(
            listOf(NotifActionType.REPLY, NotifActionType.SNOOZE, NotifActionType.DISMISS),
            types(payload("run_waiting"))
        )
    }

    @Test fun mcpConfirmationGetsApproveDeny() {
        assertEquals(
            listOf(NotifActionType.APPROVE, NotifActionType.DENY, NotifActionType.SNOOZE, NotifActionType.DISMISS),
            types(payload("mcp_confirmation"))
        )
        assertEquals(listOf(NotifActionType.SNOOZE, NotifActionType.DISMISS), types(payload("mcp_confirmation").copy(token = null)))
    }

    @Test fun failingCiGetsRerunOnly() {
        assertEquals(
            listOf(NotifActionType.RERUN_FAILED, NotifActionType.SNOOZE, NotifActionType.DISMISS),
            types(payload("pr_failing_ci"))
        )
        assertEquals(listOf(NotifActionType.SNOOZE, NotifActionType.DISMISS), types(payload("pr_failing_ci").copy(prNumber = null)))
    }

    @Test fun otherKindsGetSnoozeAndDismissOnly() {
        for (k in listOf("run_failed", "run_unhealthy", "coordinator_stall", "tsk_blocked", "pr_needs_review")) {
            assertEquals(k, listOf(NotifActionType.SNOOZE, NotifActionType.DISMISS), types(payload(k)))
        }
    }

    @Test fun neverOffersMerge() {
        val kinds = listOf("run_waiting", "mcp_confirmation", "pr_failing_ci", "pr_needs_review", "run_failed")
        for (k in kinds) {
            NotificationActionLogic.actionsFor(payload(k, listOf("A", "B"))).forEach {
                assertFalse(it.label.contains("merge", ignoreCase = true))
            }
        }
        assertTrue(NotifActionType.entries.none { it.name.contains("MERGE") })
    }

    @Test fun visibleActionsCappedAtThreeKeepingPrimaries() {
        val three = NotificationActionLogic.actionsToShow(payload("run_waiting", listOf("A", "B", "C")))
        assertEquals(listOf(NotifActionType.OPTION, NotifActionType.OPTION, NotifActionType.REPLY), three.map { it.type })
        val one = NotificationActionLogic.actionsToShow(payload("run_waiting", listOf("A")))
        assertEquals(listOf(NotifActionType.OPTION, NotifActionType.REPLY, NotifActionType.SNOOZE), one.map { it.type })
        val mcp = NotificationActionLogic.actionsToShow(payload("mcp_confirmation"))
        assertEquals(listOf(NotifActionType.APPROVE, NotifActionType.DENY, NotifActionType.SNOOZE), mcp.map { it.type })
        assertEquals(2, NotificationActionLogic.actionsToShow(payload("run_failed")).size)
    }

    @Test fun replyMatchingOptionIsSentAsPick() {
        val r = NotificationActionLogic.buildReply("  beta ", listOf("Alpha", "Beta"))!!
        assertEquals("Beta", r.message)
        assertEquals(listOf(1), r.optionIndices)
    }

    @Test fun freeTextReplyHasNoIndices() {
        val r = NotificationActionLogic.buildReply("use sqlite", listOf("Alpha", "Beta"))!!
        assertEquals("use sqlite", r.message)
        assertTrue(r.optionIndices.isEmpty())
        assertNull(NotificationActionLogic.buildReply("   ", listOf("Alpha")))
        assertNull(NotificationActionLogic.buildReply(null, emptyList()))
    }

    @Test fun optionReplyUsesIndex() {
        val r = NotificationActionLogic.optionReply(listOf("A", "B"), 1)!!
        assertEquals("B", r.message)
        assertEquals(listOf(1), r.optionIndices)
        assertNull(NotificationActionLogic.optionReply(listOf("A"), 3))
    }

    @Test fun replyChoicesPutHintFirstAndDedupe() {
        assertEquals(listOf("B", "A", "C"), NotificationActionLogic.replyChoices(listOf("A", "B", "C"), "B"))
        assertEquals(listOf("A", "B"), NotificationActionLogic.replyChoices(listOf("A", "B"), null))
        assertEquals(5, NotificationActionLogic.replyChoices(listOf("1", "2", "3", "4", "5", "6", "7"), null).size)
    }

    @Test fun multiSelectQuestionsGetNoOptionButtons() {
        val multi = PendingQuestion(options = listOf(QuestionOption("A"), QuestionOption("B")), multiSelect = true)
        assertTrue(NotificationActionLogic.answerableOptions(multi).isEmpty())
        val single = PendingQuestion(
            questions = listOf(QuestionItem(question = "q", options = listOf(QuestionOption("X"), QuestionOption("Y")))),
            current = 0
        )
        assertEquals(listOf("X", "Y"), NotificationActionLogic.answerableOptions(single))
    }

    @Test fun deepLinks() {
        assertEquals(NotifDeepLink.Ask, NotificationActionLogic.deepLinkFor(payload("mcp_confirmation")))
        assertEquals(NotifDeepLink.Run("run1"), NotificationActionLogic.deepLinkFor(payload("run_waiting")))
        assertEquals(
            NotifDeepLink.Pr("proj1", 7),
            NotificationActionLogic.deepLinkFor(payload("pr_failing_ci").copy(runId = null))
        )
        assertEquals(NotifDeepLink.Attention, NotificationActionLogic.deepLinkFor(payload("tsk_blocked").copy(runId = null, prNumber = null)))
        assertEquals(NotifDeepLink.Ask, NotificationActionLogic.deepLinkFor(payload("notification").copy(runId = null, prNumber = null)))
    }

    @Test fun feedbackText() {
        val approve = NotifActionSpec(NotifActionType.APPROVE, "Approve")
        assertEquals("Approved", NotificationActionLogic.feedbackText(approve, null, true))
        assertEquals(
            "Failed: approve (HTTP 500). Tap to open.",
            NotificationActionLogic.feedbackText(approve, null, false, "HTTP 500")
        )
        assertEquals(
            "Re-running failed checks on PR #7",
            NotificationActionLogic.feedbackText(NotifActionSpec(NotifActionType.RERUN_FAILED, "Rerun failed"), 7, true)
        )
        assertTrue(NotificationActionLogic.cancelsNotification(NotifActionType.DISMISS))
        assertFalse(NotificationActionLogic.cancelsNotification(NotifActionType.APPROVE))
    }
}
