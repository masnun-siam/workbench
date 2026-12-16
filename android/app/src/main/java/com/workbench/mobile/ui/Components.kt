package com.workbench.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.TextButton
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextFieldColors
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
fun WbCard(
    modifier: Modifier = Modifier,
    borderColor: Color = Zinc800,
    backgroundColor: Color = Zinc900,
    accentBarColor: Color? = null,
    onClick: (() -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit
) {
    val base = modifier
        .fillMaxWidth()
        .clip(WbRadius.Medium)
        .background(backgroundColor)
        .border(1.dp, borderColor, WbRadius.Medium)
    val finalMod = if (onClick != null) base.clickable(role = Role.Button, onClick = onClick) else base
    if (accentBarColor != null) {
        Row(modifier = finalMod.height(IntrinsicSize.Min)) {
            Box(
                modifier = Modifier
                    .width(3.dp)
                    .fillMaxHeight()
                    .background(accentBarColor)
            )
            Column(
                modifier = Modifier
                    .weight(1f)
                    .padding(WbSpace.lg),
                content = content
            )
        }
    } else {
        Column(
            modifier = finalMod.padding(WbSpace.lg),
            content = content
        )
    }
}

@Composable
fun WbKpiTile(
    value: String,
    label: String,
    valueColor: Color,
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null
) {
    val base = modifier
        .clip(WbRadius.Medium)
        .background(Zinc900)
        .border(1.dp, Zinc800, WbRadius.Medium)
    val clickableMod = if (onClick != null) base.clickable(role = Role.Button, onClick = onClick) else base
    Column(
        modifier = clickableMod.padding(horizontal = WbSpace.md, vertical = WbSpace.md),
        verticalArrangement = Arrangement.spacedBy(WbSpace.xxs)
    ) {
        Text(
            text = value,
            color = valueColor,
            fontSize = WbType.Kpi,
            lineHeight = WbType.KpiLine,
            fontWeight = WbType.Strong,
            fontFamily = WbMono,
            style = androidx.compose.ui.text.TextStyle(fontFeatureSettings = "tnum"),
            maxLines = 1
        )
        Text(
            text = label,
            color = Zinc400,
            fontSize = WbType.Caption,
            lineHeight = WbType.CaptionLine,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
fun WbSegmentedControl(
    options: List<String>,
    selectedIndex: Int,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(WbRadius.Small)
            .background(Zinc850)
            .border(1.dp, Zinc700, WbRadius.Small)
            .padding(WbSpace.xs),
        horizontalArrangement = Arrangement.spacedBy(WbSpace.xs)
    ) {
        options.forEachIndexed { idx, label ->
            val selected = idx == selectedIndex
            Box(
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(8.dp))
                    .background(if (selected) Indigo500.copy(alpha = 0.16f) else Color.Transparent)
                    .then(
                        if (selected) Modifier.border(1.dp, Indigo500.copy(alpha = 0.4f), RoundedCornerShape(8.dp))
                        else Modifier
                    )
                    .minimumInteractiveComponentSize()
                    .semantics { this.selected = selected }
                    .clickable(role = Role.Tab) { onSelect(idx) }
                    .padding(horizontal = WbSpace.sm, vertical = WbSpace.sm),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    text = label,
                    color = if (selected) Indigo400 else Zinc400,
                    fontSize = WbType.Caption,
                    fontWeight = if (selected) WbType.Strong else WbType.Regular,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
    }
}

@Composable
fun StatusPill(
    text: String,
    color: Color = statusColor(text),
    modifier: Modifier = Modifier
) {
    Row(
        modifier = modifier
            .clip(CircleShape)
            .background(color.copy(alpha = 0.14f))
            .border(1.dp, color.copy(alpha = 0.35f), CircleShape)
            .padding(horizontal = WbSpace.sm, vertical = WbSpace.xxs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(WbSpace.xs)
    ) {
        Box(
            modifier = Modifier
                .size(6.dp)
                .clip(CircleShape)
                .background(color)
        )
        Text(
            // Server states arrive as OPEN / CHANGES_REQUESTED; show them like the other pills.
            text = text.replace('_', ' ').let { t -> if (t.any { it.isLetter() } && t == t.uppercase()) t.lowercase() else t },
            color = color,
            fontSize = WbType.Caption,
            lineHeight = WbType.CaptionLine,
            fontWeight = WbType.Strong,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
fun SectionLabel(
    title: String,
    trailing: @Composable (() -> Unit)? = null
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = WbSpace.xs),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = title,
            color = Zinc200,
            fontSize = WbType.Body,
            fontWeight = WbType.Strong,
            modifier = Modifier.semantics { heading() }
        )
        trailing?.invoke()
    }
}

@Composable
fun FilterChipPill(
    label: String,
    selected: Boolean,
    onClick: () -> Unit
) {
    val bg = if (selected) Indigo500.copy(alpha = 0.16f) else Zinc850
    val border = if (selected) Indigo500.copy(alpha = 0.65f) else Zinc700
    val fg = if (selected) Indigo400 else Zinc400
    Box(
        modifier = Modifier
            .minimumInteractiveComponentSize()
            .clip(CircleShape)
            .background(bg)
            .border(1.dp, border, CircleShape)
            .semantics { this.selected = selected }
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = WbSpace.md, vertical = WbSpace.sm),
        contentAlignment = Alignment.Center
    ) {
        Text(
            text = label,
            color = fg,
            fontSize = WbType.Caption,
            fontWeight = if (selected) WbType.Strong else WbType.Regular
        )
    }
}

@Composable
fun LoadingBox(label: String = "Loading…") {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = WbSpace.xxxl),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(WbSpace.md)
    ) {
        CircularProgressIndicator(
            color = Indigo500,
            modifier = Modifier.size(28.dp).clearAndSetSemantics { },
            strokeWidth = 2.5.dp
        )
        Text(text = label, color = Zinc400, fontSize = WbType.Caption)
    }
}

/**
 * Empty state. Always say what the list is for and, when possible, how to fill it:
 * pass [actionLabel] + [onAction] for a direct next step.
 */
@Composable
fun EmptyBox(
    title: String,
    subtitle: String? = null,
    icon: ImageVector? = null,
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null
) {
    WbCard(backgroundColor = Zinc900.copy(alpha = 0.5f)) {
        Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(WbSpace.md)) {
            if (icon != null) {
                Box(
                    modifier = Modifier
                        .size(40.dp)
                        .clip(CircleShape)
                        .background(Indigo500.copy(alpha = 0.12f)),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(icon, contentDescription = null, tint = Indigo400, modifier = Modifier.size(20.dp))
                }
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(text = title, color = Zinc200, fontSize = WbType.Body, fontWeight = WbType.Strong)
                if (!subtitle.isNullOrBlank()) {
                    Spacer(modifier = Modifier.height(WbSpace.xs))
                    Text(text = subtitle, color = Zinc400, fontSize = WbType.Caption, lineHeight = WbType.CaptionLine)
                }
                if (actionLabel != null && onAction != null) {
                    Spacer(modifier = Modifier.height(WbSpace.xs))
                    TextButton(onClick = onAction, contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 0.dp)) {
                        Text(actionLabel, color = Indigo400, fontSize = WbType.Body, fontWeight = WbType.Strong)
                    }
                }
            }
        }
    }
}

/** Error banner. Pass [onRetry] whenever the failed action can be re-run. */
@Composable
fun ErrorBanner(message: String, onRetry: (() -> Unit)? = null) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(WbRadius.Small)
            .background(Rose400.copy(alpha = 0.12f))
            .border(1.dp, Rose400.copy(alpha = 0.35f), WbRadius.Small)
            .semantics { liveRegion = LiveRegionMode.Polite }
            .padding(start = WbSpace.md, end = if (onRetry != null) WbSpace.xs else WbSpace.md, top = WbSpace.md, bottom = WbSpace.md),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(text = message, color = Rose400, fontSize = WbType.Caption, lineHeight = WbType.CaptionLine, modifier = Modifier.weight(1f))
        if (onRetry != null) {
            TextButton(onClick = onRetry) {
                Text("Retry", color = Rose400, fontSize = WbType.Caption, fontWeight = WbType.Strong)
            }
        }
    }
}

@Composable
fun wbTextFieldColors(): TextFieldColors = OutlinedTextFieldDefaults.colors(
    focusedBorderColor = Indigo500,
    unfocusedBorderColor = Zinc700,
    focusedContainerColor = Zinc850,
    unfocusedContainerColor = Zinc850,
    focusedTextColor = Zinc100,
    unfocusedTextColor = Zinc100,
    cursorColor = Indigo400,
    focusedPlaceholderColor = Zinc500,
    unfocusedPlaceholderColor = Zinc500
)

@Composable
fun MonoBlock(text: String, modifier: Modifier = Modifier) {
    Box(
        modifier = modifier
            .fillMaxWidth()
            .clip(WbRadius.Small)
            .background(TerminalBackground)
            .border(1.dp, Zinc800, WbRadius.Small)
            .padding(WbSpace.md)
    ) {
        Text(
            text = text,
            color = TerminalForeground,
            fontSize = WbType.Caption,
            fontFamily = WbMono,
            lineHeight = WbType.CaptionLine
        )
    }
}
