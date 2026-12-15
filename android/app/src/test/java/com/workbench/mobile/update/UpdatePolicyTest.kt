package com.workbench.mobile.update

import android.content.pm.PackageInstaller
import com.workbench.mobile.update.UpdatePolicy.ConfirmAction
import com.workbench.mobile.update.UpdatePolicy.Decision
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdatePolicyTest {
    private fun decide(
        hasPending: Boolean = true,
        canInstall: Boolean = true,
        started: Boolean = false,
        busy: Boolean = false,
        failures: Int = 0,
        now: Long = 1_000L,
        nextAt: Long = 0L,
        user: Boolean = false
    ) = UpdatePolicy.decide(hasPending, canInstall, started, busy, failures, now, nextAt, user)

    @Test fun backoffSchedule() {
        assertEquals(15L, UpdatePolicy.retryDelayMinutes(1))
        assertEquals(60L, UpdatePolicy.retryDelayMinutes(2))
        assertEquals(240L, UpdatePolicy.retryDelayMinutes(3))
        assertNull(UpdatePolicy.retryDelayMinutes(0))
        assertNull(UpdatePolicy.retryDelayMinutes(4))
    }

    @Test fun exhaustedAfterInitialFailurePlusThreeRetries() {
        assertFalse(UpdatePolicy.isExhausted(0))
        assertFalse(UpdatePolicy.isExhausted(3))
        assertTrue(UpdatePolicy.isExhausted(4))
    }

    @Test fun nextAttemptTime() {
        assertEquals(1_000L + 15 * 60_000L, UpdatePolicy.nextAttemptAtMs(1_000L, 1))
        assertEquals(1_000L + 240 * 60_000L, UpdatePolicy.nextAttemptAtMs(1_000L, 3))
        assertEquals(0L, UpdatePolicy.nextAttemptAtMs(1_000L, 4))
    }

    @Test fun failuresArePerVersionCode() {
        assertEquals(2, UpdatePolicy.failuresFor(storedCode = 10, storedFailures = 2, code = 10))
        assertEquals(0, UpdatePolicy.failuresFor(storedCode = 10, storedFailures = 2, code = 11))
        assertEquals(0, UpdatePolicy.failuresFor(storedCode = 0, storedFailures = 0, code = 10))
    }

    @Test fun corruptFailureTypes() {
        assertTrue(UpdatePolicy.isCorruptFailure(PackageInstaller.STATUS_FAILURE_INVALID))
        assertTrue(UpdatePolicy.isCorruptFailure(PackageInstaller.STATUS_FAILURE_CONFLICT))
        assertTrue(UpdatePolicy.isCorruptFailure(PackageInstaller.STATUS_FAILURE_INCOMPATIBLE))
        assertFalse(UpdatePolicy.isCorruptFailure(PackageInstaller.STATUS_FAILURE))
        assertFalse(UpdatePolicy.isCorruptFailure(PackageInstaller.STATUS_FAILURE_STORAGE))
    }

    @Test fun installsWhenIdleAndBackgrounded() {
        assertEquals(Decision.INSTALL, decide())
    }

    @Test fun waitsWhileActivityStartedOrBusy() {
        assertEquals(Decision.WAIT_IDLE, decide(started = true))
        assertEquals(Decision.WAIT_IDLE, decide(busy = true))
    }

    @Test fun nothingPending() {
        assertEquals(Decision.NONE, decide(hasPending = false, user = true))
    }

    @Test fun needsPermission() {
        assertEquals(Decision.NEEDS_PERMISSION, decide(canInstall = false))
        assertEquals(Decision.NEEDS_PERMISSION, decide(canInstall = false, user = true))
    }

    @Test fun backoffBlocksAutoOnly() {
        assertEquals(Decision.WAIT_BACKOFF, decide(failures = 1, now = 1_000L, nextAt = 5_000L))
        assertEquals(Decision.INSTALL, decide(failures = 1, now = 5_000L, nextAt = 5_000L))
        assertEquals(Decision.INSTALL, decide(failures = 1, now = 1_000L, nextAt = 5_000L, user = true))
    }

    @Test fun exhaustedStopsAutoButNotUser() {
        assertEquals(Decision.EXHAUSTED, decide(failures = 4))
        assertEquals(Decision.EXHAUSTED, decide(failures = 4, started = true))
        assertEquals(Decision.INSTALL, decide(failures = 4, user = true))
    }

    @Test fun userInstallBypassesForegroundGate() {
        assertEquals(Decision.INSTALL, decide(started = true, user = true))
        assertEquals(Decision.INSTALL, decide(busy = true, user = true))
    }

    @Test fun waitingForIdleIsNotAFailure() {
        // Decisions never change the failure count; WAIT_IDLE with 0 failures stays at 0 and can still install later.
        assertEquals(Decision.WAIT_IDLE, decide(started = true, failures = 0))
        assertEquals(Decision.INSTALL, decide(started = false, failures = 0))
    }

    @Test fun confirmAction() {
        assertEquals(ConfirmAction.LAUNCH_NOW, UpdatePolicy.confirmAction(appInForeground = true))
        assertEquals(ConfirmAction.STORE_AND_NOTIFY, UpdatePolicy.confirmAction(appInForeground = false))
    }
}
