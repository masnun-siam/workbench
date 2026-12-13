package com.workbench.mobile.update

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters

/** Runs an update check (and install-if-idle). Used for launch, periodic and retry triggers. */
class UpdateWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        UpdateManager.init(applicationContext)
        UpdateManager.check(applicationContext, manual = false)
        return Result.success()
    }
}
