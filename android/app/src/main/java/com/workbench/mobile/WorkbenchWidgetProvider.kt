package com.workbench.mobile

import android.content.Context
import androidx.glance.appwidget.GlanceAppWidget
import com.workbench.mobile.api.AttentionSnapshot
import com.workbench.mobile.api.RunRecord
import com.workbench.mobile.widget.AttentionWidget
import com.workbench.mobile.widget.DataWidgetReceiver
import com.workbench.mobile.widget.WidgetStore

/**
 * Receiver for the "Needs attention" widget. The class name is kept from the original RemoteViews
 * widget so widgets already on home screens survive the move to Glance. The companion is the
 * entry point the app uses to feed every widget (see [WidgetStore]).
 */
class WorkbenchWidgetProvider : DataWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = AttentionWidget()

    companion object {
        fun pushSnapshot(context: Context, snapshot: AttentionSnapshot) = WidgetStore.pushSnapshot(context, snapshot)
        fun pushRuns(context: Context, runs: List<RunRecord>) = WidgetStore.pushRuns(context, runs)
        fun markOffline(context: Context) = WidgetStore.markOffline(context)
        fun refreshAll(context: Context) = WidgetStore.refreshAll(context)
    }
}
