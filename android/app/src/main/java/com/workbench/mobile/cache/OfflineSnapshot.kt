package com.workbench.mobile.cache

import com.workbench.mobile.api.AttentionSnapshot
import com.workbench.mobile.api.QuickNote
import com.workbench.mobile.api.RunRecord
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json

/** Last-known data for one profile, assembled from the persisted cache. */
data class OfflineSnapshot(
    val attention: AttentionSnapshot?,
    val runs: List<RunRecord>?,
    val notes: List<QuickNote>?,
    /** Newest save time across the pieces; null when nothing is cached. */
    val savedAtMs: Long?
) {
    val isEmpty: Boolean get() = attention == null && runs == null && notes == null

    companion object {
        fun load(store: OfflineCacheStore?, profileId: String, json: Json): OfflineSnapshot {
            if (store == null) return OfflineSnapshot(null, null, null, null)
            val att = store.get(profileId, "/api/attention")
            val runs = store.get(profileId, "/api/runs")
            val notes = store.get(profileId, "/api/quick-notes?view=all")
            fun <T> dec(e: CacheEntry?, ser: kotlinx.serialization.KSerializer<T>): T? =
                e?.let { runCatching { json.decodeFromString(ser, it.body) }.getOrNull() }
            return OfflineSnapshot(
                attention = dec(att, AttentionSnapshot.serializer()),
                runs = dec(runs, ListSerializer(RunRecord.serializer())),
                notes = dec(notes, ListSerializer(QuickNote.serializer())),
                savedAtMs = listOfNotNull(att, runs, notes).maxOfOrNull { it.savedAtMs }
            )
        }
    }
}
