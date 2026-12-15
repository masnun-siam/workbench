package com.workbench.mobile.update

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.util.Log

/** Receives PackageInstaller session results. */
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
        val auto = intent.getBooleanExtra(EXTRA_AUTO, true)
        Log.i(TAG, "install status=$status message=$message")
        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirm: Intent? = if (Build.VERSION.SDK_INT >= 33) {
                    intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                } else {
                    intent.getParcelableExtra(Intent.EXTRA_INTENT)
                }
                if (confirm != null) UpdateManager.onConfirmRequired(ctx, confirm)
            }
            PackageInstaller.STATUS_SUCCESS -> {
                UpdateNotifier.cancelFinish(ctx)
                // The process is replaced; MY_PACKAGE_REPLACED posts the "updated" notification.
            }
            else -> {
                UpdateNotifier.cancelFinish(ctx)
                val reason = message.ifBlank { "install status $status" }
                Log.w(TAG, "install failed: $reason")
                UpdateManager.onInstallFailed(ctx, code, status, reason, auto)
            }
        }
    }

    companion object {
        private const val TAG = "WorkbenchUpdate"
        const val EXTRA_VERSION_CODE = "version_code"
        const val EXTRA_AUTO = "auto"
    }
}
