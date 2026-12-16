package com.workbench.mobile.ui

import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color

// ---------------------------------------------------------------------------
// Adaptive palette.
//
// The ZincNNN / IndigoNNN / status tokens below are used across every screen. They
// keep their historical (dark-mode) names, but resolve through [WbPalette], so in light
// mode "Zinc950" is the page background (near white) and "Zinc100" is primary text
// (near black). In short: the number is the DARK-mode shade, the value follows the
// active theme. New code should keep using these tokens, never literal colors.
// ---------------------------------------------------------------------------

class WbColors(
    val zinc950: Color, val zinc900: Color, val zinc850: Color, val zinc800: Color,
    val zinc700: Color, val zinc500: Color, val zinc400: Color, val zinc200: Color,
    val zinc100: Color,
    val indigo600: Color, val indigo500: Color, val indigo400: Color,
    val emerald400: Color, val amber400: Color, val rose400: Color, val sky400: Color,
    val violet400: Color, val fuchsia400: Color, val cyan400: Color,
    val onAccent: Color = Color.White
)

// Obsidian Precision palette (matches Stitch DESIGN.md).
val DarkWbColors = WbColors(
    zinc950 = Color(0xFF09090B), zinc900 = Color(0xFF121216), zinc850 = Color(0xFF1A1A20),
    zinc800 = Color(0xFF242429), zinc700 = Color(0xFF2A2A32), zinc500 = Color(0xFF71717A),
    zinc400 = Color(0xFFA1A1AA), zinc200 = Color(0xFFE4E4E7), zinc100 = Color(0xFFF4F4F5),
    indigo600 = Color(0xFF4F46E5), indigo500 = Color(0xFF6366F1), indigo400 = Color(0xFF818CF8),
    emerald400 = Color(0xFF34D399), amber400 = Color(0xFFFBBF24), rose400 = Color(0xFFFB7185),
    sky400 = Color(0xFF38BDF8), violet400 = Color(0xFFA78BFA), fuchsia400 = Color(0xFFE879F9),
    cyan400 = Color(0xFF22D3EE),
    onAccent = Color(0xFF070707)
)

// Light shades are picked for >= 4.5:1 contrast against the light surfaces for text-sized use.
val LightWbColors = WbColors(
    zinc950 = Color(0xFFF6F6F8), zinc900 = Color(0xFFFFFFFF), zinc850 = Color(0xFFF1F1F4),
    zinc800 = Color(0xFFE2E2E7), zinc700 = Color(0xFFCFCFD6), zinc500 = Color(0xFF62626B),
    zinc400 = Color(0xFF52525B), zinc200 = Color(0xFF27272A), zinc100 = Color(0xFF18181B),
    indigo600 = Color(0xFF4F46E5), indigo500 = Color(0xFF4F46E5), indigo400 = Color(0xFF4338CA),
    emerald400 = Color(0xFF047857), amber400 = Color(0xFFB45309), rose400 = Color(0xFFBE123C),
    sky400 = Color(0xFF0369A1), violet400 = Color(0xFF6D28D9), fuchsia400 = Color(0xFFA21CAF),
    cyan400 = Color(0xFF0E7490)
)

/** Derive a palette from a Material You scheme (opt-in dynamic color). Status hues stay semantic. */
fun dynamicWbColors(scheme: ColorScheme, dark: Boolean): WbColors {
    val base = if (dark) DarkWbColors else LightWbColors
    return WbColors(
        zinc950 = scheme.background, zinc900 = scheme.surfaceContainer, zinc850 = scheme.surfaceContainerHigh,
        zinc800 = scheme.outlineVariant, zinc700 = scheme.outline, zinc500 = scheme.onSurfaceVariant,
        zinc400 = scheme.onSurfaceVariant, zinc200 = scheme.onSurface, zinc100 = scheme.onSurface,
        indigo600 = scheme.primary, indigo500 = scheme.primary,
        indigo400 = if (dark) scheme.primary else scheme.primary,
        emerald400 = base.emerald400, amber400 = base.amber400, rose400 = base.rose400,
        sky400 = base.sky400, violet400 = base.violet400, fuchsia400 = base.fuchsia400,
        cyan400 = base.cyan400, onAccent = scheme.onPrimary
    )
}

object WbPalette {
    /** Snapshot state: reads during composition/draw re-run when the theme flips. */
    var current by mutableStateOf(DarkWbColors)
    var isDark by mutableStateOf(true)
}

val Zinc950: Color get() = WbPalette.current.zinc950
val Zinc900: Color get() = WbPalette.current.zinc900
val Zinc850: Color get() = WbPalette.current.zinc850
val Zinc800: Color get() = WbPalette.current.zinc800
val Zinc700: Color get() = WbPalette.current.zinc700
val Zinc500: Color get() = WbPalette.current.zinc500
val Zinc400: Color get() = WbPalette.current.zinc400
val Zinc200: Color get() = WbPalette.current.zinc200
val Zinc100: Color get() = WbPalette.current.zinc100

val Indigo600: Color get() = WbPalette.current.indigo600
val Indigo500: Color get() = WbPalette.current.indigo500
val Indigo400: Color get() = WbPalette.current.indigo400
val Emerald400: Color get() = WbPalette.current.emerald400
val Amber400: Color get() = WbPalette.current.amber400
val Rose400: Color get() = WbPalette.current.rose400
val Sky400: Color get() = WbPalette.current.sky400
val Violet400: Color get() = WbPalette.current.violet400
val Fuchsia400: Color get() = WbPalette.current.fuchsia400
val Cyan400: Color get() = WbPalette.current.cyan400
/** Content color for text/icons placed on Indigo500/Indigo600 fills. */
val OnAccent: Color get() = WbPalette.current.onAccent

/** Terminal surfaces stay dark in both themes. */
val TerminalBackground = Color(0xFF050507)
val TerminalSurface = Color(0xFF09090B)
val TerminalForeground = Color(0xFFE4E4E7)

val WorkbenchDarkColors = darkColorScheme(
    primary = DarkWbColors.indigo500,
    onPrimary = DarkWbColors.onAccent,
    secondary = DarkWbColors.indigo400,
    onSecondary = DarkWbColors.onAccent,
    background = DarkWbColors.zinc950,
    onBackground = DarkWbColors.zinc100,
    surface = DarkWbColors.zinc900,
    onSurface = DarkWbColors.zinc100,
    surfaceVariant = DarkWbColors.zinc850,
    onSurfaceVariant = DarkWbColors.zinc400,
    outline = DarkWbColors.zinc800,
    outlineVariant = DarkWbColors.zinc700,
    error = DarkWbColors.rose400
)

val WorkbenchLightColors = lightColorScheme(
    primary = LightWbColors.indigo500,
    onPrimary = Color.White,
    secondary = LightWbColors.indigo400,
    onSecondary = Color.White,
    background = LightWbColors.zinc950,
    onBackground = LightWbColors.zinc100,
    surface = LightWbColors.zinc900,
    onSurface = LightWbColors.zinc100,
    surfaceVariant = LightWbColors.zinc850,
    onSurfaceVariant = LightWbColors.zinc400,
    outline = LightWbColors.zinc700,
    outlineVariant = LightWbColors.zinc800,
    error = LightWbColors.rose400
)

/**
 * Applies the Material scheme and swaps the adaptive palette. The palette is written
 * before [content] composes so every child reads the matching colors on the same pass.
 */
@Composable
fun WorkbenchTheme(
    dark: Boolean,
    dynamicScheme: ColorScheme? = null,
    content: @Composable () -> Unit
) {
    val scheme = dynamicScheme ?: if (dark) WorkbenchDarkColors else WorkbenchLightColors
    val palette = if (dynamicScheme != null) dynamicWbColors(dynamicScheme, dark) else if (dark) DarkWbColors else LightWbColors
    if (WbPalette.current !== palette) WbPalette.current = palette
    if (WbPalette.isDark != dark) WbPalette.isDark = dark
    MaterialTheme(colorScheme = scheme, typography = WorkbenchTypography, content = content)
}

fun statusColor(status: String): Color = when (status.lowercase()) {
    "running", "started", "interactive", "working", "in_progress" -> Indigo400
    "waiting_for_input", "blocked", "review", "queued", "pending", "expected" -> Amber400
    "completed", "done", "success", "succeeded", "open", "approved", "passed", "sent", "clean", "mergeable" -> Emerald400
    "failed", "failure", "cancelled", "timed_out", "action_required", "startup_failure", "error", "changes_requested", "conflicting", "dirty" -> Rose400
    else -> Zinc400
}

/** Appearance settings exposed to the Settings screen without threading through every call site. */
class AppearanceState(
    val mode: ThemeMode,
    val dynamicColor: Boolean,
    val dynamicSupported: Boolean,
    val onMode: (ThemeMode) -> Unit,
    val onDynamicColor: (Boolean) -> Unit
)

val LocalAppearance = androidx.compose.runtime.staticCompositionLocalOf<AppearanceState?> { null }
