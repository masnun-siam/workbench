package com.workbench.mobile

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FrontdoorSessionTest {
    private val now = 1_000_000_000L

    @Test fun idleOnlyAfterFifteenMinutes() {
        assertFalse(FrontdoorSession.isIdle(now - 14 * 60_000L, now))
        assertFalse(FrontdoorSession.isIdle(now - (15 * 60_000L - 1), now))
        assertTrue(FrontdoorSession.isIdle(now - 15 * 60_000L, now))
        assertTrue(FrontdoorSession.isIdle(now - 60 * 60_000L, now))
    }

    @Test fun neverIdleWithoutRecordedActivity() {
        assertFalse(FrontdoorSession.isIdle(null, now))
    }
}
