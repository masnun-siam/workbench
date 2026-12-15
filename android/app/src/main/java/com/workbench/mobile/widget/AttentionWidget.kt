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
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.lazy.LazyColumn
import androidx.glance.appwidget.lazy.items
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import com.workbench.mobile.AttentionNotificationService
import com.workbench.mobile.LaunchActions
import com.workbench.mobile.R
import com.workbench.mobile.cache.Staleness

/**
 * Hero widget: what needs you right now, with Voice note / Ask actions.
 * Fed by AttentionNotificationService (SSE), MainActivity's attention poll and WidgetRefreshWorker.
 */
class AttentionWidget : GlanceAppWidget() {
    companion object {
        private val SMALL = DpSize(180.dp, 110.dp)
        private val MEDIUM = DpSize(250.dp, 180.dp)
        private val LARGE = DpSize(250.dp, 280.dp)
    }

    override val sizeMode = SizeMode.Responsive(setOf(SMALL, MEDIUM, LARGE))

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val paired = WidgetStore.isPaired(context)
        val flow = WidgetStore.state(context)
        provideContent {
            val state by flow.collectAsState()
            WbWidgetTheme { AttentionContent(context, state, paired) }
        }
    }

    @Composable
    private fun AttentionContent(context: Context, state: WidgetState?, paired: Boolean) {
        val size = LocalSize.current
        val compact = size.height < MEDIUM.height
        val now = System.currentTimeMillis()
        val mode = WidgetModel.mode(state, paired)
        val offline = paired && WidgetModel.isOffline(state, now)
        val items = if (mode == WidgetMode.ITEMS) state?.items.orEmpty() else emptyList()
        val count = state?.totalCount?.takeIf { it > 0 } ?: items.size
        val worst = WidgetModel.worstTone(items)
        val openInbox = openAppAction(context, AttentionNotificationService.ACTION_OPEN_ATTENTION)

        WidgetSurface {
            Column(modifier = GlanceModifier.fillMaxSize()) {
                WidgetHeader(title = if (compact) "Inbox" else "Needs attention", onClick = openInbox) {
                    when {
                        mode == WidgetMode.ITEMS -> CountPill(
                            "$count",
                            container = toneColor(worst ?: WidgetTone.ACTION),
                            content = GlanceTheme.colors.surface
                        )
                        mode == WidgetMode.EMPTY -> CountPill("0", WbTones.okSoft, WbTones.ok)
                        else -> {}
                    }
                }
                Spacer(GlanceModifier.height(if (compact) 8.dp else 12.dp))

                val body = GlanceModifier.fillMaxWidth().defaultWeight()
                when (mode) {
                    WidgetMode.ITEMS -> LazyColumn(modifier = body) {
                        items(items, itemId = { it.key.hashCode().toLong() }) { item ->
                            AttentionRow(context, item, now, compact)
                        }
                    }
                    WidgetMode.EMPTY -> EmptyState(
                        R.drawable.ic_widget_check, "All clear", "Nothing needs you right now.",
                        tint = WbTones.ok, container = WbTones.okSoft, compact = compact,
                        modifier = body.clickable(openInbox)
                    )
                    WidgetMode.NO_DATA -> EmptyState(
                        R.drawable.ic_widget_sync, if (offline) "Offline" else "Syncing…",
                        "Waiting for the first update from Workbench.",
                        tint = GlanceTheme.colors.primary, container = GlanceTheme.colors.primaryContainer,
                        compact = compact, modifier = body
                    )
                    WidgetMode.NOT_PAIRED -> EmptyState(
                        R.drawable.ic_widget_link, "Not paired", "Open Workbench to pair with your server.",
                        tint = GlanceTheme.colors.primary, container = GlanceTheme.colors.primaryContainer,
                        compact = compact, modifier = body.clickable(openAction(context))
                    )
                }

                if (offline && mode != WidgetMode.NO_DATA) {
                    Staleness.bannerText(now, state?.updatedAtMs?.takeIf { it > 0 }, offline = true)?.let {
                        Spacer(GlanceModifier.height(6.dp))
                        StatusNote(it)
                    }
                }

                Spacer(GlanceModifier.height(if (compact) 8.dp else 10.dp))
                Row(modifier = GlanceModifier.fillMaxWidth()) {
                    PillButton(
                        "Voice note", R.drawable.ic_widget_mic,
                        openAppAction(context, AttentionNotificationService.ACTION_VOICE_NOTE),
                        primary = true, modifier = GlanceModifier.defaultWeight()
                    )
                    Spacer(GlanceModifier.width(8.dp))
                    PillButton(
                        "Ask", R.drawable.ic_widget_ask,
                        openAppAction(context, LaunchActions.ASK_VOICE),
                        primary = false, modifier = GlanceModifier.defaultWeight()
                    )
                }
            }
        }
    }

    @Composable
    private fun AttentionRow(context: Context, item: WidgetItem, now: Long, compact: Boolean) {
        val tone = WidgetModel.toneFor(item.severity)
        val meta = listOfNotNull(item.projectName, WidgetModel.shortAge(now, item.timestamp).takeIf { it.isNotEmpty() })
            .joinToString(" · ")
        Column(modifier = GlanceModifier.fillMaxWidth().padding(bottom = 6.dp)) {
            Row(
                modifier = GlanceModifier.fillMaxWidth()
                    .background(GlanceTheme.colors.surface)
                    .cornerRadius(16.dp)
                    .padding(horizontal = 10.dp, vertical = if (compact) 6.dp else 8.dp)
                    .clickable(openTabAction(context, WidgetModel.destinationFor(item))),
                verticalAlignment = Alignment.CenterVertically
            ) {
                IconChip(
                    iconRes(WidgetModel.iconFor(item.kind)),
                    tint = toneColor(tone), container = toneSoft(tone),
                    size = if (compact) 26.dp else 32.dp, iconSize = if (compact) 15.dp else 18.dp,
                    description = context.getString(R.string.widget_item_icon)
                )
                Spacer(GlanceModifier.width(10.dp))
                Column(modifier = GlanceModifier.defaultWeight()) {
                    Text(
                        item.title,
                        style = TextStyle(color = GlanceTheme.colors.onSurface, fontSize = 13.sp, fontWeight = FontWeight.Medium),
                        maxLines = 1
                    )
                    if (!compact && meta.isNotEmpty()) {
                        Text(
                            meta,
                            style = TextStyle(color = GlanceTheme.colors.onSurfaceVariant, fontSize = 12.sp),
                            maxLines = 1
                        )
                    }
                }
                if (tone == WidgetTone.URGENT) {
                    Spacer(GlanceModifier.width(8.dp))
                    Dot(WbTones.urgent)
                }
            }
        }
    }
}
