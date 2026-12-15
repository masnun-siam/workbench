package com.workbench.mobile.update

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters

/** Runs a server update check (network constraint). Used for launch and periodic triggers. */
class UpdateWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        UpdateManager.init(applicationContext)
        UpdateManager.check(applicationContext, manual = false)
        return Result.success()
    }
}

/**
 * Retry/idle trigger with no network constraint: installs the verified APK on disk directly,
 * and only falls back to a server check when no APK is pending.
 */
class UpdateRetryWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        UpdateManager.init(applicationContext)
        UpdateManager.retryInstall(applicationContext)
        return Result.success()
    }
}
