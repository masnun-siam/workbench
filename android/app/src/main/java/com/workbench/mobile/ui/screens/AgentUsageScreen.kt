package com.workbench.mobile.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Speed
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.workbench.mobile.GitUsageLogic
import com.workbench.mobile.api.AgentUsage
import com.workbench.mobile.api.AgentUsageGroup
import com.workbench.mobile.api.AgentUsageWindow
import com.workbench.mobile.api.AgentsUsageSnapshot
import com.workbench.mobile.api.HermesUsageLite
import com.workbench.mobile.api.WorkbenchApi
import com.workbench.mobile.ui.Amber400
import com.workbench.mobile.ui.Emerald400
import com.workbench.mobile.ui.EmptyBox
import com.workbench.mobile.ui.ErrorBanner
import com.workbench.mobile.ui.LoadingBox
import com.workbench.mobile.ui.Rose400
import com.workbench.mobile.ui.SectionLabel
import com.workbench.mobile.ui.WbCard
import com.workbench.mobile.ui.WbRadius
import com.workbench.mobile.ui.WbSpace
import com.workbench.mobile.ui.WbType
import com.workbench.mobile.ui.Zinc100
import com.workbench.mobile.ui.Zinc200
import com.workbench.mobile.ui.Zinc400
import com.workbench.mobile.ui.Zinc800
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

private const val USAGE_POLL_MS = 60_000L

/** Claude / Antigravity / OpenCode Go plan limits (5-hour, 7-day, and monthly for Go) plus front-door allowances. Mirrors the web AgentUsageCard. */
@Composable
fun AgentUsageScreen(api: WorkbenchApi) {
    val scope = rememberCoroutineScope()
    var snap by remember(api.baseUrl) { mutableStateOf(api.peekCache<AgentsUsageSnapshot>("/api/agents/usage")) }
    var hermes by remember(api.baseUrl) { mutableStateOf<HermesUsageLite?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }

    suspend fun load(refresh: Boolean) {
        if (refresh) busy = true
        coroutineScope {
            val usage = async { runCatching { api.agentsUsage(refresh) } }
            // Front-door allowances are optional; a failure must not hide the agent limits.
            val h = async { runCatching { api.hermesUsage() }.getOrNull() }
            usage.await()
                .onSuccess { snap = it; error = null }
                .onFailure { error = it.message ?: "Could not load usage" }
            hermes = h.await()
        }
        busy = false
        now = System.currentTimeMillis()
    }

    LaunchedEffect(api.baseUrl) {
        while (true) {
            load(refresh = false)
            delay(USAGE_POLL_MS)
        }
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize().padding(horizontal = WbSpace.lg),
        verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
    ) {
        item {
            Spacer(Modifier.height(WbSpace.xs))
            SectionLabel("Agent plan usage") {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    snap?.let {
                        Text("Updated ${GitUsageLogic.ago(it.checkedAt, now)}", color = Zinc400, fontSize = WbType.Caption)
                    }
                    IconButton(onClick = { scope.launch { load(refresh = true) } }, enabled = !busy) {
                        Icon(Icons.Default.Refresh, contentDescription = "Refresh agent usage", tint = Zinc400, modifier = Modifier.size(18.dp))
                    }
                }
            }
        }
        error?.let { e -> item { ErrorBanner("Could not load usage: $e", onRetry = { scope.launch { load(refresh = true) } }) } }
        val s = snap
        if (s == null) {
            if (error == null) item { LoadingBox("Checking limits…") }
        } else {
            if (s.agents.isEmpty()) item {
                EmptyBox("No agents reporting", "Claude, Antigravity and OpenCode Go plan limits appear here once the daemon reads them.", icon = Icons.Default.Speed)
            }
            items(s.agents, key = { "agent-${it.agent}" }) { a -> AgentUsageCard(a, s, now) }
            hermes?.let { h -> frontdoorItems(h, s, now) }
        }
        item { Spacer(Modifier.height(WbSpace.lg)) }
    }
}

private fun androidx.compose.foundation.lazy.LazyListScope.frontdoorItems(h: HermesUsageLite, s: AgentsUsageSnapshot, now: Long) {
    val th = h.tokenharbor
    val showOr = h.providers.any { it.provider == "openrouter" && it.configured }
    if (!th.configured && !showOr) return
    item { SectionLabel("Front-door allowances") }
    if (th.configured) item(key = "tokenharbor") {
        WbCard {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                Text("Token Harbor", color = Zinc100, fontSize = WbType.Body, fontWeight = WbType.Strong)
                th.planName?.let { Text(it, color = Zinc400, fontSize = WbType.Caption) }
            }
            Spacer(Modifier.height(WbSpace.md))
            val freePct = th.freeUsedPct ?: 0.0
            val reset = GitUsageLogic.resetsLabel(th.resetAt, now)
            UsageBar(
                label = "Free allowance",
                pct = freePct,
                value = if (th.freeDisabled) "disabled" else "${freePct.roundToInt()}%",
                note = if (th.freeExhausted) "exhausted, $reset" else reset,
                s = s
            )
            Spacer(Modifier.height(WbSpace.md))
            val planPct = if (th.planExhausted) 100.0 else th.planUsedPct ?: 0.0
            UsageBar(
                label = "${th.planName ?: "Plan"} Pass",
                pct = planPct,
                value = if (th.planName != null) "${planPct.roundToInt()}%" else "no plan",
                note = if (th.planExhausted) "exhausted, $reset" else reset,
                s = s
            )
        }
    }
    if (showOr) item(key = "openrouter") {
        WbCard {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                Text("OpenRouter", color = Zinc100, fontSize = WbType.Body, fontWeight = WbType.Strong)
                Text("paid cap", color = Zinc400, fontSize = WbType.Caption)
            }
            Spacer(Modifier.height(WbSpace.md))
            UsageBar(
                label = "Month spend",
                pct = GitUsageLogic.pctOf(h.monthlySpendUsd, h.monthlyBudgetUsd),
                value = "${usd(h.monthlySpendUsd)} / ${usd(h.monthlyBudgetUsd)}",
                note = if (h.monthlySpendUsd >= h.monthlyBudgetUsd && h.monthlyBudgetUsd > 0) "cap reached" else "",
                s = s
            )
            Spacer(Modifier.height(WbSpace.md))
            UsageBar(
                label = "Day spend",
                pct = GitUsageLogic.pctOf(h.dailySpendUsd, h.dailyBudgetUsd),
                value = "${usd(h.dailySpendUsd)} / ${usd(h.dailyBudgetUsd)}",
                note = if (h.dailySpendUsd >= h.dailyBudgetUsd && h.dailyBudgetUsd > 0) "cap reached" else "",
                s = s
            )
        }
    }
}

private fun usd(n: Double) = "$" + String.format(java.util.Locale.US, "%.2f", n)

@Composable
private fun AgentUsageCard(a: AgentUsage, s: AgentsUsageSnapshot, now: Long) {
    val stale = a.error != null
    WbCard {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
            Text(a.label, color = Zinc100, fontSize = WbType.Heading, fontWeight = WbType.Strong, modifier = Modifier.weight(1f, fill = false))
            val note = when {
                stale && a.fetchedAt != null -> "as of ${GitUsageLogic.ago(a.fetchedAt, now)}"
                a.source == "statusline" -> "statusline"
                else -> null
            }
            note?.let { Text(it, color = Zinc400, fontSize = WbType.Caption) }
        }
        a.error?.let { err ->
            Spacer(Modifier.height(WbSpace.xs))
            Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.xs), verticalAlignment = Alignment.Top) {
                Icon(Icons.Default.Warning, contentDescription = null, tint = Amber400, modifier = Modifier.size(14.dp).padding(top = 1.dp))
                Text("Unavailable: $err", color = Amber400, fontSize = WbType.Caption, lineHeight = WbType.CaptionLine)
            }
        }
        a.groups.forEachIndexed { i, g ->
            Spacer(Modifier.height(WbSpace.md))
            if (a.groups.size > 1) {
                Text(g.name, color = Zinc200, fontSize = WbType.Body, fontWeight = WbType.Strong)
                Spacer(Modifier.height(WbSpace.xs))
            }
            GroupMeters(g, s, now, stale, if (a.groups.size > 1) g.name else a.label)
            if (i < a.groups.lastIndex) Spacer(Modifier.height(WbSpace.xs))
        }
    }
}

@Composable
private fun GroupMeters(g: AgentUsageGroup, s: AgentsUsageSnapshot, now: Long, stale: Boolean, label: String) {
    val order = listOf("5h", "7d", "30d")
    val windows = g.windows.sortedBy { order.indexOf(it.window).let { i -> if (i < 0) 9 else i } }
    Column(verticalArrangement = Arrangement.spacedBy(WbSpace.md)) {
        windows.forEach { w -> WindowMeter(w, s, now, stale, label) }
        g.scoped.forEach { sc ->
            Text(
                "7-day ${sc.label} only: ${sc.usedPercent.roundToInt()}%",
                color = Zinc400,
                fontSize = WbType.Caption
            )
        }
    }
}

@Composable
private fun WindowMeter(w: AgentUsageWindow, s: AgentsUsageSnapshot, now: Long, stale: Boolean, label: String) {
    val pct = w.usedPercent.coerceIn(0.0, 100.0)
    val windowName = when (w.window) {
        "5h" -> "5-hour"
        "7d" -> "7-day"
        "30d" -> "monthly"
        else -> w.window
    }
    UsageBar(
        label = windowName,
        pct = pct,
        value = "${pct.roundToInt()}%",
        note = GitUsageLogic.resetsLabel(w.resetsAt, now),
        s = s,
        stale = stale,
        a11yLabel = "$label $windowName"
    )
}

@Composable
private fun UsageBar(
    label: String,
    pct: Double,
    value: String,
    note: String,
    s: AgentsUsageSnapshot,
    stale: Boolean = false,
    a11yLabel: String = label
) {
    val clamped = pct.coerceIn(0.0, 100.0)
    val color: Color = if (stale) Zinc400 else when (GitUsageLogic.severity(clamped, s.warningAt, s.criticalAt)) {
        GitUsageLogic.Severity.CRITICAL -> Rose400
        GitUsageLogic.Severity.WARNING -> Amber400
        GitUsageLogic.Severity.OK -> Emerald400
    }
    Column {
        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
            Text(label, color = Zinc400, fontSize = WbType.Caption)
            Text(
                text = value,
                color = if (stale) Zinc400 else color,
                fontSize = WbType.Body,
                fontWeight = WbType.Strong,
                fontFamily = com.workbench.mobile.ui.WbMono,
                style = androidx.compose.ui.text.TextStyle(fontFeatureSettings = "tnum")
            )
            Spacer(Modifier.weight(1f))
            Text(
                text = note,
                color = Zinc400,
                fontSize = WbType.Caption,
                fontFamily = com.workbench.mobile.ui.WbMono,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
        Spacer(Modifier.height(WbSpace.xs))
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(8.dp)
                .clip(androidx.compose.foundation.shape.CircleShape)
                .background(com.workbench.mobile.ui.Zinc850)
                .semantics {
                    contentDescription = "$a11yLabel $value"
                    progressBarRangeInfo = ProgressBarRangeInfo(clamped.toFloat(), 0f..100f)
                }
        ) {
            Box(
                modifier = Modifier
                    .fillMaxHeight()
                    .fillMaxWidth((clamped / 100).toFloat())
                    .clip(androidx.compose.foundation.shape.CircleShape)
                    .background(color)
            )
        }
    }
}
