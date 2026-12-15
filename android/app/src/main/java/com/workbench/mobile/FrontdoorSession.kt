package com.workbench.mobile

import android.content.Context

/**
 * Front-door idle sessions, matching web `frontdoorSession.ts`: once the chat has been idle
 * for FRONTDOOR_IDLE_MS, opening Ask (tab, widget, tile, or returning to the app) starts a
 * new chat. While Ask stays open, messages keep going to the current chat.
 * Activity = a message sent, a new chat event received, or Ask being left/backgrounded.
 */
object FrontdoorSession {
    const val FRONTDOOR_IDLE_MS: Long = 15 * 60_000L

    private const val PREFS = "workbench_mobile_prefs"
    private const val KEY = "frontdoor.lastActive"

    fun markActivity(context: Context, now: Long = System.currentTimeMillis()) {
        runCatching {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putLong(KEY, now).apply()
        }
    }

    fun lastActivity(context: Context): Long? = runCatching {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getLong(KEY, 0L).takeIf { it > 0L }
    }.getOrNull()

    // Engine for new chats ("hermes" default, like web `wb.frontdoor.engine`) and Claude model.
    private const val ENGINE_KEY = "frontdoor.engine"
    private const val MODEL_KEY = "frontdoor.model"

    fun engine(context: Context): String = runCatching {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(ENGINE_KEY, null)
    }.getOrNull().let { normalizeEngine(it) }

    fun setEngine(context: Context, engine: String) {
        runCatching {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(ENGINE_KEY, normalizeEngine(engine)).apply()
        }
    }

    fun model(context: Context): String = runCatching {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(MODEL_KEY, null)
    }.getOrNull().let { normalizeModel(it) }

    fun setModel(context: Context, model: String) {
        runCatching {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(MODEL_KEY, normalizeModel(model)).apply()
        }
    }

    fun normalizeEngine(v: String?): String = if (v == "claude") "claude" else "hermes"
    fun normalizeModel(v: String?): String = if (v == "haiku" || v == "sonnet" || v == "opus") v else "auto"

    /** True when the chat has been idle long enough that opening Ask should start a new one. */
    fun isIdle(lastActivity: Long?, now: Long = System.currentTimeMillis()): Boolean =
        lastActivity != null && now - lastActivity >= FRONTDOOR_IDLE_MS
}
