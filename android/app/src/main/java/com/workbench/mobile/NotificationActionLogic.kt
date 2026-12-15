package com.workbench.mobile

import com.workbench.mobile.api.AttentionItem
import com.workbench.mobile.api.PendingQuestion
import kotlinx.serialization.Serializable

/** Everything a notification (and the receiver handling its buttons) needs to know about one alert. */
@Serializable
data class NotifPayload(
    val key: String,
    val kind: String,
    val title: String,
    val subtitle: String,
    val runId: String? = null,
    val projectId: String? = null,
    val prNumber: Int? = null,
    val token: String? = null,
    /** Labels of the pending question's options, in server order (empty when none or multi-select). */
    val options: List<String> = emptyList(),
    /** Suggestions for the Reply box, best guess first. */
    val choices: List<String> = emptyList()
)

enum class NotifActionType { OPTION, REPLY, APPROVE, DENY, RERUN_FAILED, SNOOZE, DISMISS }

data class NotifActionSpec(
    val type: NotifActionType,
    val label: String,
    /** Index into [NotifPayload.options] for [NotifActionType.OPTION], else -1. */
    val optionIndex: Int = -1
)

/** What a reply sends: same shape RunsScreen uses (`message` plus `option_indices`). */
data class ReplyPayload(val message: String, val optionIndices: List<Int>)

sealed interface NotifDeepLink {
    data class Run(val runId: String) : NotifDeepLink
    data class Pr(val projectId: String, val number: Int) : NotifDeepLink
    data object Ask : NotifDeepLink
    data object Attention : NotifDeepLink
}

/** Pure notification logic, kept free of Android types so it can be unit-tested on the JVM. */
object NotificationActionLogic {
    const val MAX_VISIBLE_ACTIONS = 3
    const val MAX_OPTION_BUTTONS = 3
    const val MAX_CHOICES = 5
    const val SNOOZE_MINUTES = 60

    fun fromItem(item: AttentionItem, options: List<String> = emptyList()): NotifPayload = NotifPayload(
        key = item.key,
        kind = item.kind,
        title = item.title.ifBlank { "Workbench Alert" },
        subtitle = item.subtitle.ifBlank { "Action needed" },
        runId = item.runId?.takeIf { it.isNotBlank() },
        projectId = item.projectId?.takeIf { it.isNotBlank() },
        prNumber = item.prNumber,
        token = item.token?.takeIf { it.isNotBlank() },
        options = options
    )

    /** Option labels of the question awaiting an answer; empty for multi-select (needs a submit step). */
    fun answerableOptions(pq: PendingQuestion): List<String> {
        val active = pq.questions.getOrNull(pq.current)
        val multi = active?.multiSelect ?: pq.multiSelect
        if (multi) return emptyList()
        val opts = active?.options?.takeIf { it.isNotEmpty() } ?: pq.options
        return opts.map { it.label }.filter { it.isNotBlank() }
    }

    /** Every action this alert supports, in display priority order. Never contains a merge action. */
    fun actionsFor(p: NotifPayload): List<NotifActionSpec> {
        val out = mutableListOf<NotifActionSpec>()
        when (p.kind) {
            "run_waiting" -> if (p.runId != null) {
                p.options.take(MAX_OPTION_BUTTONS).forEachIndexed { i, label ->
                    out += NotifActionSpec(NotifActionType.OPTION, label, i)
                }
                out += NotifActionSpec(NotifActionType.REPLY, "Reply")
            }
            "mcp_confirmation" -> if (p.token != null) {
                out += NotifActionSpec(NotifActionType.APPROVE, "Approve")
                out += NotifActionSpec(NotifActionType.DENY, "Deny")
            }
            "pr_failing_ci" -> if (p.projectId != null && p.prNumber != null) {
                out += NotifActionSpec(NotifActionType.RERUN_FAILED, "Rerun failed")
            }
        }
        out += NotifActionSpec(NotifActionType.SNOOZE, "Snooze 1h")
        out += NotifActionSpec(NotifActionType.DISMISS, "Dismiss")
        return out
    }

    /**
     * Android shows at most [MAX_VISIBLE_ACTIONS] notification buttons. Trim by dropping
     * Dismiss, then Snooze, then trailing option buttons; Reply/Approve/Deny/Rerun always stay.
     */
    fun visibleActions(all: List<NotifActionSpec>, max: Int = MAX_VISIBLE_ACTIONS): List<NotifActionSpec> {
        val out = all.toMutableList()
        val dropOrder = listOf(NotifActionType.DISMISS, NotifActionType.SNOOZE, NotifActionType.OPTION)
        while (out.size > max) {
            val victim = dropOrder.firstNotNullOfOrNull { t -> out.indexOfLast { it.type == t }.takeIf { it >= 0 } }
                ?: break
            out.removeAt(victim)
        }
        return out
    }

    fun actionsToShow(p: NotifPayload): List<NotifActionSpec> = visibleActions(actionsFor(p))

    /** Reply box suggestions: the server's likely answer first, then the option labels, deduplicated. */
    fun replyChoices(options: List<String>, likelyOption: String?): List<String> =
        (listOfNotNull(likelyOption?.takeIf { it.isNotBlank() }) + options)
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .distinctBy { it.lowercase() }
            .take(MAX_CHOICES)

    /** Typed text that matches an option label is sent as that option pick, otherwise as free text. */
    fun buildReply(text: CharSequence?, options: List<String>): ReplyPayload? {
        val t = text?.toString()?.trim().orEmpty()
        if (t.isEmpty()) return null
        val idx = options.indexOfFirst { it.trim().equals(t, ignoreCase = true) }
        return if (idx >= 0) ReplyPayload(options[idx], listOf(idx)) else ReplyPayload(t, emptyList())
    }

    fun optionReply(options: List<String>, index: Int): ReplyPayload? {
        val label = options.getOrNull(index) ?: return null
        return ReplyPayload(label, listOf(index))
    }

    fun deepLinkFor(p: NotifPayload): NotifDeepLink = when {
        p.kind == "mcp_confirmation" -> NotifDeepLink.Ask
        p.runId != null -> NotifDeepLink.Run(p.runId)
        p.kind == "notification" -> NotifDeepLink.Ask
        p.projectId != null && p.prNumber != null -> NotifDeepLink.Pr(p.projectId, p.prNumber)
        else -> NotifDeepLink.Attention
    }

    /** Terminal outcome of an action: the text shown on the notification afterwards. */
    fun feedbackText(spec: NotifActionSpec, prNumber: Int?, success: Boolean, error: String? = null): String {
        if (!success) {
            val why = error?.trim()?.takeIf { it.isNotEmpty() }?.let { if (it.length > 120) it.take(120) + "…" else it }
            return "Failed: ${spec.label.lowercase()}" + (why?.let { " ($it)" } ?: "") + ". Tap to open."
        }
        return when (spec.type) {
            NotifActionType.OPTION -> "Sent: ${spec.label}"
            NotifActionType.REPLY -> "Reply sent"
            NotifActionType.APPROVE -> "Approved"
            NotifActionType.DENY -> "Denied"
            NotifActionType.RERUN_FAILED -> "Re-running failed checks" + (prNumber?.let { " on PR #$it" } ?: "")
            NotifActionType.SNOOZE -> "Snoozed for 1 hour"
            NotifActionType.DISMISS -> "Dismissed"
        }
    }

    /** Snooze and Dismiss remove the alert; other actions leave a short confirmation behind. */
    fun cancelsNotification(type: NotifActionType): Boolean =
        type == NotifActionType.SNOOZE || type == NotifActionType.DISMISS
}
