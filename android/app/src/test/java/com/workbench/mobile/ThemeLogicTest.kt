package com.workbench.mobile

import com.workbench.mobile.ui.NavLayout
import com.workbench.mobile.ui.ThemeMode
import com.workbench.mobile.ui.WidthClass
import com.workbench.mobile.ui.dynamicColorSupported
import com.workbench.mobile.ui.navLayoutFor
import com.workbench.mobile.ui.useTwoPane
import com.workbench.mobile.ui.widthClassFor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ThemeLogicTest {
    @Test fun parseKnownValues() {
        assertEquals(ThemeMode.SYSTEM, ThemeMode.parse("system"))
        assertEquals(ThemeMode.LIGHT, ThemeMode.parse("light"))
        assertEquals(ThemeMode.DARK, ThemeMode.parse("dark"))
        assertEquals(ThemeMode.DARK, ThemeMode.parse(" DARK "))
    }

    @Test fun parseUnknownFallsBackToSystem() {
        assertEquals(ThemeMode.SYSTEM, ThemeMode.parse(null))
        assertEquals(ThemeMode.SYSTEM, ThemeMode.parse(""))
        assertEquals(ThemeMode.SYSTEM, ThemeMode.parse("sepia"))
    }

    @Test fun prefValuesRoundTrip() {
        ThemeMode.entries.forEach { assertEquals(it, ThemeMode.parse(it.prefValue)) }
    }

    @Test fun isDarkFollowsModeAndSystem() {
        assertTrue(ThemeMode.SYSTEM.isDark(true))
        assertFalse(ThemeMode.SYSTEM.isDark(false))
        assertFalse(ThemeMode.LIGHT.isDark(true))
        assertTrue(ThemeMode.DARK.isDark(false))
    }

    @Test fun dynamicColorNeedsApi31() {
        assertFalse(dynamicColorSupported(30))
        assertTrue(dynamicColorSupported(31))
        assertTrue(dynamicColorSupported(35))
    }

    @Test fun widthClassBoundaries() {
        assertEquals(WidthClass.COMPACT, widthClassFor(360))
        assertEquals(WidthClass.COMPACT, widthClassFor(599))
        assertEquals(WidthClass.MEDIUM, widthClassFor(600))
        assertEquals(WidthClass.MEDIUM, widthClassFor(839))
        assertEquals(WidthClass.EXPANDED, widthClassFor(840))
        assertEquals(WidthClass.EXPANDED, widthClassFor(1280))
    }

    @Test fun navLayoutPerWidth() {
        assertEquals(NavLayout.BOTTOM_BAR, navLayoutFor(WidthClass.COMPACT))
        assertEquals(NavLayout.RAIL, navLayoutFor(WidthClass.MEDIUM))
        assertEquals(NavLayout.PERMANENT_DRAWER, navLayoutFor(WidthClass.EXPANDED))
    }

    @Test fun twoPaneOnlyWhenExpanded() {
        assertFalse(useTwoPane(WidthClass.COMPACT))
        assertFalse(useTwoPane(WidthClass.MEDIUM))
        assertTrue(useTwoPane(WidthClass.EXPANDED))
    }
}
