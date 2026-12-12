package com.workbench.mobile

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews

/**
 * Home-screen widget showing the live Needs Attention count plus
 * 1-tap Voice Note and New Note capture buttons.
 */
class WorkbenchWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray
    ) {
        val count = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getInt(KEY_COUNT, 0)
        for (id in appWidgetIds) {
            updateWidget(context, appWidgetManager, id, count)
        }
    }

    companion object {
        private const val PREFS = "workbench_widget_prefs"
        private const val KEY_COUNT = "active_count"

        fun updateCount(context: Context, count: Int) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit()
                .putInt(KEY_COUNT, count)
                .apply()
            val mgr = AppWidgetManager.getInstance(context)
            val ids = mgr.getAppWidgetIds(ComponentName(context, WorkbenchWidgetProvider::class.java))
            for (id in ids) {
                updateWidget(context, mgr, id, count)
            }
        }

        private fun updateWidget(
            context: Context,
            mgr: AppWidgetManager,
            appWidgetId: Int,
            count: Int
        ) {
            val views = RemoteViews(context.packageName, R.layout.widget_workbench)
            views.setTextViewText(
                R.id.widget_status_text,
                if (count > 0) "$count waiting" else "All clear"
            )

            val runsIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(AttentionNotificationService.EXTRA_ACTION, AttentionNotificationService.ACTION_OPEN_RUNS)
            }
            views.setOnClickPendingIntent(
                R.id.widget_header,
                PendingIntent.getActivity(
                    context,
                    101,
                    runsIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
            )

            val voiceIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(AttentionNotificationService.EXTRA_ACTION, AttentionNotificationService.ACTION_VOICE_NOTE)
            }
            views.setOnClickPendingIntent(
                R.id.widget_btn_voice,
                PendingIntent.getActivity(
                    context,
                    102,
                    voiceIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
            )

            val noteIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(AttentionNotificationService.EXTRA_ACTION, AttentionNotificationService.ACTION_NEW_NOTE)
            }
            views.setOnClickPendingIntent(
                R.id.widget_btn_note,
                PendingIntent.getActivity(
                    context,
                    103,
                    noteIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
            )

            mgr.updateAppWidget(appWidgetId, views)
        }
    }
}
