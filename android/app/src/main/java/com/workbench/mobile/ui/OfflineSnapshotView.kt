package com.workbench.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.workbench.mobile.api.WorkbenchApi
import com.workbench.mobile.cache.OfflineCache
import com.workbench.mobile.cache.OfflineSnapshot
import com.workbench.mobile.cache.Staleness

/** "Offline · updated 5m ago" pill. */
@Composable
fun OfflineBanner(text: String, modifier: Modifier = Modifier) {
    Row(
        modifier = modifier
            .clip(RoundedCornerShape(999.dp))
            .background(Zinc800)
            .padding(horizontal = 10.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(Icons.Default.CloudOff, contentDescription = "Offline", tint = Amber400, modifier = Modifier.size(14.dp))
        Spacer(modifier = Modifier.width(6.dp))
        Text(text, color = Amber400, fontSize = 11.sp)
    }
}

/**
 * Read-only view of the last-known attention items, runs and quick notes, shown while the app is
 * connecting or offline so a cold start is never a blank screen.
 */
@Composable
fun OfflineSnapshotSection(profileId: String, offline: Boolean, modifier: Modifier = Modifier) {
    val snap = remember(profileId) {
        OfflineSnapshot.load(OfflineCache.store(), profileId, WorkbenchApi.SHARED_JSON)
    }
    if (snap.isEmpty) return
    val banner = Staleness.bannerText(System.currentTimeMillis(), snap.savedAtMs, offline)

    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (banner != null) OfflineBanner(banner)
        val attention = snap.attention?.items.orEmpty().filter { !it.dismissed }.take(5)
        if (attention.isNotEmpty()) {
            SnapshotCard("Needs attention", attention.map { it.title.ifBlank { it.kind } })
        }
        val runs = snap.runs.orEmpty().sortedByDescending { it.createdAt }.take(5)
        if (runs.isNotEmpty()) {
            SnapshotCard("Recent runs", runs.map { "${it.title.ifBlank { "Session" }} · ${it.status}" })
        }
        val notes = snap.notes.orEmpty().filter { !it.archived && it.trashedAt == null }.take(5)
        if (notes.isNotEmpty()) {
            SnapshotCard("Quick notes", notes.map { it.title.ifBlank { it.body.lineSequence().firstOrNull().orEmpty() } })
        }
    }
}

@Composable
private fun SnapshotCard(title: String, lines: List<String>) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(Zinc900)
            .border(1.dp, Zinc800, RoundedCornerShape(12.dp))
            .padding(12.dp)
    ) {
        Text(title, color = Zinc400, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
        Spacer(modifier = Modifier.height(6.dp))
        lines.forEach {
            Text(it, color = Zinc200, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(vertical = 2.dp))
        }
    }
}
