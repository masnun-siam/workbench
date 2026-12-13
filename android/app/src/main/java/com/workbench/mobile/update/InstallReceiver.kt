package com.workbench.mobile.update

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import com.workbench.mobile.MainActivity
import com.workbench.mobile.R

/** Receives PackageInstaller session results and app-replaced broadcasts. */
class InstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val ctx = context.applicationContext
        when (intent.action) {
            UpdateManager.ACTION_INSTALL_RESULT -> handleResult(ctx, intent)
        }
    }

    private fun handleResult(ctx: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE).orEmpty()
        val code = intent.getLongExtra(EXTRA_VERSION_CODE, 0L)
        Log.i(TAG, "install status=$status message=$message")
        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirm: Intent? = if (Build.VERSION.SDK_INT >= 33) {
                    intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                } else {
                    intent.getParcelableExtra(Intent.EXTRA_INTENT)
                }
                if (confirm != null) {
                    UpdateManager.onAwaitingUserAction(ctx)
                    confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    runCatching { ctx.startActivity(confirm) }
                        .onFailure { Log.w(TAG, "could not launch confirm UI", it) }
                    // Background activity starts can be blocked; also offer a tappable notification.
                    val pi = PendingIntent.getActivity(
                        ctx, 1, confirm, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                    )
                    notify(ctx, NOTIF_CONFIRM, "Workbench update ready", "Tap to confirm the install", pi)
                }
            }
            PackageInstaller.STATUS_SUCCESS -> {
                cancel(ctx, NOTIF_CONFIRM)
                // The process is replaced; MY_PACKAGE_REPLACED posts the "updated" notification.
            }
            else -> {
                cancel(ctx, NOTIF_CONFIRM)
                val reason = message.ifBlank { "install status $status" }
                Log.w(TAG, "install failed: $reason")
                UpdateManager.onInstallFailed(ctx, code, reason)
                notify(ctx, NOTIF_FAILED, "Workbench update failed", reason, openApp(ctx))
            }
        }
    }

    internal fun openApp(ctx: Context): PendingIntent = PendingIntent.getActivity(
        ctx, 0,
        Intent(ctx, MainActivity::class.java).apply { flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK },
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    private fun cancel(ctx: Context, id: Int) {
        (ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(id)
    }

    internal fun notify(ctx: Context, id: Int, title: String, text: String, pi: PendingIntent) {
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL_UPDATES, "Workbench Updates", NotificationManager.IMPORTANCE_DEFAULT).apply {
                    description = "App update status"
                }
            )
        }
        val n = NotificationCompat.Builder(ctx, CHANNEL_UPDATES)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(text)
            .setContentIntent(pi)
            .setAutoCancel(true)
            .build()
        runCatching { nm.notify(id, n) } // POST_NOTIFICATIONS may be denied
    }

    companion object {
        fun notifyUpdated(ctx: Context) {
            InstallReceiver().notify(
                ctx, NOTIF_UPDATED, "Workbench updated",
                "Workbench updated to v${UpdateManager.installedVersionName(ctx)}",
                InstallReceiver().openApp(ctx)
            )
        }

        private const val TAG = "WorkbenchUpdate"
        const val EXTRA_VERSION_CODE = "version_code"
        const val CHANNEL_UPDATES = "workbench_updates"
        private const val NOTIF_UPDATED = 4180
        private const val NOTIF_FAILED = 4181
        private const val NOTIF_CONFIRM = 4182
    }
}
