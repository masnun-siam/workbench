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
    val status: String = "",
    val working: Boolean = false,
    val latestName: String? = null,
    val latestCode: Long? = null,
    val lastCheckMs: Long = 0L
)
