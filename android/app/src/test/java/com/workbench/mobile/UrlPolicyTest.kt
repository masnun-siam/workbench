package com.workbench.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UrlPolicyTest {
    @Test fun allowsLoopback() {
        for (h in listOf("localhost", "LOCALHOST", "127.0.0.1", "127.5.5.5", "::1", "[::1]")) assertTrue(h, isCleartextAllowed(h))
    }

    @Test fun allowsRfc1918() {
        for (h in listOf("10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.20")) assertTrue(h, isCleartextAllowed(h))
        for (h in listOf("172.15.0.1", "172.32.0.1", "192.169.0.1", "11.0.0.1")) assertFalse(h, isCleartextAllowed(h))
    }

    @Test fun allowsLinkLocal() {
        assertTrue(isCleartextAllowed("169.254.1.1"))
        assertTrue(isCleartextAllowed("fe80::1"))
        assertFalse(isCleartextAllowed("169.253.1.1"))
        assertFalse(isCleartextAllowed("fec0::1"))
    }

    @Test fun allowsTailscaleCgnatOnly() {
        assertTrue(isCleartextAllowed("100.64.0.1"))
        assertTrue(isCleartextAllowed("100.127.255.254"))
        assertFalse(isCleartextAllowed("100.63.0.1"))
        assertFalse(isCleartextAllowed("100.128.0.1"))
    }

    @Test fun allowsMdnsAndBareHostnames() {
        assertTrue(isCleartextAllowed("macbook.local"))
        assertTrue(isCleartextAllowed("workbench"))
        assertFalse(isCleartextAllowed(".local"))
    }

    @Test fun rejectsPublicAndTsNet() {
        for (h in listOf("example.com", "box.tail1234.ts.net", "8.8.8.8", "10.0.0.1.evil.com",
            "evil.local.example.com", "999.1.1.1", "1.2.3", "", "2001:db8::1")) {
            assertFalse(h, isCleartextAllowed(h))
        }
    }

    @Test fun violationHonoursScheme() {
        assertNull(UrlPolicy.violation("https", "example.com"))
        assertNull(UrlPolicy.violation("http", "192.168.1.5"))
        assertNotNull(UrlPolicy.violation("http", "example.com"))
        assertNotNull(UrlPolicy.violation("http", "box.tail1234.ts.net"))
        assertNotNull(UrlPolicy.violation("ftp", "10.0.0.1"))
    }

    @Test fun violationForUrl() {
        assertNull(UrlPolicy.violationForUrl("https://box.tail1234.ts.net/x"))
        assertNull(UrlPolicy.violationForUrl("http://100.100.1.1:8787"))
        assertNotNull(UrlPolicy.violationForUrl("http://example.com:8787"))
        assertNotNull(UrlPolicy.violationForUrl("not a url"))
    }
}

class ProfileSecretMigrationTest {
    private class FakeKv(val m: MutableMap<String, String> = mutableMapOf()) : KeyValueStore {
        override fun getString(key: String) = m[key]
        override fun putString(key: String, value: String) { m[key] = value }
        override fun remove(key: String) { m.remove(key) }
    }

    private class FakeCodec(var failEncrypt: Boolean = false, var failDecrypt: Boolean = false) : SecretCodec {
        override fun encrypt(plain: String): String {
            if (failEncrypt) error("no keystore")
            return "enc:" + plain.reversed()
        }
        override fun decrypt(encoded: String): String? =
            if (failDecrypt || !encoded.startsWith("enc:")) null else encoded.removePrefix("enc:").reversed()
    }

    private val plainKey = "p"
    private val encKey = "e"

    @Test fun migratesPlaintextOnceAndDeletesIt() {
        val kv = FakeKv(mutableMapOf(plainKey to "[token]"))
        val codec = FakeCodec()
        assertEquals("[token]", ProfileSecretMigration.readProfilesJson(kv, codec, plainKey, encKey))
        assertNull(kv.m[plainKey])
        assertEquals("enc:]nekot[", kv.m[encKey])
        assertEquals("[token]", ProfileSecretMigration.readProfilesJson(kv, codec, plainKey, encKey))
    }

    @Test fun keepsPlaintextWhenEncryptionFails() {
        val kv = FakeKv(mutableMapOf(plainKey to "[token]"))
        val out = ProfileSecretMigration.readProfilesJson(kv, FakeCodec(failEncrypt = true), plainKey, encKey)
        assertEquals("[token]", out)
        assertEquals("[token]", kv.m[plainKey])
        assertNull(kv.m[encKey])
    }

    @Test fun keepsPlaintextWhenRoundTripFails() {
        val kv = FakeKv(mutableMapOf(plainKey to "[token]"))
        val out = ProfileSecretMigration.readProfilesJson(kv, FakeCodec(failDecrypt = true), plainKey, encKey)
        assertEquals("[token]", out)
        assertEquals("[token]", kv.m[plainKey])
    }

    @Test fun emptyWhenNothingStored() {
        assertNull(ProfileSecretMigration.readProfilesJson(FakeKv(), FakeCodec(), plainKey, encKey))
    }

    @Test fun encryptedCopyWinsAndClearsStalePlaintext() {
        val kv = FakeKv(mutableMapOf(plainKey to "old", encKey to "enc:wen"))
        assertEquals("new", ProfileSecretMigration.readProfilesJson(kv, FakeCodec(), plainKey, encKey))
        assertNull(kv.m[plainKey])
    }

    @Test fun writeEncryptsAndRemovesPlaintext() {
        val kv = FakeKv(mutableMapOf(plainKey to "old"))
        assertTrue(ProfileSecretMigration.writeProfilesJson(kv, FakeCodec(), plainKey, encKey, "abc"))
        assertNull(kv.m[plainKey])
        assertEquals("enc:cba", kv.m[encKey])
        assertFalse(ProfileSecretMigration.writeProfilesJson(kv, FakeCodec(failEncrypt = true), plainKey, encKey, "x"))
    }
}
