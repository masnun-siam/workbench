package com.workbench.mobile

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Restarts the background alert listener after the phone reboots. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        AttentionNotificationService.startIfEnabled(context.applicationContext)
    }
}
