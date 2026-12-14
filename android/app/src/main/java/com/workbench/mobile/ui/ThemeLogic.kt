package com.workbench.mobile.ui

/** User choice for light/dark appearance. Pure Kotlin so it is unit-testable. */
enum class ThemeMode(val prefValue: String, val label: String) {
    SYSTEM("system", "System"),
    LIGHT("light", "Light"),
    DARK("dark", "Dark");

    companion object {
        /** Unknown / missing values fall back to following the system. */
        fun parse(raw: String?): ThemeMode =
            entries.firstOrNull { it.prefValue.equals(raw?.trim(), ignoreCase = true) } ?: SYSTEM
    }

    fun isDark(systemDark: Boolean): Boolean = when (this) {
        SYSTEM -> systemDark
        LIGHT -> false
        DARK -> true
    }
}

/** Dynamic color needs Android 12 (API 31). */
fun dynamicColorSupported(sdkInt: Int): Boolean = sdkInt >= 31

/** Window width buckets (dp), matching the Material window size classes. */
enum class WidthClass { COMPACT, MEDIUM, EXPANDED }

fun widthClassFor(widthDp: Int): WidthClass = when {
    widthDp < 600 -> WidthClass.COMPACT
    widthDp < 840 -> WidthClass.MEDIUM
    else -> WidthClass.EXPANDED
}

/** How the app chrome is laid out for a width class. */
enum class NavLayout { BOTTOM_BAR, RAIL, PERMANENT_DRAWER }

fun navLayoutFor(width: WidthClass): NavLayout = when (width) {
    WidthClass.COMPACT -> NavLayout.BOTTOM_BAR
    WidthClass.MEDIUM -> NavLayout.RAIL
    WidthClass.EXPANDED -> NavLayout.PERMANENT_DRAWER
}

/** Two-pane list/detail is only used when there is room for both panes. */
fun useTwoPane(width: WidthClass): Boolean = width == WidthClass.EXPANDED
