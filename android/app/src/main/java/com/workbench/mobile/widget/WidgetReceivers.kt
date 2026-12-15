package com.workbench.mobile.widget

import android.appwidget.AppWidgetManager
import android.content.Context
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver

/** Receivers for widgets that show server data keep the refresh worker alive while placed. */
abstract class DataWidgetReceiver : GlanceAppWidgetReceiver() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        super.onUpdate(context, appWidgetManager, appWidgetIds)
        WidgetRefreshWorker.schedule(context)
        WidgetRefreshWorker.runNow(context)
    }

    override fun onEnabled(context: Context) {
        super.onEnabled(context)
        WidgetRefreshWorker.schedule(context)
    }

    override fun onDisabled(context: Context) {
        super.onDisabled(context)
        if (!WidgetStore.anyDataWidgetPlaced(context)) WidgetRefreshWorker.cancel(context)
    }
}

class AttentionCountWidgetReceiver : DataWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = AttentionCountWidget()
}

class RunsWidgetReceiver : DataWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = RunsWidget()
}

class QuickActionsWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = QuickActionsWidget()
}
