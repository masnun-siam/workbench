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

    private val codec: SecretCodec = AndroidKeystoreCodec()
    private val kv = object : KeyValueStore {
        override fun getString(key: String) = prefs.getString(key, null)
        override fun putString(key: String, value: String) { prefs.edit().putString(key, value).apply() }
        override fun remove(key: String) { prefs.edit().remove(key).apply() }
    }

    /** Profiles (including auth tokens) are stored encrypted; legacy plaintext is migrated on first read. */
    private fun writeProfiles(list: List<ServerProfile>) {
        val raw = json.encodeToString(list)
        if (!ProfileSecretMigration.writeProfilesJson(kv, codec, KEY_PROFILES, KEY_PROFILES_ENC, raw)) {
            // Keystore unavailable: keep working rather than log the user out.
            kv.remove(KEY_PROFILES_ENC)
            kv.putString(KEY_PROFILES, raw)
        }
    }

    fun getProfiles(): List<ServerProfile> {
        val raw = ProfileSecretMigration.readProfilesJson(kv, codec, KEY_PROFILES, KEY_PROFILES_ENC) ?: return emptyList()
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
        writeProfiles(existing)
        prefs.edit().putString(KEY_ACTIVE_ID, saved.id).apply()
        return saved
    }

    fun updateProfile(profile: ServerProfile) {
        val existing = getProfiles().toMutableList()
        val idx = existing.indexOfFirst { it.id == profile.id }
        if (idx >= 0) {
            existing[idx] = profile
            writeProfiles(existing)
        }
    }

    fun deleteProfile(id: String) {
        val remaining = getProfiles().filterNot { it.id == id }
        val nextActive = if (getActiveProfileId() == id) remaining.firstOrNull()?.id else getActiveProfileId()
        writeProfiles(remaining)
        prefs.edit().putString(KEY_ACTIVE_ID, nextActive).apply()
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

    fun isBgNotificationsEnabled(): Boolean = prefs.getBoolean(KEY_BG_NOTIFICATIONS, true)

    fun setBgNotificationsEnabled(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_BG_NOTIFICATIONS, enabled).apply()
    }

    fun getLastActiveRouteUrl(): String? = prefs.getString(KEY_LAST_ROUTE_URL, null)

    fun setLastActiveRouteUrl(url: String?) {
        prefs.edit().putString(KEY_LAST_ROUTE_URL, url).apply()
    }

    /** "system" | "light" | "dark"; parsed by [com.workbench.mobile.ui.ThemeMode.parse]. */
    fun getThemeModePref(): String? = prefs.getString(KEY_THEME_MODE, null)

    fun setThemeModePref(value: String) {
        prefs.edit().putString(KEY_THEME_MODE, value).apply()
    }

    /** Material You dynamic color (Android 12+). Off by default so the brand look stays. */
    fun isDynamicColorEnabled(): Boolean = prefs.getBoolean(KEY_DYNAMIC_COLOR, false)

    fun setDynamicColorEnabled(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_DYNAMIC_COLOR, enabled).apply()
    }

    companion object {
        private const val KEY_THEME_MODE = "theme_mode"
        private const val KEY_DYNAMIC_COLOR = "dynamic_color_enabled"
        private const val KEY_PROFILES = "profiles_json"
        private const val KEY_PROFILES_ENC = "profiles_json_enc"
        private const val KEY_ACTIVE_ID = "active_profile_id"
        private const val KEY_AUTO_SWITCH = "auto_switch_enabled"
        private const val KEY_BG_NOTIFICATIONS = "bg_notifications_enabled"
        private const val KEY_LAST_ROUTE_URL = "last_route_url"
    }
}
