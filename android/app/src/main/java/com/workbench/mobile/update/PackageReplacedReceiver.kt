package com.workbench.mobile.update

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.workbench.mobile.AttentionNotificationService

/**
 * Posts a "Workbench updated" notification after the app is replaced, and restarts the
 * background alert listener that the update killed.
 */
class PackageReplacedReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        val ctx = context.applicationContext
        UpdateManager.clearStalePending(ctx)
        UpdateNotifier.cancelReady(ctx)
        UpdateNotifier.cancelFinish(ctx)
        UpdateNotifier.cancelFailed(ctx)
        UpdateNotifier.updated(ctx)
        AttentionNotificationService.startIfEnabled(ctx)
    }
}
