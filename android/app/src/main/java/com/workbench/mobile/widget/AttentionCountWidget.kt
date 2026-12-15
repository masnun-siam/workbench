package com.workbench.mobile.widget

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.GlanceTheme
import androidx.glance.LocalSize
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.provideContent
import androidx.glance.layout.Alignment
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import com.workbench.mobile.AttentionNotificationService
import com.workbench.mobile.R

/** 1x1 / 2x1 glanceable counter: how many things need you, colored by the worst one. */
class AttentionCountWidget : GlanceAppWidget() {
    companion object {
        private val SQUARE = DpSize(57.dp, 57.dp)
        private val WIDE = DpSize(130.dp, 57.dp)
    }

    override val sizeMode = SizeMode.Responsive(setOf(SQUARE, WIDE))

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val paired = WidgetStore.isPaired(context)
        val flow = WidgetStore.state(context)
        provideContent {
            val state by flow.collectAsState()
            WbWidgetTheme { CountContent(context, state, paired) }
        }
    }

    @Composable
    private fun CountContent(context: Context, state: WidgetState?, paired: Boolean) {
        val wide = LocalSize.current.width >= WIDE.width
        val now = System.currentTimeMillis()
        val mode = WidgetModel.mode(state, paired)
        val offline = paired && WidgetModel.isOffline(state, now)
        val items = if (mode == WidgetMode.ITEMS) state?.items.orEmpty() else emptyList()
        val count = if (mode == WidgetMode.ITEMS) (state?.totalCount?.takeIf { it > 0 } ?: items.size) else 0
        val tone = WidgetModel.worstTone(items)

        val (accent: ColorProvider, soft: ColorProvider) = when {
            mode == WidgetMode.EMPTY -> WbTones.ok to WbTones.okSoft
            tone != null -> toneColor(tone) to toneSoft(tone)
            else -> GlanceTheme.colors.primary to GlanceTheme.colors.primaryContainer
        }
        val big = when (mode) {
            WidgetMode.ITEMS -> if (count > 99) "99+" else "$count"
            WidgetMode.EMPTY -> "0"
            else -> "–"
        }
        val label = when (mode) {
            WidgetMode.ITEMS -> if (count == 1) "needs you" else "need you"
            WidgetMode.EMPTY -> "all clear"
            WidgetMode.NO_DATA -> if (offline) "offline" else "syncing"
            WidgetMode.NOT_PAIRED -> "not paired"
        }
        val open = openAppAction(context, AttentionNotificationService.ACTION_OPEN_ATTENTION)

        WidgetSurface(padding = 8.dp, modifier = GlanceModifier.clickable(open)) {
            if (!wide) {
                Column(
                    modifier = GlanceModifier.fillMaxSize(),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(big, style = TextStyle(color = accent, fontSize = 26.sp, fontWeight = FontWeight.Bold), maxLines = 1)
                    Text(
                        label,
                        style = TextStyle(color = if (offline) WbTones.warning else GlanceTheme.colors.onSurfaceVariant, fontSize = 10.sp),
                        maxLines = 1
                    )
                }
            } else {
                Row(modifier = GlanceModifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically) {
                    IconChip(
                        if (mode == WidgetMode.EMPTY) R.drawable.ic_widget_check else R.drawable.ic_widget_logo,
                        tint = accent, container = soft, size = 40.dp, iconSize = 22.dp
                    )
                    Spacer(GlanceModifier.width(10.dp))
                    Column(modifier = GlanceModifier.defaultWeight()) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(big, style = TextStyle(color = accent, fontSize = 22.sp, fontWeight = FontWeight.Bold), maxLines = 1)
                            Spacer(GlanceModifier.width(6.dp))
                            Text(
                                label,
                                style = TextStyle(color = if (offline) WbTones.warning else GlanceTheme.colors.onSurfaceVariant, fontSize = 12.sp),
                                maxLines = 1
                            )
                        }
                        items.firstOrNull()?.let {
                            Text(
                                it.title,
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
