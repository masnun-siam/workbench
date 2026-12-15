package com.workbench.mobile.update

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import com.workbench.mobile.MainActivity
import com.workbench.mobile.R

/** Notifications for the OTA flow. */
object UpdateNotifier {
    const val CHANNEL_UPDATES = "workbench_updates"
    const val CHANNEL_QUIET = "workbench_updates_quiet"
    const val ACTION_RESTART_NOW = "com.workbench.mobile.UPDATE_RESTART_NOW"
    private const val NOTIF_UPDATED = 4180
    private const val NOTIF_FAILED = 4181
    private const val NOTIF_FINISH = 4182
    private const val NOTIF_READY = 4183

    fun openApp(ctx: Context): PendingIntent = PendingIntent.getActivity(
        ctx, 0,
        Intent(ctx, MainActivity::class.java).apply { flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK },
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    private fun restartNowIntent(ctx: Context): PendingIntent = PendingIntent.getBroadcast(
        ctx, 2,
        Intent(ctx, UpdateActionReceiver::class.java).apply {
            action = ACTION_RESTART_NOW
            setPackage(ctx.packageName)
        },
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    fun ready(ctx: Context, versionName: String) = post(
        ctx, NOTIF_READY, CHANNEL_QUIET, "Workbench update ready",
        "v$versionName is downloaded and ready to install", openApp(ctx),
        actionLabel = "Restart now", actionIntent = restartNowIntent(ctx), ongoing = false
    )

    fun finishUpdating(ctx: Context) = post(
        ctx, NOTIF_FINISH, CHANNEL_QUIET, "Workbench update",
        "Tap to finish updating Workbench", openApp(ctx)
    )

    fun dictationBusy(ctx: Context) = post(
        ctx, NOTIF_READY, CHANNEL_UPDATES, "Workbench update ready",
        "Dictation in progress. Tap to restart Workbench.", openApp(ctx)
    )

    fun failed(ctx: Context, reason: String) = post(
        ctx, NOTIF_FAILED, CHANNEL_UPDATES, "Workbench update failed", reason, openApp(ctx)
    )

    fun updated(ctx: Context) = post(
        ctx, NOTIF_UPDATED, CHANNEL_UPDATES, "Workbench updated",
        "Workbench updated to v${UpdateManager.installedVersionName(ctx)}", openApp(ctx)
    )

    fun cancelReady(ctx: Context) = cancel(ctx, NOTIF_READY)
    fun cancelFinish(ctx: Context) = cancel(ctx, NOTIF_FINISH)
    fun cancelFailed(ctx: Context) = cancel(ctx, NOTIF_FAILED)

    private fun cancel(ctx: Context, id: Int) {
        (ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(id)
    }

    private fun post(
        ctx: Context, id: Int, channel: String, title: String, text: String, pi: PendingIntent,
        actionLabel: String? = null, actionIntent: PendingIntent? = null, ongoing: Boolean = false
    ) {
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_UPDATES, "Workbench Updates", NotificationManager.IMPORTANCE_DEFAULT).apply {
                    description = "App update status"
                }
            )
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_QUIET, "Workbench Updates (quiet)", NotificationManager.IMPORTANCE_LOW).apply {
                    description = "Update ready and install prompts"
                }
            )
        }
        val b = NotificationCompat.Builder(ctx, channel)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(text)
            .setContentIntent(pi)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .setOngoing(ongoing)
        if (actionLabel != null && actionIntent != null) b.addAction(0, actionLabel, actionIntent)
        runCatching { nm.notify(id, b.build()) } // POST_NOTIFICATIONS may be denied
    }
}
