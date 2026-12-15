package com.workbench.mobile.widget

import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.ColorFilter
import androidx.glance.GlanceModifier
import androidx.glance.GlanceTheme
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.action.Action
import androidx.glance.action.clickable
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.appWidgetBackground
import androidx.glance.appwidget.cornerRadius
import androidx.glance.background
import androidx.glance.color.ColorProvider
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.material3.ColorProviders
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import com.workbench.mobile.AttentionNotificationService
import com.workbench.mobile.MainActivity
import com.workbench.mobile.R

/** Brand fallback for Android 8–11; 12+ follows the wallpaper (Material You). */
private val FallbackColors = ColorProviders(
    light = lightColorScheme(
        primary = Color(0xFF4F46E5), onPrimary = Color.White,
        primaryContainer = Color(0xFFE0E7FF), onPrimaryContainer = Color(0xFF312E81),
        secondary = Color(0xFF52525B), onSecondary = Color.White,
        secondaryContainer = Color(0xFFEEF0F6), onSecondaryContainer = Color(0xFF27272A),
        background = Color(0xFFFFFFFF), onBackground = Color(0xFF18181B),
        surface = Color(0xFFFFFFFF), onSurface = Color(0xFF18181B),
        surfaceVariant = Color(0xFFF1F1F4), onSurfaceVariant = Color(0xFF62626B),
        outline = Color(0xFFCFCFD6)
    ),
    dark = darkColorScheme(
        primary = Color(0xFF818CF8), onPrimary = Color(0xFF1E1B4B),
        primaryContainer = Color(0xFF312E81), onPrimaryContainer = Color(0xFFE0E7FF),
        secondary = Color(0xFFA1A1AA), onSecondary = Color(0xFF18181B),
        secondaryContainer = Color(0xFF1F1F23), onSecondaryContainer = Color(0xFFE4E4E7),
        background = Color(0xFF18181B), onBackground = Color(0xFFF4F4F5),
        surface = Color(0xFF2A2A30), onSurface = Color(0xFFF4F4F5),
        surfaceVariant = Color(0xFF27272A), onSurfaceVariant = Color(0xFFA1A1AA),
        outline = Color(0xFF3F3F46)
    )
)

@Composable
fun WbWidgetTheme(content: @Composable () -> Unit) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        GlanceTheme(content = content) // dynamic wallpaper colors
    } else {
        GlanceTheme(colors = FallbackColors, content = content)
    }
}

/** Fixed status hues (readable on light and dark surfaces), independent of the wallpaper. */
object WbTones {
    val urgent = ColorProvider(day = Color(0xFFE11D48), night = Color(0xFFFB7185))
    val warning = ColorProvider(day = Color(0xFFD97706), night = Color(0xFFFBBF24))
    val ok = ColorProvider(day = Color(0xFF059669), night = Color(0xFF34D399))
    val info = ColorProvider(day = Color(0xFF0284C7), night = Color(0xFF38BDF8))
    val urgentSoft = ColorProvider(day = Color(0xFFFFE4E6), night = Color(0xFF4C0519))
    val warningSoft = ColorProvider(day = Color(0xFFFEF3C7), night = Color(0xFF451A03))
    val okSoft = ColorProvider(day = Color(0xFFD1FAE5), night = Color(0xFF022C22))
    val infoSoft = ColorProvider(day = Color(0xFFE0F2FE), night = Color(0xFF082F49))
}

@Composable
fun toneColor(tone: WidgetTone): ColorProvider = when (tone) {
    WidgetTone.URGENT -> WbTones.urgent
    WidgetTone.WARNING -> WbTones.warning
    WidgetTone.ACTION -> GlanceTheme.colors.primary
    WidgetTone.INFO -> WbTones.info
}

@Composable
fun toneSoft(tone: WidgetTone): ColorProvider = when (tone) {
    WidgetTone.URGENT -> WbTones.urgentSoft
    WidgetTone.WARNING -> WbTones.warningSoft
    WidgetTone.ACTION -> GlanceTheme.colors.primaryContainer
    WidgetTone.INFO -> WbTones.infoSoft
}

fun iconRes(icon: WidgetIcon): Int = when (icon) {
    WidgetIcon.WAITING -> R.drawable.ic_widget_waiting
    WidgetIcon.FAILED -> R.drawable.ic_widget_failed
    WidgetIcon.PR -> R.drawable.ic_widget_pr
    WidgetIcon.TASK -> R.drawable.ic_widget_task
    WidgetIcon.ALERT -> R.drawable.ic_widget_alert
}

/** Explicit MainActivity intent carrying the same extras the notifications use. */
fun openAppIntent(context: Context, fill: Intent.() -> Unit = {}): Intent =
    Intent(context, MainActivity::class.java).apply {
        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        fill()
    }

fun openAction(context: Context, fill: Intent.() -> Unit = {}): Action =
    actionStartActivity(openAppIntent(context, fill))

fun openAppAction(context: Context, appAction: String): Action =
    openAction(context) { putExtra(AttentionNotificationService.EXTRA_ACTION, appAction) }

fun openTabAction(context: Context, dest: WidgetDestination): Action = openAction(context) {
    putExtra(AttentionNotificationService.EXTRA_OPEN_TAB, dest.tab)
    dest.runId?.let { putExtra(AttentionNotificationService.EXTRA_OPEN_RUN_ID, it) }
    dest.projectId?.let { putExtra(AttentionNotificationService.EXTRA_OPEN_PROJECT_ID, it) }
}

/** Rounded, edge-to-edge widget surface. Corner radius follows the launcher on Android 12+. */
@Composable
fun WidgetSurface(
    modifier: GlanceModifier = GlanceModifier,
    padding: Dp = 14.dp,
    content: @Composable () -> Unit
) {
    Box(
        modifier = GlanceModifier
            .fillMaxSize()
            .appWidgetBackground()
            .background(GlanceTheme.colors.widgetBackground)
            .cornerRadius(24.dp)
            .padding(padding)
            .then(modifier),
        content = content
    )
}

/** Tinted icon inside a soft rounded tile. */
@Composable
fun IconChip(
    res: Int,
    tint: ColorProvider,
    container: ColorProvider,
    size: Dp = 32.dp,
    iconSize: Dp = 18.dp,
    description: String? = null
) {
    Box(
        modifier = GlanceModifier.size(size).background(container).cornerRadius(size / 2.6f),
        contentAlignment = Alignment.Center
    ) {
        Image(
            provider = ImageProvider(res),
            contentDescription = description,
            colorFilter = ColorFilter.tint(tint),
            modifier = GlanceModifier.size(iconSize)
        )
    }
}

/** Small rounded count pill, e.g. "3". */
@Composable
fun CountPill(text: String, container: ColorProvider, content: ColorProvider) {
    Box(
        modifier = GlanceModifier.background(container).cornerRadius(10.dp).padding(horizontal = 9.dp, vertical = 3.dp),
        contentAlignment = Alignment.Center
    ) {
        Text(text, style = TextStyle(color = content, fontSize = 12.sp, fontWeight = FontWeight.Bold), maxLines = 1)
    }
}

@Composable
fun Dot(color: ColorProvider, size: Dp = 8.dp) {
    Box(GlanceModifier.size(size).background(color).cornerRadius(size / 2)) {}
}

/** Header: brand mark + title, optional trailing slot. Whole row is tappable. */
@Composable
fun WidgetHeader(
    title: String,
    onClick: Action,
    iconRes: Int = R.drawable.ic_widget_logo,
    trailing: @Composable () -> Unit = {}
) {
    Row(
        modifier = GlanceModifier.fillMaxWidth().clickable(onClick),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Image(
            provider = ImageProvider(iconRes),
            contentDescription = null,
            colorFilter = ColorFilter.tint(GlanceTheme.colors.primary),
            modifier = GlanceModifier.size(18.dp)
        )
        Spacer(GlanceModifier.width(8.dp))
        Text(
            title,
            style = TextStyle(color = GlanceTheme.colors.onSurface, fontSize = 15.sp, fontWeight = FontWeight.Bold),
            maxLines = 1,
            modifier = GlanceModifier.defaultWeight()
        )
        trailing()
    }
}

/** Filled (primary) or tonal pill button with a leading icon. */
@Composable
fun PillButton(
    label: String,
    iconRes: Int,
    onClick: Action,
    primary: Boolean,
    modifier: GlanceModifier = GlanceModifier,
    showLabel: Boolean = true
) {
    // Tonal = surface: widgetBackground maps to secondaryContainer, so that would blend in.
    val container = if (primary) GlanceTheme.colors.primary else GlanceTheme.colors.surface
    val content = if (primary) GlanceTheme.colors.onPrimary else GlanceTheme.colors.onSurface
    Row(
        modifier = modifier.height(44.dp).background(container).cornerRadius(22.dp).clickable(onClick)
            .padding(horizontal = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Image(
            provider = ImageProvider(iconRes),
            contentDescription = if (showLabel) null else label,
            colorFilter = ColorFilter.tint(content),
            modifier = GlanceModifier.size(18.dp)
        )
        if (showLabel) {
            Spacer(GlanceModifier.width(6.dp))
            Text(label, style = TextStyle(color = content, fontSize = 13.sp, fontWeight = FontWeight.Medium), maxLines = 1)
        }
    }
}

/** Centered icon + headline + hint, for not-paired / loading / all-clear states. */
@Composable
fun EmptyState(
    iconRes: Int,
    headline: String,
    hint: String?,
    tint: ColorProvider,
    container: ColorProvider,
    compact: Boolean = false,
    modifier: GlanceModifier = GlanceModifier
) {
    Column(
        modifier = modifier,
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalAlignment = Alignment.CenterVertically
    ) {
        IconChip(iconRes, tint, container, size = if (compact) 36.dp else 48.dp, iconSize = if (compact) 20.dp else 26.dp)
        Spacer(GlanceModifier.height(8.dp))
        Text(
            headline,
            style = TextStyle(color = GlanceTheme.colors.onSurface, fontSize = 15.sp, fontWeight = FontWeight.Bold),
            maxLines = 1
        )
        if (hint != null && !compact) {
            Spacer(GlanceModifier.height(2.dp))
            Text(
                hint,
                style = TextStyle(color = GlanceTheme.colors.onSurfaceVariant, fontSize = 12.sp, textAlign = androidx.glance.text.TextAlign.Center),
                maxLines = 2
            )
        }
    }
}

@Composable
fun StatusNote(text: String, color: ColorProvider = WbTones.warning, size: TextUnit = 11.sp) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Dot(color, 6.dp)
        Spacer(GlanceModifier.width(6.dp))
        Text(text, style = TextStyle(color = color, fontSize = size, fontWeight = FontWeight.Medium), maxLines = 1)
    }
}

@Composable
fun currentContext(): Context = LocalContext.current
