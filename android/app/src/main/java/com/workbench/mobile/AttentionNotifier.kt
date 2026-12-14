package com.workbench.mobile

import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/** Builds and posts the actionable alert notification. */
object AttentionNotifier {
    const val KEY_REPLY_TEXT = "wb_reply_text"
    const val EXTRA_PAYLOAD = "wb_payload"
    const val EXTRA_ACTION_TYPE = "wb_action_type"
    const val EXTRA_OPTION_INDEX = "wb_option_index"
    const val ACTION_NOTIF = "com.workbench.mobile.NOTIFICATION_ACTION"
    private const val FEEDBACK_TIMEOUT_MS = 6_000L

    private val json = Json { ignoreUnknownKeys = true }

    fun notifId(key: String): Int = key.hashCode() and 0x7fffffff

    fun encode(p: NotifPayload): String = json.encodeToString(p)
    fun decode(s: String): NotifPayload? = runCatching { json.decodeFromString<NotifPayload>(s) }.getOrNull()

    /**
     * Posts (or updates) the alert. [statusLine] replaces the body text; [withActions]=false
     * leaves a plain confirmation that clears itself shortly after.
     */
    fun post(
        ctx: Context,
        p: NotifPayload,
        statusLine: String? = null,
        withActions: Boolean = true,
        quiet: Boolean = false
    ) {
        val id = notifId(p.key)
        val body = statusLine ?: p.subtitle
        val b = NotificationCompat.Builder(ctx, AttentionNotificationService.CHANNEL_ALERTS)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(p.title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setOnlyAlertOnce(quiet || statusLine != null)
            .setContentIntent(contentIntent(ctx, p, id))

        if (withActions) {
            val payloadJson = encode(p)
            for (spec in NotificationActionLogic.actionsToShow(p)) {
                b.addAction(buildAction(ctx, id, payloadJson, p, spec))
            }
        } else {
            b.setTimeoutAfter(FEEDBACK_TIMEOUT_MS)
        }
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(id, b.build())
    }

    fun cancel(ctx: Context, p: NotifPayload) {
        (ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(notifId(p.key))
    }

    private fun buildAction(
        ctx: Context,
        id: Int,
        payloadJson: String,
        p: NotifPayload,
        spec: NotifActionSpec
    ): NotificationCompat.Action {
        val intent = Intent(ctx, NotificationActionReceiver::class.java).apply {
            action = ACTION_NOTIF
            // Distinct data URI keeps each button's PendingIntent separate.
            data = Uri.parse("wbnotif://${spec.type.name}/${spec.optionIndex}/${Uri.encode(p.key)}")
            putExtra(EXTRA_PAYLOAD, payloadJson)
            putExtra(EXTRA_ACTION_TYPE, spec.type.name)
            putExtra(EXTRA_OPTION_INDEX, spec.optionIndex)
        }
        val isReply = spec.type == NotifActionType.REPLY
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or
            if (isReply) PendingIntent.FLAG_MUTABLE else PendingIntent.FLAG_IMMUTABLE
        val pi = PendingIntent.getBroadcast(ctx, id, intent, flags)
        val icon = when (spec.type) {
            NotifActionType.REPLY -> android.R.drawable.ic_menu_send
            NotifActionType.APPROVE -> android.R.drawable.checkbox_on_background
            NotifActionType.DENY, NotifActionType.DISMISS -> android.R.drawable.ic_menu_close_clear_cancel
            NotifActionType.SNOOZE -> android.R.drawable.ic_menu_recent_history
            else -> android.R.drawable.ic_menu_manage
        }
        val builder = NotificationCompat.Action.Builder(icon, spec.label, pi)
        if (isReply) {
            val ri = RemoteInput.Builder(KEY_REPLY_TEXT).setLabel("Reply to session").apply {
                if (p.choices.isNotEmpty()) setChoices(p.choices.toTypedArray<CharSequence>())
            }.build()
            builder.addRemoteInput(ri).setAllowGeneratedReplies(true)
        }
        return builder.build()
    }

    private fun contentIntent(ctx: Context, p: NotifPayload, id: Int): PendingIntent {
        val open = Intent(ctx, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            when (val link = NotificationActionLogic.deepLinkFor(p)) {
                is NotifDeepLink.Run -> putExtra(AttentionNotificationService.EXTRA_OPEN_RUN_ID, link.runId)
                is NotifDeepLink.Pr -> {
                    putExtra(AttentionNotificationService.EXTRA_ACTION, AttentionNotificationService.ACTION_OPEN_PR)
                    putExtra(AttentionNotificationService.EXTRA_OPEN_PROJECT_ID, link.projectId)
                }
                NotifDeepLink.Ask ->
                    putExtra(AttentionNotificationService.EXTRA_ACTION, AttentionNotificationService.ACTION_OPEN_ASK)
                NotifDeepLink.Attention ->
                    putExtra(AttentionNotificationService.EXTRA_ACTION, AttentionNotificationService.ACTION_OPEN_ATTENTION)
            }
        }
        return PendingIntent.getActivity(ctx, id, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }
}
