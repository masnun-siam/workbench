package com.workbench.mobile

import android.content.Context
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

class ProfileStore(context: Context) {
    private val prefs = context.getSharedPreferences("workbench_mobile_prefs", Context.MODE_PRIVATE)
    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
    }

    fun getProfiles(): List<ServerProfile> {
        val raw = prefs.getString(KEY_PROFILES, null) ?: return emptyList()
        return runCatching { json.decodeFromString<List<ServerProfile>>(raw) }.getOrDefault(emptyList())
    }

    fun saveProfile(profile: ServerProfile): ServerProfile {
        val existing = getProfiles().toMutableList()
        val incomingUrls = profile.routes.map { it.url }.toSet()
        val idx = existing.indexOfFirst { cur ->
            cur.id == profile.id || cur.routes.any { it.url in incomingUrls }
        }
        val saved = if (idx >= 0) {
            val updated = profile.copy(id = existing[idx].id)
            existing[idx] = updated
            updated
        } else {
            existing.add(0, profile)
            profile
        }
        prefs.edit()
            .putString(KEY_PROFILES, json.encodeToString(existing))
            .putString(KEY_ACTIVE_ID, saved.id)
            .apply()
        return saved
    }

    fun updateProfile(profile: ServerProfile) {
        val existing = getProfiles().toMutableList()
        val idx = existing.indexOfFirst { it.id == profile.id }
        if (idx >= 0) {
            existing[idx] = profile
            prefs.edit().putString(KEY_PROFILES, json.encodeToString(existing)).apply()
        }
    }

    fun deleteProfile(id: String) {
        val remaining = getProfiles().filterNot { it.id == id }
        val nextActive = if (getActiveProfileId() == id) remaining.firstOrNull()?.id else getActiveProfileId()
        prefs.edit()
            .putString(KEY_PROFILES, json.encodeToString(remaining))
            .putString(KEY_ACTIVE_ID, nextActive)
            .apply()
    }

    fun getActiveProfileId(): String? = prefs.getString(KEY_ACTIVE_ID, null)

    fun setActiveProfileId(id: String?) {
        prefs.edit().putString(KEY_ACTIVE_ID, id).apply()
    }

    fun getActiveProfile(): ServerProfile? {
        val profiles = getProfiles()
        val activeId = getActiveProfileId()
        return profiles.firstOrNull { it.id == activeId } ?: profiles.firstOrNull()
    }

    fun isAutoSwitchEnabled(): Boolean = prefs.getBoolean(KEY_AUTO_SWITCH, true)

    fun setAutoSwitchEnabled(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_AUTO_SWITCH, enabled).apply()
    }

    fun isBgNotificationsEnabled(): Boolean = prefs.getBoolean(KEY_BG_NOTIFICATIONS, false)

    fun setBgNotificationsEnabled(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_BG_NOTIFICATIONS, enabled).apply()
    }

    fun getLastActiveRouteUrl(): String? = prefs.getString(KEY_LAST_ROUTE_URL, null)

    fun setLastActiveRouteUrl(url: String?) {
        prefs.edit().putString(KEY_LAST_ROUTE_URL, url).apply()
    }

    companion object {
        private const val KEY_PROFILES = "profiles_json"
        private const val KEY_ACTIVE_ID = "active_profile_id"
        private const val KEY_AUTO_SWITCH = "auto_switch_enabled"
        private const val KEY_BG_NOTIFICATIONS = "bg_notifications_enabled"
        private const val KEY_LAST_ROUTE_URL = "last_route_url"
    }
}
