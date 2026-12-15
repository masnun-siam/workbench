package com.workbench.mobile.widget

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.updateAll
import com.workbench.mobile.ProfileStore
import com.workbench.mobile.WorkbenchWidgetProvider
import com.workbench.mobile.api.AttentionSnapshot
import com.workbench.mobile.api.RunRecord
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

/**
 * Single source of widget data for every home-screen widget. State is persisted as JSON in the
 * widget prefs (same file/key as the original RemoteViews widget, so upgrades keep the last data)
 * and mirrored in a process-wide flow that live Glance sessions collect.
 */
object WidgetStore {
    private const val PREFS = "workbench_widget_prefs"
    private const val KEY_STATE = "state_json"

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val lock = Any()
    private var flow: MutableStateFlow<WidgetState?>? = null

    /** Receivers whose widgets show server data (refresh worker runs while any is placed). */
    val dataReceivers: List<Class<*>> = listOf(
        WorkbenchWidgetProvider::class.java,
        AttentionCountWidgetReceiver::class.java,
        RunsWidgetReceiver::class.java
    )

    private val widgets: List<() -> GlanceAppWidget> = listOf(
        { AttentionWidget() },
        { AttentionCountWidget() },
        { RunsWidget() },
        { QuickActionsWidget() }
    )

    fun state(context: Context): StateFlow<WidgetState?> = synchronized(lock) {
        flow ?: MutableStateFlow(read(context)).also { flow = it }
    }

    fun current(context: Context): WidgetState? = state(context).value

    fun isPaired(context: Context): Boolean =
        runCatching { ProfileStore(context).getActiveProfile() != null }.getOrDefault(false)

    private fun read(context: Context): WidgetState? =
        WidgetModel.decode(prefs(context).getString(KEY_STATE, null))

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun update(context: Context, transform: (WidgetState?) -> WidgetState?) {
        val next = synchronized(lock) {
            val f = flow ?: MutableStateFlow(read(context)).also { flow = it }
            val updated = transform(f.value) ?: return
            if (updated == f.value) return
            prefs(context).edit().putString(KEY_STATE, WidgetModel.encode(updated)).apply()
            f.value = updated
            updated
        }
        if (next != null) refreshAll(context)
    }

    /** Push a fresh attention snapshot (from SSE, the in-app poll or the worker). */
    fun pushSnapshot(context: Context, snapshot: AttentionSnapshot) =
        update(context) { WidgetModel.fromSnapshot(snapshot, System.currentTimeMillis(), it) }

    /** Push the latest runs list (from the Runs screen poll or the worker). */
    fun pushRuns(context: Context, runs: List<RunRecord>) =
        update(context) { WidgetModel.withRuns(it, runs, System.currentTimeMillis()) }

    /** Keep the last-known data but flag the widgets as offline. */
    fun markOffline(context: Context) = update(context) { cur ->
        val s = cur ?: WidgetState()
        if (s.offline) null else s.copy(offline = true)
    }

    /** Re-render every placed widget. Safe to call from any thread. */
    fun refreshAll(context: Context) {
        val app = context.applicationContext
        scope.launch {
            for (make in widgets) runCatching { make().updateAll(app) }
        }
    }

    /** True while at least one widget that shows server data is on a home screen. */
    fun anyDataWidgetPlaced(context: Context): Boolean {
        val mgr = AppWidgetManager.getInstance(context)
        return dataReceivers.any { mgr.getAppWidgetIds(ComponentName(context, it)).isNotEmpty() }
    }
}
