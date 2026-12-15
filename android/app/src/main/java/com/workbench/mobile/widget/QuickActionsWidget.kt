package com.workbench.mobile.widget

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.GlanceTheme
import androidx.glance.LocalSize
import androidx.glance.action.Action
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.layout.Alignment
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxHeight
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.height
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import com.workbench.mobile.AttentionNotificationService
import com.workbench.mobile.LaunchActions
import com.workbench.mobile.R

/** One-tap launcher row: Voice note, Ask, Quick note, Runs, Tasks. More buttons as it widens. */
class QuickActionsWidget : GlanceAppWidget() {
    private data class QuickAction(val label: String, val icon: Int, val primary: Boolean, val action: (Context) -> Action)

    companion object {
        private val ACTIONS = listOf(
            QuickAction("Voice", R.drawable.ic_widget_mic, true) {
                openAppAction(it, AttentionNotificationService.ACTION_VOICE_NOTE)
            },
            QuickAction("Ask", R.drawable.ic_widget_ask, false) { openAppAction(it, LaunchActions.ASK_VOICE) },
            QuickAction("Inbox", R.drawable.ic_widget_alert, false) {
                openAppAction(it, AttentionNotificationService.ACTION_OPEN_ATTENTION)
            },
            QuickAction("Runs", R.drawable.ic_widget_runs, false) {
                openAppAction(it, AttentionNotificationService.ACTION_OPEN_RUNS)
            },
            QuickAction("Tasks", R.drawable.ic_widget_task, false) { openTabAction(it, WidgetDestination("TASKS")) }
        )
        private val sizes = (2..5).flatMap { cells ->
            val w = (cells * 73 - 16).dp
            listOf(DpSize(w, 57.dp), DpSize(w, 110.dp))
        }.toSet()
    }

    override val sizeMode = SizeMode.Responsive(sizes)

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        provideContent { WbWidgetTheme { Content(context) } }
    }

    @Composable
    private fun Content(context: Context) {
        val size = LocalSize.current
        val slots = ((size.width.value + 16) / 64).toInt().coerceIn(2, ACTIONS.size)
        val showLabels = size.height >= 100.dp
        WidgetSurface(padding = 8.dp) {
            Row(
                modifier = GlanceModifier.fillMaxSize(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                ACTIONS.take(slots).forEach { qa ->
                    val container = if (qa.primary) GlanceTheme.colors.primary else GlanceTheme.colors.surface
                    val tint = if (qa.primary) GlanceTheme.colors.onPrimary else GlanceTheme.colors.onSurface
                    Column(
                        modifier = GlanceModifier.defaultWeight().fillMaxHeight().cornerRadius(18.dp).clickable(qa.action(context)),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        IconChip(qa.icon, tint, container, size = 44.dp, iconSize = 22.dp, description = qa.label)
                        if (showLabels) {
                            Spacer(GlanceModifier.height(6.dp))
                            Text(
                                qa.label,
                                style = TextStyle(color = GlanceTheme.colors.onSurface, fontSize = 12.sp, fontWeight = FontWeight.Medium),
                                maxLines = 1
                            )
                        }
                    }
                }
            }
        }
    }
}
