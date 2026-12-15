package com.workbench.mobile.widget

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.workbench.mobile.ProfileStore
import com.workbench.mobile.WorkbenchWidgetProvider
import com.workbench.mobile.api.WorkbenchApi
import java.util.concurrent.TimeUnit

/** Periodic fallback that keeps the widgets (attention + runs) fresh when the SSE listener is not running. */
class WidgetRefreshWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val store = ProfileStore(applicationContext)
        val profile = store.getActiveProfile() ?: run {
            WorkbenchWidgetProvider.refreshAll(applicationContext)
            return Result.success()
        }
        val urls = listOfNotNull(store.getLastActiveRouteUrl()) + profile.routes.map { it.url }
        for (url in urls.distinct()) {
            val api = WorkbenchApi(url, profile.token, profile.id)
            val ok = runCatching { api.getAttention() }.getOrNull()
            if (ok != null) {
                WorkbenchWidgetProvider.pushSnapshot(applicationContext, ok)
                runCatching { api.listRuns() }.getOrNull()?.let {
                    WorkbenchWidgetProvider.pushRuns(applicationContext, it)
                }
                return Result.success()
            }
        }
        WorkbenchWidgetProvider.markOffline(applicationContext)
        return Result.success()
    }

    companion object {
        private const val PERIODIC = "workbench_widget_refresh"
        private const val ONCE = "workbench_widget_refresh_now"

        fun schedule(context: Context) {
            val req = PeriodicWorkRequestBuilder<WidgetRefreshWorker>(15, TimeUnit.MINUTES).build()
            WorkManager.getInstance(context)
                .enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.KEEP, req)
        }

        fun runNow(context: Context) {
            WorkManager.getInstance(context)
                .enqueueUniqueWork(ONCE, ExistingWorkPolicy.REPLACE, OneTimeWorkRequestBuilder<WidgetRefreshWorker>().build())
        }

        fun cancel(context: Context) {
            WorkManager.getInstance(context).cancelUniqueWork(PERIODIC)
        }
    }
}
