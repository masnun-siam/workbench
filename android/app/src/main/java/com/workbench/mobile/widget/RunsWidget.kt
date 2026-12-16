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
import androidx.glance.unit.ColorProvider
import com.workbench.mobile.AttentionNotificationService
import com.workbench.mobile.R
import com.workbench.mobile.cache.Staleness

/** Live agent runs: what's waiting on you, what's working, what failed. */
class RunsWidget : GlanceAppWidget() {
    companion object {
        private val SMALL = DpSize(180.dp, 110.dp)
        private val MEDIUM = DpSize(250.dp, 180.dp)
    }

    override val sizeMode = SizeMode.Responsive(setOf(SMALL, MEDIUM))

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val paired = WidgetStore.isPaired(context)
        val flow = WidgetStore.state(context)
        provideContent {
            val state by flow.collectAsState()
            WbWidgetTheme { RunsContent(context, state, paired) }
        }
    }

    @Composable
    private fun phaseColor(phase: RunPhase): ColorProvider = when (phase) {
        RunPhase.NEEDS_INPUT -> WbTones.warning
        RunPhase.ACTIVE -> WbTones.ok
        RunPhase.QUEUED -> GlanceTheme.colors.onSurfaceVariant
        RunPhase.FAILED -> WbTones.urgent
        RunPhase.DONE -> GlanceTheme.colors.onSurfaceVariant
    }

    private fun phaseLabel(phase: RunPhase): String = when (phase) {
        RunPhase.NEEDS_INPUT -> "Needs input"
        RunPhase.ACTIVE -> "Working"
        RunPhase.QUEUED -> "Queued"
        RunPhase.FAILED -> "Failed"
        RunPhase.DONE -> "Done"
    }

    @Composable
    private fun RunsContent(context: Context, state: WidgetState?, paired: Boolean) {
        val compact = LocalSize.current.height < MEDIUM.height
        val now = System.currentTimeMillis()
        val runs = state?.runs.orEmpty()
        val hasData = (state?.runsUpdatedAtMs ?: 0L) > 0L
        val offline = paired && hasData && (state?.offline == true || now - (state?.runsUpdatedAtMs ?: 0L) > WidgetModel.STALE_AFTER_MS)
        val openRuns = openAppAction(context, AttentionNotificationService.ACTION_OPEN_RUNS)
        val waiting = runs.count { WidgetModel.phaseOf(it) == RunPhase.NEEDS_INPUT }

        WidgetSurface {
            Column(modifier = GlanceModifier.fillMaxSize()) {
                WidgetHeader(title = "Runs", onClick = openRuns, iconRes = R.drawable.ic_widget_runs) {
                    if (waiting > 0) {
                        CountPill("$waiting waiting", WbTones.warningSoft, WbTones.warning)
                        Spacer(GlanceModifier.width(6.dp))
                    }
                    if (hasData) CountPill("${state?.activeRunCount ?: 0} live", GlanceTheme.colors.primaryContainer, GlanceTheme.colors.onPrimaryContainer)
                }
                Spacer(GlanceModifier.height(if (compact) 8.dp else 12.dp))
                val body = GlanceModifier.fillMaxWidth().defaultWeight()
                when {
                    !paired -> EmptyState(
                        R.drawable.ic_widget_link, "Not paired", "Open Workbench to pair with your server.",
                        GlanceTheme.colors.primary, GlanceTheme.colors.primaryContainer, compact,
                        body.clickable(openAction(context))
                    )
                    !hasData -> EmptyState(
                        R.drawable.ic_widget_sync, "Syncing…", "Waiting for the first update from Workbench.",
                        GlanceTheme.colors.primary, GlanceTheme.colors.primaryContainer, compact, body
                    )
                    runs.isEmpty() -> EmptyState(
                        R.drawable.ic_widget_check, "No active runs", "Agents are idle.",
                        WbTones.ok, WbTones.okSoft, compact, body.clickable(openRuns)
                    )
                    else -> LazyColumn(modifier = body) {
                        items(runs, itemId = { it.id.hashCode().toLong() }) { run -> RunRow(context, run, now, compact) }
                    }
                }
                if (offline) {
                    Staleness.bannerText(now, state?.runsUpdatedAtMs, offline = true)?.let {
                        Spacer(GlanceModifier.height(6.dp))
                        StatusNote(it)
                    }
                }
            }
        }
    }

    @Composable
    private fun RunRow(context: Context, run: WidgetRun, now: Long, compact: Boolean) {
        val phase = WidgetModel.phaseOf(run)
        val color = phaseColor(phase)
        val detail = listOfNotNull(
            phaseLabel(phase),
            run.activity?.takeIf { it.isNotBlank() && phase == RunPhase.ACTIVE && it != "working" },
            WidgetModel.shortAge(now, run.createdAt).takeIf { it.isNotEmpty() }
        ).joinToString(" · ")
        Column(modifier = GlanceModifier.fillMaxWidth().padding(bottom = 6.dp)) {
            Row(
                modifier = GlanceModifier.fillMaxWidth()
                    .background(GlanceTheme.colors.surface)
                    .cornerRadius(16.dp)
                    .padding(horizontal = 12.dp, vertical = if (compact) 7.dp else 9.dp)
                    .clickable(openTabAction(context, WidgetDestination("RUNS", runId = run.id))),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Dot(color, 10.dp)
                Spacer(GlanceModifier.width(10.dp))
                Column(modifier = GlanceModifier.defaultWeight()) {
                    Text(
                        run.title,
                        style = TextStyle(color = GlanceTheme.colors.onSurface, fontSize = 13.sp, fontWeight = FontWeight.Medium),
                        maxLines = 1
                    )
                    if (!compact) {
                        Text(detail, style = TextStyle(color = color, fontSize = 12.sp), maxLines = 1)
                    }
                }
                if (compact) {
                    Spacer(GlanceModifier.width(8.dp))
                    Text(
                        WidgetModel.shortAge(now, run.createdAt),
                        style = TextStyle(color = GlanceTheme.colors.onSurfaceVariant, fontSize = 12.sp),
                        maxLines = 1
                    )
                }
            }
        }
    }
}
