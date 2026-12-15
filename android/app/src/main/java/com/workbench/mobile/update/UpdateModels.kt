package com.workbench.mobile.update

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

@Serializable
data class LatestApk(
    @SerialName("version_code") val versionCode: Long = 0L,
    @SerialName("version_name") val versionName: String = "",
    val sha256: String = "",
    val size: Long = 0L,
    val notes: String = "",
    @SerialName("published_at") val publishedAt: String = ""
)

@Serializable
data class UpdateReport(
    @SerialName("version_code") val versionCode: Long,
    @SerialName("version_name") val versionName: String,
    @SerialName("checked_at") val checkedAt: String
)

data class UpdateUiState(
    /** Human-readable status for display. */
    val status: String = "",
    val working: Boolean = false,
    val latestName: String? = null,
    val latestCode: Long? = null,
    val lastCheckMs: Long = 0L,
    /** Version of the verified APK waiting on disk, if any. */
    val pendingVersionName: String? = null,
    val pendingVersionCode: Long? = null,
    /** A verified APK is on disk and the user can trigger "Restart now". */
    val readyToInstall: Boolean = false,
    /** A session is waiting for the system install confirmation. */
    val awaitingConfirm: Boolean = false,
    val failedReason: String? = null,
    /** Failed automatic install attempts for the pending versionCode. */
    val attempts: Int = 0,
    /** Automatic retries are used up; only a manual Retry/Check continues. */
    val exhausted: Boolean = false
)
