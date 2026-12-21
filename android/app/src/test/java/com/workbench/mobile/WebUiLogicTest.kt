package com.workbench.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WebUiLogicTest {
    @Test fun startUrlIsServerRoot() {
        assertEquals("https://wb.example.ts.net/", WebUiLogic.startUrl("https://wb.example.ts.net/api/"))
        assertEquals("http://192.168.1.5:8787/", WebUiLogic.startUrl("http://192.168.1.5:8787"))
        assertEquals("https://host/", WebUiLogic.startUrl("https://HOST:443/x"))
        assertNull(WebUiLogic.startUrl("ftp://host"))
        assertNull(WebUiLogic.startUrl("not a url"))
    }

    @Test fun sameOriginStaysInside() {
        val o = WebUiLogic.originOf("http://192.168.1.5:8787")!!
        assertTrue(WebUiLogic.staysInWebView("http://192.168.1.5:8787/runs?x=1", o))
        assertFalse(WebUiLogic.staysInWebView("http://192.168.1.5:9999/", o))
        assertFalse(WebUiLogic.staysInWebView("https://192.168.1.5:8787/", o))
        assertFalse(WebUiLogic.staysInWebView("https://github.com/org/repo/pull/1", o))
        assertFalse(WebUiLogic.staysInWebView("mailto:a@b.c", o))
    }

    @Test fun defaultPortsMatch() {
        val o = WebUiLogic.originOf("https://wb.example.ts.net")!!
        assertTrue(WebUiLogic.staysInWebView("https://wb.example.ts.net:443/notes", o))
        assertEquals("https://wb.example.ts.net", o.rule())
        assertEquals("http://10.0.0.2:8787", WebUiLogic.originOf("http://10.0.0.2:8787")!!.rule())
    }

    @Test fun publicCleartextNeverStaysInside() {
        val o = WebUiLogic.originOf("http://example.com")!!
        assertFalse(WebUiLogic.staysInWebView("http://example.com/", o))
    }

    @Test fun bootstrapScriptEscapesToken() {
        val s = WebUiLogic.bootstrapScript("a\"b</script>\\", dark = true)
        assertTrue(s.contains("\"workbench_bearer_token\""))
        assertTrue(s.contains("\"a\\\"b</script>\\\\\""))
        assertTrue(s.contains("\"wb.theme\",\"dark\""))
        assertTrue(WebUiLogic.bootstrapScript("t", dark = false).contains("\"light\""))
    }

    @Test fun fallbackUrlEncodesToken() {
        assertEquals("https://h/?token=a%2Bb%26c", WebUiLogic.fallbackUrl("https://h/", "a+b&c"))
    }

    @Test fun ownerKeyChangesWithProfileOrToken() {
        val k = WebUiLogic.ownerKey("p1", "t1")
        assertEquals(k, WebUiLogic.ownerKey("p1", "t1"))
        assertNotEquals(k, WebUiLogic.ownerKey("p2", "t1"))
        assertNotEquals(k, WebUiLogic.ownerKey("p1", "t2"))
        assertFalse(k.contains("t1"))
    }

    @Test fun paletteParamIsAddedOnlyForKnownViews() {
        assertEquals("https://h/?palette=search", WebUiLogic.withPalette("https://h/", "search"))
        assertEquals("https://h/?token=t&palette=agent", WebUiLogic.withPalette("https://h/?token=t", "agent"))
        assertEquals("https://h/", WebUiLogic.withPalette("https://h/", "evil&x=1"))
        assertEquals("https://h/", WebUiLogic.withPalette("https://h/", null))
    }

    @Test fun openPaletteScriptQuotesTheView() {
        assertTrue(WebUiLogic.openPaletteScript("agent").contains("detail:\"agent\""))
        assertTrue(WebUiLogic.openPaletteScript("x');alert(1)//").contains("detail:\"search\""))
    }
}
