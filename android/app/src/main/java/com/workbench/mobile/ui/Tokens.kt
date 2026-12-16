package com.workbench.mobile.ui

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Typography
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

// ---------------------------------------------------------------------------
// Design tokens. Every screen uses these instead of literal sizes.
//
// Type: four sizes, matching the web app (caption 12 / body 14 / heading 16 / title 20),
// plus a mono variant for machine strings and numbers. Two weights: Normal and SemiBold.
// 12sp is the floor: nothing smaller, so text stays readable at default font scale.
//
// Spacing: the 4/8 grid. Related items sit closer (xs/sm) than unrelated groups (lg/xl).
// ---------------------------------------------------------------------------

object WbType {
    val Caption = 12.sp
    val Body = 14.sp
    val Heading = 16.sp
    val Title = 20.sp
    val Kpi = 22.sp

    val Regular = FontWeight.Normal
    val Strong = FontWeight.SemiBold

    /** Line heights paired with the sizes above. */
    val CaptionLine = 16.sp
    val BodyLine = 20.sp
    val HeadingLine = 24.sp
    val TitleLine = 28.sp
    val KpiLine = 28.sp
}

object WbSpace {
    val xxs = 2.dp
    val xs = 4.dp
    val sm = 8.dp
    val md = 12.dp
    val lg = 16.dp
    val xl = 24.dp
    val xxl = 32.dp
    val xxxl = 48.dp
}

object WbRadius {
    /** Control radius (buttons, inputs, terminal wells): 10dp. */
    val sm = 10.dp
    /** Card & elevated container radius: 14dp. */
    val md = 14.dp
    /** Bottom sheet & modal dialog radius: 20dp. */
    val lg = 20.dp
    val Small = RoundedCornerShape(sm)
    val Medium = RoundedCornerShape(md)
    val Large = RoundedCornerShape(lg)
}

/** Ensures a custom clickable is at least 48dp in both directions (Material touch target). */
fun Modifier.wbTapTarget(): Modifier = this.minimumInteractiveComponentSize()

/** Material typography mapped onto the four Workbench sizes, so stock M3 components match. */
val WorkbenchTypography: Typography = run {
    val base = Typography()
    fun TextStyle.wb(size: androidx.compose.ui.unit.TextUnit, line: androidx.compose.ui.unit.TextUnit, weight: FontWeight) =
        copy(fontSize = size, lineHeight = line, fontWeight = weight, letterSpacing = 0.sp)
    Typography(
        displayLarge = base.displayLarge.wb(WbType.Title, WbType.TitleLine, WbType.Strong),
        displayMedium = base.displayMedium.wb(WbType.Title, WbType.TitleLine, WbType.Strong),
        displaySmall = base.displaySmall.wb(WbType.Title, WbType.TitleLine, WbType.Strong),
        headlineLarge = base.headlineLarge.wb(WbType.Title, WbType.TitleLine, WbType.Strong),
        headlineMedium = base.headlineMedium.wb(WbType.Title, WbType.TitleLine, WbType.Strong),
        headlineSmall = base.headlineSmall.wb(WbType.Title, WbType.TitleLine, WbType.Strong),
        titleLarge = base.titleLarge.wb(WbType.Title, WbType.TitleLine, WbType.Strong),
        titleMedium = base.titleMedium.wb(WbType.Heading, WbType.HeadingLine, WbType.Strong),
        titleSmall = base.titleSmall.wb(WbType.Body, WbType.BodyLine, WbType.Strong),
        bodyLarge = base.bodyLarge.wb(WbType.Heading, WbType.HeadingLine, WbType.Regular),
        bodyMedium = base.bodyMedium.wb(WbType.Body, WbType.BodyLine, WbType.Regular),
        bodySmall = base.bodySmall.wb(WbType.Caption, WbType.CaptionLine, WbType.Regular),
        labelLarge = base.labelLarge.wb(WbType.Body, WbType.BodyLine, WbType.Strong),
        labelMedium = base.labelMedium.wb(WbType.Caption, WbType.CaptionLine, WbType.Strong),
        labelSmall = base.labelSmall.wb(WbType.Caption, WbType.CaptionLine, WbType.Strong)
    )
}

/** Monospace family for numbers, ids, branches, paths and code. */
val WbMono: FontFamily = FontFamily.Monospace
