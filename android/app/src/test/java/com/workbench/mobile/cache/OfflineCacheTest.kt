package com.workbench.mobile.cache

import com.workbench.mobile.api.WorkbenchApi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files

class OfflineCacheTest {
    private fun tmp(): File = Files.createTempDirectory("wbcache").toFile()

    @Test fun codecRoundTrips() {
        val f = CacheFile(entries = listOf(CacheEntry("/api/runs", 123L, "[{\"id\":\"r1\"}]")))
        assertEquals(f, CacheCodec.decode(CacheCodec.encode(f)))
    }

    @Test fun codecToleratesGarbageAndFutureVersions() {
        assertTrue(CacheCodec.decode(null).entries.isEmpty())
        assertTrue(CacheCodec.decode("not json").entries.isEmpty())
        assertTrue(CacheCodec.decode("{\"version\":99,\"entries\":[{\"path\":\"/api/runs\",\"savedAtMs\":1,\"body\":\"x\"}]}").entries.isEmpty())
    }

    @Test fun storePersistsAcrossInstances() {
        val dir = tmp()
        OfflineCacheStore(dir, { 1000L }).put("p1", "/api/attention", "{\"items\":[]}")
        val again = OfflineCacheStore(dir)
        val e = again.get("p1", "/api/attention")
        assertNotNull(e)
        assertEquals(1000L, e!!.savedAtMs)
        assertEquals("{\"items\":[]}", e.body)
        assertNull(again.get("p2", "/api/attention"))
    }

    @Test fun storeIgnoresNonWhitelistedPaths() {
        val dir = tmp()
        val s = OfflineCacheStore(dir)
        s.put("p1", "/api/settings", "{\"token\":\"secret\"}")
        assertNull(s.get("p1", "/api/settings"))
        assertTrue(dir.listFiles().orEmpty().isEmpty())
    }

    @Test fun unchangedBodyKeepsOriginalTimestamp() {
        var now = 1L
        val s = OfflineCacheStore(tmp(), { now })
        s.put("p", "/api/runs", "[]")
        now = 99L
        s.put("p", "/api/runs", "[]")
        assertEquals(1L, s.get("p", "/api/runs")!!.savedAtMs)
        s.put("p", "/api/runs", "[1]")
        assertEquals(99L, s.get("p", "/api/runs")!!.savedAtMs)
    }

    @Test fun profileIdIsSanitisedInFileName() {
        val dir = tmp()
        OfflineCacheStore(dir).put("../evil/id", "/api/runs", "[]")
        assertTrue(dir.listFiles().orEmpty().all { it.parentFile == dir })
    }

    @Test fun snapshotAssemblesFromStore() {
        val s = OfflineCacheStore(tmp(), { 500L })
        s.put("p", "/api/attention", "{\"items\":[{\"key\":\"k\",\"kind\":\"run_failed\",\"title\":\"T\"}],\"active_count\":1}")
        s.put("p", "/api/runs", "[{\"id\":\"r1\",\"title\":\"Run\",\"status\":\"running\"}]")
        val snap = OfflineSnapshot.load(s, "p", WorkbenchApi.SHARED_JSON)
        assertEquals("T", snap.attention!!.items.single().title)
        assertEquals("r1", snap.runs!!.single().id)
        assertNull(snap.notes)
        assertEquals(500L, snap.savedAtMs)
        assertFalse(snap.isEmpty)
        assertTrue(OfflineSnapshot.load(s, "other", WorkbenchApi.SHARED_JSON).isEmpty)
    }

    @Test fun stalenessLabels() {
        val t = 10_000_000L
        assertEquals("just now", Staleness.ago(t + 10_000, t))
        assertEquals("1m ago", Staleness.ago(t + 60_000, t))
        assertEquals("5m ago", Staleness.ago(t + 5 * 60_000, t))
        assertEquals("3h ago", Staleness.ago(t + 3 * 3_600_000, t))
        assertEquals("2d ago", Staleness.ago(t + 2 * 86_400_000, t))
        assertEquals("just now", Staleness.ago(t - 5_000, t)) // clock skew
    }

    @Test fun stalenessThresholdAndBanner() {
        assertFalse(Staleness.isStale(1_000L + 60_000, 1_000L))
        assertTrue(Staleness.isStale(1_000L + Staleness.STALE_AFTER_MS, 1_000L))
        assertEquals("Offline · updated 5m ago", Staleness.bannerText(5 * 60_000L, 0L, true))
        assertEquals("Cached · updated just now", Staleness.bannerText(0L, 0L, false))
        assertNull(Staleness.bannerText(0L, null, true))
    }
}
