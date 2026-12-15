package com.workbench.mobile.update

import android.content.pm.PackageInstaller

/** Pure decision logic for OTA installs: backoff schedule, attempt accounting, auto-install gating. */
object UpdatePolicy {
    /** Automatic retries after the first failed install: 15 min, 1 h, 4 h. */
    const val MAX_AUTO_RETRIES = 3
    private val BACKOFF_MINUTES = longArrayOf(15L, 60L, 240L)

    /** Delay before the next automatic attempt after [failures] failed automatic installs, or null if exhausted. */
    fun retryDelayMinutes(failures: Int): Long? =
        if (failures in 1..MAX_AUTO_RETRIES) BACKOFF_MINUTES[failures - 1] else null

    fun isExhausted(failures: Int): Boolean = failures > MAX_AUTO_RETRIES

    /** Epoch millis before which automatic installs must not run, or 0 when there is no backoff. */
    fun nextAttemptAtMs(nowMs: Long, failures: Int): Long =
        retryDelayMinutes(failures)?.let { nowMs + it * 60_000L } ?: 0L

    /** Attempt count for [code]: counts are per versionCode, so a newer build starts at zero. */
    fun failuresFor(storedCode: Long, storedFailures: Int, code: Long): Int =
        if (storedCode == code) storedFailures.coerceAtLeast(0) else 0

    /** Failures that mean the downloaded APK itself is bad: discard it and download again. */
    fun isCorruptFailure(status: Int): Boolean =
        status == PackageInstaller.STATUS_FAILURE_INVALID ||
            status == PackageInstaller.STATUS_FAILURE_CONFLICT ||
            status == PackageInstaller.STATUS_FAILURE_INCOMPATIBLE

    enum class Decision { NONE, INSTALL, WAIT_IDLE, WAIT_BACKOFF, NEEDS_PERMISSION, EXHAUSTED }

    /**
     * Should the verified pending APK be installed right now?
     * [appStarted]: any Workbench activity is started (visible). [busy]: dictation is active.
     * User-initiated installs bypass the idle/backoff/exhausted gates (the UI handles the busy dialog).
     */
    fun decide(
        hasPendingApk: Boolean,
        canRequestInstalls: Boolean,
        appStarted: Boolean,
        busy: Boolean,
        failures: Int,
        nowMs: Long,
        nextAttemptAtMs: Long,
        userInitiated: Boolean
    ): Decision {
        if (!hasPendingApk) return Decision.NONE
        if (!canRequestInstalls) return Decision.NEEDS_PERMISSION
        if (userInitiated) return Decision.INSTALL
        if (isExhausted(failures)) return Decision.EXHAUSTED
        if (appStarted || busy) return Decision.WAIT_IDLE
        if (nowMs < nextAttemptAtMs) return Decision.WAIT_BACKOFF
        return Decision.INSTALL
    }

    enum class ConfirmAction { LAUNCH_NOW, STORE_AND_NOTIFY }

    /** The session needs user confirmation: launch if visible, otherwise hold it and notify. */
    fun confirmAction(appInForeground: Boolean): ConfirmAction =
        if (appInForeground) ConfirmAction.LAUNCH_NOW else ConfirmAction.STORE_AND_NOTIFY
}
