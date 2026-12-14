package com.workbench.mobile

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.RemoteInput
import com.workbench.mobile.api.WorkbenchApi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

/**
 * Handles the buttons on alert notifications: calls the Workbench API, then updates the
 * notification (confirmation or failure text) or cancels it. Merge is intentionally not handled.
 */
class NotificationActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != AttentionNotifier.ACTION_NOTIF) return
        val payload = intent.getStringExtra(AttentionNotifier.EXTRA_PAYLOAD)
            ?.let(AttentionNotifier::decode) ?: return
        val type = runCatching {
            NotifActionType.valueOf(intent.getStringExtra(AttentionNotifier.EXTRA_ACTION_TYPE).orEmpty())
        }.getOrNull() ?: return
        val optionIndex = intent.getIntExtra(AttentionNotifier.EXTRA_OPTION_INDEX, -1)
        val replyText = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(AttentionNotifier.KEY_REPLY_TEXT)
        val app = context.applicationContext
        val pending = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                handle(app, payload, type, optionIndex, replyText)
            } finally {
                pending.finish()
            }
        }
    }

    private suspend fun handle(
        ctx: Context,
        p: NotifPayload,
        type: NotifActionType,
        optionIndex: Int,
        replyText: CharSequence?
    ) {
        val spec = NotificationActionLogic.actionsFor(p).firstOrNull {
            it.type == type && (type != NotifActionType.OPTION || it.optionIndex == optionIndex)
        } ?: NotifActionSpec(type, type.name.lowercase().replace('_', ' '), optionIndex)
        try {
            val api = apiFor(ctx) ?: throw IllegalStateException("No Workbench server configured")
            when (type) {
                NotifActionType.OPTION -> {
                    val r = NotificationActionLogic.optionReply(p.options, optionIndex)
                        ?: throw IllegalStateException("Option no longer available")
                    api.replyRun(p.runId ?: error("Missing run"), r.message, r.optionIndices)
                }
                NotifActionType.REPLY -> {
                    val r = NotificationActionLogic.buildReply(replyText, p.options)
                        ?: throw IllegalStateException("Empty reply")
                    api.replyRun(p.runId ?: error("Missing run"), r.message, r.optionIndices)
                }
                NotifActionType.APPROVE -> api.mcpApprove(p.token ?: error("Missing token"))
                NotifActionType.DENY -> api.mcpDeny(p.token ?: error("Missing token"))
                NotifActionType.RERUN_FAILED ->
                    api.rerunFailedChecks(p.projectId ?: error("Missing project"), p.prNumber ?: error("Missing PR"), null)
                NotifActionType.SNOOZE -> api.snoozeAttention(p.key, NotificationActionLogic.SNOOZE_MINUTES)
                NotifActionType.DISMISS -> api.dismissAttention(p.key)
            }
            if (NotificationActionLogic.cancelsNotification(type)) {
                AttentionNotifier.cancel(ctx, p)
            } else {
                AttentionNotifier.post(
                    ctx, p,
                    statusLine = NotificationActionLogic.feedbackText(spec, p.prNumber, success = true),
                    withActions = false
                )
            }
        } catch (e: Exception) {
            AttentionNotifier.post(
                ctx, p,
                statusLine = NotificationActionLogic.feedbackText(spec, p.prNumber, success = false, error = e.message)
            )
        }
    }

    private fun apiFor(ctx: Context): WorkbenchApi? {
        val store = ProfileStore(ctx)
        val profile = store.getActiveProfile()
        val baseUrl = store.getLastActiveRouteUrl() ?: profile?.routes?.firstOrNull()?.url
        if (baseUrl.isNullOrBlank()) return null
        return WorkbenchApi(baseUrl, profile?.token.orEmpty())
    }
}
