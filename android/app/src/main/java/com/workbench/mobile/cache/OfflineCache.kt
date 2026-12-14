package com.workbench.mobile.cache

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.File

/**
 * One cached server response: the raw JSON body the API returned, plus when we saved it.
 * Only GET response bodies for the whitelisted [OfflineCache.CACHEABLE_PATHS] are ever stored.
 * Tokens, routes and settings are never written here.
 */
@Serializable
data class CacheEntry(val path: String, val savedAtMs: Long, val body: String)

/** On-disk envelope for one profile. */
@Serializable
data class CacheFile(val version: Int = 1, val entries: List<CacheEntry> = emptyList())

/** Pure (de)serialization of the envelope, kept free of Android types so it is unit-testable. */
object CacheCodec {
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }

    fun encode(file: CacheFile): String = json.encodeToString(CacheFile.serializer(), file)

    /** Returns an empty file for blank, corrupt or future-version content instead of throwing. */
    fun decode(raw: String?): CacheFile {
        if (raw.isNullOrBlank()) return CacheFile()
        val parsed = runCatching { json.decodeFromString(CacheFile.serializer(), raw) }.getOrNull()
            ?: return CacheFile()
        return if (parsed.version == 1) parsed else CacheFile()
    }

}

/** Staleness maths and the human label for the "Offline · updated X ago" banner. */
object Staleness {
    const val STALE_AFTER_MS = 5 * 60_000L

    fun ageMs(nowMs: Long, savedAtMs: Long): Long = (nowMs - savedAtMs).coerceAtLeast(0L)

    fun isStale(nowMs: Long, savedAtMs: Long, thresholdMs: Long = STALE_AFTER_MS): Boolean =
        ageMs(nowMs, savedAtMs) >= thresholdMs

    fun ago(nowMs: Long, savedAtMs: Long): String {
        val s = ageMs(nowMs, savedAtMs) / 1000
        return when {
            s < 45 -> "just now"
            s < 90 -> "1m ago"
            s < 3600 -> "${(s + 30) / 60}m ago"
            s < 86_400 -> "${s / 3600}h ago"
            else -> "${s / 86_400}d ago"
        }
    }

    fun bannerText(nowMs: Long, savedAtMs: Long?, offline: Boolean): String? {
        if (savedAtMs == null) return null
        val prefix = if (offline) "Offline" else "Cached"
        return "$prefix · updated ${ago(nowMs, savedAtMs)}"
    }
}

/**
 * Disk-backed last-known snapshot per profile. One JSON file per profile id in [dir].
 * Thread-safe; writes are atomic (temp file + rename) and skipped when the body is unchanged.
 */
class OfflineCacheStore(private val dir: File, private val clock: () -> Long = System::currentTimeMillis) {
    private val lock = Any()
    private val loaded = HashMap<String, MutableMap<String, CacheEntry>>()

    private fun fileFor(profileId: String): File =
        File(dir, "offline_cache_" + profileId.filter { it.isLetterOrDigit() || it == '-' || it == '_' } + ".json")

    private fun entries(profileId: String): MutableMap<String, CacheEntry> =
        loaded.getOrPut(profileId) {
            val f = fileFor(profileId)
            val raw = if (f.exists()) runCatching { f.readText() }.getOrNull() else null
            CacheCodec.decode(raw).entries.associateByTo(LinkedHashMap()) { it.path }
        }

    fun get(profileId: String, path: String): CacheEntry? = synchronized(lock) { entries(profileId)[path] }

    fun put(profileId: String, path: String, body: String) {
        if (path !in CACHEABLE_PATHS || body.length > MAX_BODY_CHARS) return
        synchronized(lock) {
            val map = entries(profileId)
            if (map[path]?.body == body) return
            map[path] = CacheEntry(path, clock(), body)
            runCatching {
                dir.mkdirs()
                val target = fileFor(profileId)
                val tmp = File(dir, target.name + ".tmp")
                tmp.writeText(CacheCodec.encode(CacheFile(entries = map.values.toList())))
                if (!tmp.renameTo(target)) {
                    target.delete()
                    tmp.renameTo(target)
                }
            }
        }
    }

    fun clear(profileId: String) = synchronized(lock) {
        loaded.remove(profileId)
        fileFor(profileId).delete()
    }

    companion object {
        const val MAX_BODY_CHARS = 1_000_000

        /** Attention, runs list, quick notes and the pieces the Home screen shows. */
        val CACHEABLE_PATHS = setOf(
            "/api/attention",
            "/api/runs",
            "/api/quick-notes?view=all",
            "/api/health",
            "/api/projects",
            "/api/pinned-actions"
        )
    }
}

/** Process-wide handle, initialised from [com.workbench.mobile.WorkbenchApp]. */
object OfflineCache {
    @Volatile private var store: OfflineCacheStore? = null

    fun init(filesDir: File) {
        if (store == null) store = OfflineCacheStore(File(filesDir, "offline"))
    }

    fun store(): OfflineCacheStore? = store
}
