package com.workbench.mobile

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.view.View
import android.widget.RemoteViews
import com.workbench.mobile.api.AttentionSnapshot
import com.workbench.mobile.cache.Staleness
import com.workbench.mobile.widget.WidgetIcon
import com.workbench.mobile.widget.WidgetMode
import com.workbench.mobile.widget.WidgetModel
import com.workbench.mobile.widget.WidgetRefreshWorker
import com.workbench.mobile.widget.WidgetState

/**
 * Home-screen widget: top 3 attention items (each deep-links to the item), plus Voice note and
 * Ask buttons. Fed by AttentionNotificationService (SSE push), MainActivity's attention poll,
 * and a periodic WorkManager refresh as the fallback.
 */
class WorkbenchWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray
    ) {
        for (id in appWidgetIds) {
            updateWidget(context, appWidgetManager, id)
        }
        WidgetRefreshWorker.schedule(context)
        WidgetRefreshWorker.runNow(context)
    }

    override fun onEnabled(context: Context) {
        WidgetRefreshWorker.schedule(context)
    }

    override fun onDisabled(context: Context) {
        WidgetRefreshWorker.cancel(context)
    }

    companion object {
        private const val PREFS = "workbench_widget_prefs"
        private const val KEY_STATE = "state_json"

        private val ROW_IDS = intArrayOf(R.id.widget_row_0, R.id.widget_row_1, R.id.widget_row_2)
        private val ICON_IDS = intArrayOf(R.id.widget_row_icon_0, R.id.widget_row_icon_1, R.id.widget_row_icon_2)
        private val TITLE_IDS = intArrayOf(R.id.widget_row_title_0, R.id.widget_row_title_1, R.id.widget_row_title_2)

        private fun loadState(context: Context): WidgetState? =
            WidgetModel.decode(
                context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_STATE, null)
            )

        private fun saveState(context: Context, state: WidgetState) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit().putString(KEY_STATE, WidgetModel.encode(state)).apply()
        }

        /** Push a fresh attention snapshot (from SSE, the in-app poll or the worker). */
        fun pushSnapshot(context: Context, snapshot: AttentionSnapshot) {
            saveState(context, WidgetModel.fromSnapshot(snapshot, System.currentTimeMillis()))
            refreshAll(context)
        }

        /** Keep the last-known items but flag the widget as offline. */
        fun markOffline(context: Context) {
            val cur = loadState(context) ?: WidgetState()
            if (cur.offline) return
            saveState(context, cur.copy(offline = true))
            refreshAll(context)
        }

        fun refreshAll(context: Context) {
            val mgr = AppWidgetManager.getInstance(context)
            val ids = mgr.getAppWidgetIds(ComponentName(context, WorkbenchWidgetProvider::class.java))
            for (id in ids) updateWidget(context, mgr, id)
        }

        private fun launchIntent(context: Context, requestCode: Int, fill: Intent.() -> Unit): PendingIntent {
            val intent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                fill()
            }
            return PendingIntent.getActivity(
                context,
                requestCode,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }

        private fun iconRes(icon: WidgetIcon): Int = when (icon) {
            WidgetIcon.WAITING -> R.drawable.ic_widget_waiting
            WidgetIcon.FAILED -> R.drawable.ic_widget_failed
            WidgetIcon.PR -> R.drawable.ic_widget_pr
            WidgetIcon.TASK -> R.drawable.ic_widget_task
            WidgetIcon.ALERT -> R.drawable.ic_widget_alert
        }

        private fun updateWidget(context: Context, mgr: AppWidgetManager, appWidgetId: Int) {
            val now = System.currentTimeMillis()
            val state = loadState(context)
            val paired = runCatching { ProfileStore(context).getActiveProfile() != null }.getOrDefault(false)
            val mode = WidgetModel.mode(state, paired)
            val offline = paired && WidgetModel.isOffline(state, now)

            val views = RemoteViews(context.packageName, R.layout.widget_workbench)

            views.setTextViewText(
                R.id.widget_status_text,
                when (mode) {
                    WidgetMode.NOT_PAIRED -> "Not paired"
                    WidgetMode.NO_DATA -> "Connecting"
                    WidgetMode.EMPTY -> "All clear"
                    WidgetMode.ITEMS -> "${state?.totalCount?.takeIf { it > 0 } ?: state?.items?.size ?: 0} waiting"
                }
            )

            // Rows or a single message.
            val items = if (mode == WidgetMode.ITEMS) state?.items.orEmpty() else emptyList()
            for (i in 0 until WidgetModel.MAX_ITEMS) {
                val item = items.getOrNull(i)
                if (item == null) {
                    views.setViewVisibility(ROW_IDS[i], View.GONE)
                    continue
                }
                views.setViewVisibility(ROW_IDS[i], View.VISIBLE)
                views.setImageViewResource(ICON_IDS[i], iconRes(WidgetModel.iconFor(item.kind)))
                views.setTextViewText(TITLE_IDS[i], item.title)
                val dest = WidgetModel.destinationFor(item)
                views.setOnClickPendingIntent(
                    ROW_IDS[i],
                    launchIntent(context, 110 + i) {
                        putExtra(AttentionNotificationService.EXTRA_OPEN_TAB, dest.tab)
                        dest.runId?.let { putExtra(AttentionNotificationService.EXTRA_OPEN_RUN_ID, it) }
                        dest.projectId?.let { putExtra(AttentionNotificationService.EXTRA_OPEN_PROJECT_ID, it) }
                    }
                )
            }
            val message = when (mode) {
                WidgetMode.NOT_PAIRED -> "Open Workbench to pair with your server."
                WidgetMode.NO_DATA -> if (offline) "Offline. Waiting for the first sync." else "Waiting for the first sync…"
                WidgetMode.EMPTY -> "Nothing needs you right now."
                WidgetMode.ITEMS -> null
            }
            if (message != null) {
                views.setTextViewText(R.id.widget_message, message)
                views.setViewVisibility(R.id.widget_message, View.VISIBLE)
            } else {
                views.setViewVisibility(R.id.widget_message, View.GONE)
            }

            val note = if (paired && offline) {
                Staleness.bannerText(now, state?.updatedAtMs?.takeIf { it > 0 }, offline = true)
            } else null
            if (note != null) {
                views.setTextViewText(R.id.widget_footer_note, note)
                views.setViewVisibility(R.id.widget_footer_note, View.VISIBLE)
            } else {
                views.setViewVisibility(R.id.widget_footer_note, View.GONE)
            }

            views.setOnClickPendingIntent(
                R.id.widget_header,
                launchIntent(context, 101) {
                    putExtra(AttentionNotificationService.EXTRA_ACTION, AttentionNotificationService.ACTION_OPEN_ATTENTION)
                }
            )
            views.setOnClickPendingIntent(
                R.id.widget_btn_voice,
                launchIntent(context, 102) {
                    putExtra(AttentionNotificationService.EXTRA_ACTION, AttentionNotificationService.ACTION_VOICE_NOTE)
                }
            )
            views.setOnClickPendingIntent(
                R.id.widget_btn_ask,
                launchIntent(context, 103) {
                    // New frontdoor chat with dictation, same as the Ask launcher shortcut and QS tile.
                    putExtra(AttentionNotificationService.EXTRA_ACTION, LaunchActions.ASK_VOICE)
                }
            )

            mgr.updateAppWidget(appWidgetId, views)
        }
    }
}
