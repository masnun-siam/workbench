package com.workbench.mobile.ui

import androidx.compose.material3.darkColorScheme
import androidx.compose.ui.graphics.Color

val Zinc950 = Color(0xFF09090B)
val Zinc900 = Color(0xFF18181B)
val Zinc850 = Color(0xFF1F1F23)
val Zinc800 = Color(0xFF27272A)
val Zinc700 = Color(0xFF3F3F46)
val Zinc500 = Color(0xFF71717A)
val Zinc400 = Color(0xFFA1A1AA)
val Zinc200 = Color(0xFFE4E4E7)
val Zinc100 = Color(0xFFF4F4F5)

val Indigo600 = Color(0xFF4F46E5)
val Indigo500 = Color(0xFF6366F1)
val Indigo400 = Color(0xFF818CF8)
val Emerald400 = Color(0xFF34D399)
val Amber400 = Color(0xFFFBBF24)
val Rose400 = Color(0xFFFB7185)
val Sky400 = Color(0xFF38BDF8)

val WorkbenchDarkColors = darkColorScheme(
    primary = Indigo500,
    onPrimary = Color.White,
    secondary = Indigo400,
    onSecondary = Color.White,
    background = Zinc950,
    onBackground = Zinc100,
    surface = Zinc900,
    onSurface = Zinc100,
    surfaceVariant = Zinc800,
    onSurfaceVariant = Zinc400,
    outline = Zinc800,
    error = Rose400
)

fun statusColor(status: String): Color = when (status.lowercase()) {
    "running", "started", "interactive", "working", "in_progress" -> Indigo400
    "waiting_for_input", "blocked", "review", "queued", "pending", "expected" -> Amber400
    "completed", "done", "success", "succeeded", "open", "approved", "passed", "sent", "clean", "mergeable" -> Emerald400
    "failed", "failure", "cancelled", "timed_out", "action_required", "startup_failure", "error", "changes_requested", "conflicting", "dirty" -> Rose400
    else -> Zinc400
}
