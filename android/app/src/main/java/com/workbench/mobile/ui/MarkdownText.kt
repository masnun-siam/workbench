package com.workbench.mobile.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.ClickableText
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private sealed class MdBlock {
    data class Heading(val level: Int, val text: String) : MdBlock()
    data class CodeBlock(val lang: String, val code: String) : MdBlock()
    data class Quote(val text: String) : MdBlock()
    data class Bullet(val indent: Int, val marker: String, val text: String) : MdBlock()
    data class Table(val headers: List<String>, val rows: List<List<String>>) : MdBlock()
    data class Details(val summary: String, val body: String) : MdBlock()
    data object Divider : MdBlock()
    data class Paragraph(val text: String) : MdBlock()
}

private val MD_HEADING_REGEX = Regex("^(#{1,6})\\s+(.*)$")
private val MD_CHECK_REGEX = Regex("^(\\s*)[-*+]\\s+\\[([ xX])\\]\\s+(.*)$")
private val MD_UL_REGEX = Regex("^(\\s*)[-*+]\\s+(.*)$")
private val MD_OL_REGEX = Regex("^(\\s*)(\\d+\\.)\\s+(.*)$")
private val MD_UL_PREFIX_REGEX = Regex("^\\s*[-*+]\\s+")
private val MD_OL_PREFIX_REGEX = Regex("^\\s*\\d+\\.\\s+")

private val HTML_COMMENT_REGEX = Regex("<!--[\\s\\S]*?-->")
private val HTML_DETAILS_REGEX = Regex("<details[^>]*>\\s*(?:<summary[^>]*>([\\s\\S]*?)</summary>)?([\\s\\S]*?)</details>", RegexOption.IGNORE_CASE)
private val HTML_ANCHOR_REGEX = Regex("<a\\s+[^>]*href=[\"']([^\"']+)[\"'][^>]*>([\\s\\S]*?)</a>", RegexOption.IGNORE_CASE)
private val HTML_STRONG_REGEX = Regex("<(?:strong|b)>([\\s\\S]*?)</(?:strong|b)>", RegexOption.IGNORE_CASE)
private val HTML_EM_REGEX = Regex("<(?:em|i)>([\\s\\S]*?)</(?:em|i)>", RegexOption.IGNORE_CASE)
private val HTML_CODE_REGEX = Regex("<code>([\\s\\S]*?)</code>", RegexOption.IGNORE_CASE)
private val HTML_DEL_REGEX = Regex("<(?:del|s)>([\\s\\S]*?)</(?:del|s)>", RegexOption.IGNORE_CASE)
private val HTML_BR_REGEX = Regex("<br\\s*/?>", RegexOption.IGNORE_CASE)
private val HTML_HR_REGEX = Regex("<hr\\s*/?>", RegexOption.IGNORE_CASE)
private val HTML_HEADING_REGEX = Regex("<h([1-6])[^>]*>([\\s\\S]*?)</h\\1>", RegexOption.IGNORE_CASE)
private val HTML_LI_OPEN_REGEX = Regex("<li[^>]*>\\s*", RegexOption.IGNORE_CASE)
private val HTML_WRAPPER_TAG_REGEX = Regex("</?(?:p|ul|ol|li|blockquote|div|span|table|thead|tbody|tr|th|td|sup|sub|picture|source|img|kbd|summary|details)[^>]*>", RegexOption.IGNORE_CASE)
private val HTML_WHITESPACE_REGEX = Regex("\\s+")
private val HTML_BULLET_NL_REGEX = Regex("- \\n+")
private val HTML_MULTI_NL_REGEX = Regex("\\n{3,}")

private fun decodeHtmlEntities(s: String): String = s
    .replace("&amp;", "&")
    .replace("&lt;", "<")
    .replace("&gt;", ">")
    .replace("&quot;", "\"")
    .replace("&#39;", "'")
    .replace("&apos;", "'")
    .replace("&nbsp;", " ")

private fun normalizeInlineHtml(raw: String): String {
    if (!raw.contains('<')) return raw
    var s = HTML_COMMENT_REGEX.replace(raw, "")
    s = HTML_ANCHOR_REGEX.replace(s) { m ->
        val url = m.groupValues[1].trim()
        val label = HTML_WRAPPER_TAG_REGEX.replace(m.groupValues[2], "").replace(HTML_WHITESPACE_REGEX, " ").trim()
        "[$label]($url)"
    }
    s = HTML_STRONG_REGEX.replace(s) { "**${it.groupValues[1].trim()}**" }
    s = HTML_EM_REGEX.replace(s) { "*${it.groupValues[1].trim()}*" }
    s = HTML_CODE_REGEX.replace(s) { "`${it.groupValues[1].trim()}`" }
    s = HTML_DEL_REGEX.replace(s) { "~~${it.groupValues[1].trim()}~~" }
    s = HTML_HEADING_REGEX.replace(s) { m ->
        val lvl = m.groupValues[1].toIntOrNull()?.coerceIn(1, 6) ?: 3
        "\n${"#".repeat(lvl)} ${m.groupValues[2].trim()}\n"
    }
    s = HTML_BR_REGEX.replace(s, "\n")
    s = HTML_HR_REGEX.replace(s, "\n---\n")
    s = HTML_LI_OPEN_REGEX.replace(s, "\n- ")
    s = HTML_WRAPPER_TAG_REGEX.replace(s, "\n")
    s = decodeHtmlEntities(s)
    s = HTML_BULLET_NL_REGEX.replace(s, "- ")
    s = HTML_MULTI_NL_REGEX.replace(s, "\n\n")
    return s.trim()
}

private fun parseMarkdownBlocks(raw: String): List<MdBlock> {
    val normalizedRaw = raw.replace("\r\n", "\n")
    if (normalizedRaw.contains("<details", ignoreCase = true) && !normalizedRaw.trimStart().startsWith("```")) {
        val result = mutableListOf<MdBlock>()
        var cursor = 0
        for (m in HTML_DETAILS_REGEX.findAll(normalizedRaw)) {
            if (m.range.first > cursor) {
                result.addAll(parseMarkdownBlocksPlain(normalizedRaw.substring(cursor, m.range.first)))
            }
            val summaryRaw = m.groupValues[1].ifBlank { "Details" }
            val summaryClean = normalizeInlineHtml(summaryRaw).replace("\n", " ").trim().ifBlank { "Details" }
            val bodyClean = normalizeInlineHtml(m.groupValues[2])
            result.add(MdBlock.Details(summaryClean, bodyClean))
            cursor = m.range.last + 1
        }
        if (cursor < normalizedRaw.length) {
            result.addAll(parseMarkdownBlocksPlain(normalizedRaw.substring(cursor)))
        }
        if (result.isNotEmpty()) return result
    }
    return parseMarkdownBlocksPlain(normalizedRaw)
}

private fun parseMarkdownBlocksPlain(raw: String): List<MdBlock> {
    val prepared = if (raw.contains('<') && !raw.contains("```")) normalizeInlineHtml(raw) else raw
    val lines = prepared.lines()
    val blocks = mutableListOf<MdBlock>()
    var i = 0
    while (i < lines.size) {
        val line = lines[i]
        val trimmed = line.trim()

        if (trimmed.isEmpty()) {
            i++
            continue
        }

        // Fenced code block
        if (trimmed.startsWith("```")) {
            val lang = trimmed.removePrefix("```").trim()
            val codeLines = mutableListOf<String>()
            i++
            while (i < lines.size && !lines[i].trim().startsWith("```")) {
                codeLines.add(lines[i])
                i++
            }
            if (i < lines.size) i++ // consume closing ```
            blocks.add(MdBlock.CodeBlock(lang, codeLines.joinToString("\n")))
            continue
        }

        // Horizontal rule
        if (trimmed == "---" || trimmed == "***" || trimmed == "___") {
            blocks.add(MdBlock.Divider)
            i++
            continue
        }

        // Heading
        val headingMatch = MD_HEADING_REGEX.find(trimmed)
        if (headingMatch != null) {
            val level = headingMatch.groupValues[1].length
            blocks.add(MdBlock.Heading(level, headingMatch.groupValues[2]))
            i++
            continue
        }

        // Pipe table (header + separator row)
        if (trimmed.contains("|") && i + 1 < lines.size && isTableSeparator(lines[i + 1].trim())) {
            val headers = splitTableRow(trimmed)
            i += 2
            val rows = mutableListOf<List<String>>()
            while (i < lines.size && lines[i].trim().contains("|") && lines[i].trim().isNotEmpty()) {
                rows.add(splitTableRow(lines[i].trim()))
                i++
            }
            blocks.add(MdBlock.Table(headers, rows))
            continue
        }

        // Blockquote
        if (trimmed.startsWith(">")) {
            val quoteLines = mutableListOf<String>()
            while (i < lines.size && lines[i].trim().startsWith(">")) {
                quoteLines.add(lines[i].trim().removePrefix(">").trimStart())
                i++
            }
            blocks.add(MdBlock.Quote(quoteLines.joinToString("\n")))
            continue
        }

        // Checklist item
        val checkMatch = MD_CHECK_REGEX.find(line)
        if (checkMatch != null) {
            val indent = (checkMatch.groupValues[1].length / 2).coerceAtMost(3)
            val checked = checkMatch.groupValues[2].equals("x", ignoreCase = true)
            blocks.add(MdBlock.Bullet(indent, if (checked) "☑" else "☐", checkMatch.groupValues[3]))
            i++
            continue
        }

        // Unordered list item
        val ulMatch = MD_UL_REGEX.find(line)
        if (ulMatch != null) {
            val indent = (ulMatch.groupValues[1].length / 2).coerceAtMost(3)
            blocks.add(MdBlock.Bullet(indent, "•", ulMatch.groupValues[2]))
            i++
            continue
        }

        // Ordered list item
        val olMatch = MD_OL_REGEX.find(line)
        if (olMatch != null) {
            val indent = (olMatch.groupValues[1].length / 2).coerceAtMost(3)
            blocks.add(MdBlock.Bullet(indent, olMatch.groupValues[2], olMatch.groupValues[3]))
            i++
            continue
        }

        // Paragraph: collect contiguous normal lines
        val para = mutableListOf<String>()
        while (i < lines.size) {
            val cur = lines[i]
            val curTrim = cur.trim()
            if (curTrim.isEmpty() ||
                curTrim.startsWith("```") ||
                curTrim.startsWith("#") ||
                curTrim.startsWith(">") ||
                curTrim == "---" || curTrim == "***" || curTrim == "___" ||
                MD_UL_PREFIX_REGEX.containsMatchIn(cur) ||
                MD_OL_PREFIX_REGEX.containsMatchIn(cur) ||
                (curTrim.contains("|") && i + 1 < lines.size && isTableSeparator(lines[i + 1].trim()))
            ) {
                break
            }
            para.add(cur)
            i++
        }
        if (para.isNotEmpty()) {
            blocks.add(MdBlock.Paragraph(para.joinToString("\n")))
        } else {
            i++
        }
    }
    return blocks
}

private fun isTableSeparator(line: String): Boolean {
    if (!line.contains("-")) return false
    val stripped = line.replace("|", "").replace(":", "").replace("-", "").replace(" ", "")
    return stripped.isEmpty()
}

private fun splitTableRow(line: String): List<String> =
    line.trim().removePrefix("|").removeSuffix("|")
        .replace("\\|", "\u0000")
        .split("|")
        .map { it.replace("\u0000", "|").trim() }

private val INLINE_TOKEN_REGEX = Regex(
    """(`[^`\n]+`)|(\[[^\]\n]+\]\([^)\n]+\))|(https?://[^\s<>\[\](),"']+)|(\*\*[^*\n]+\*\*)|((?<![\w])__[^_\n]+__(?![\w]))|(~~[^~\n]+~~)|(\*[^*\n]+\*)|((?<![\w])_[^_\n]+_(?![\w]))"""
)

fun buildInlineMarkdown(text: String, baseColor: Color = Zinc100): AnnotatedString = buildAnnotatedString {
    var cursor = 0
    for (match in INLINE_TOKEN_REGEX.findAll(text)) {
        if (match.range.first > cursor) {
            withStyle(SpanStyle(color = baseColor)) {
                append(text.substring(cursor, match.range.first))
            }
        }
        val token = match.value
        when {
            token.startsWith("`") && token.endsWith("`") -> {
                withStyle(
                    SpanStyle(
                        color = Indigo400,
                        background = Zinc800,
                        fontFamily = WbMono
                    )
                ) {
                    append(" ${token.substring(1, token.length - 1)} ")
                }
            }
            token.startsWith("[") && token.contains("](") -> {
                val closeBracket = token.indexOf("](")
                val label = token.substring(1, closeBracket)
                val url = token.substring(closeBracket + 2, token.length - 1)
                pushStringAnnotation(tag = "URL", annotation = url)
                withStyle(
                    SpanStyle(
                        color = Indigo400,
                        textDecoration = TextDecoration.Underline,
                        fontWeight = WbType.Strong
                    )
                ) {
                    append(label)
                }
                pop()
            }
            token.startsWith("http://") || token.startsWith("https://") -> {
                val cleanUrl = token.trimEnd('.', ',', ';', ':', '!', '?')
                val trailing = token.removePrefix(cleanUrl)
                pushStringAnnotation(tag = "URL", annotation = cleanUrl)
                withStyle(
                    SpanStyle(
                        color = Indigo400,
                        textDecoration = TextDecoration.Underline,
                        fontWeight = WbType.Strong
                    )
                ) {
                    append(cleanUrl)
                }
                pop()
                if (trailing.isNotEmpty()) {
                    withStyle(SpanStyle(color = baseColor)) { append(trailing) }
                }
            }
            (token.startsWith("**") && token.endsWith("**")) || (token.startsWith("__") && token.endsWith("__")) -> {
                withStyle(SpanStyle(color = Zinc100, fontWeight = WbType.Strong)) {
                    append(token.substring(2, token.length - 2))
                }
            }
            token.startsWith("~~") && token.endsWith("~~") -> {
                withStyle(SpanStyle(color = Zinc400, textDecoration = TextDecoration.LineThrough)) {
                    append(token.substring(2, token.length - 2))
                }
            }
            (token.startsWith("*") && token.endsWith("*")) || (token.startsWith("_") && token.endsWith("_")) -> {
                withStyle(SpanStyle(color = baseColor, fontStyle = FontStyle.Italic)) {
                    append(token.substring(1, token.length - 1))
                }
            }
            else -> append(token)
        }
        cursor = match.range.last + 1
    }
    if (cursor < text.length) {
        withStyle(SpanStyle(color = baseColor)) {
            append(text.substring(cursor))
        }
    }
}

/**
 * Lets a screen intercept link taps before they become an ACTION_VIEW intent. Return true when the
 * link was handled (e.g. an in-app `/?tab=notes&path=...` deep link from the Ask chat).
 */
val LocalMarkdownLinkHandler = compositionLocalOf<((String) -> Boolean)?> { null }

/** The absolute note path of a `/?tab=notes&path=<abs path>` deep link, or null for other links. */
fun noteDeepLinkPath(url: String): String? {
    if (!url.startsWith("/?") && !url.startsWith("?")) return null
    val uri = Uri.parse(url)
    if (uri.getQueryParameter("tab") != "notes") return null
    return uri.getQueryParameter("path")?.takeIf { it.isNotBlank() }
}

@Suppress("DEPRECATION")
@Composable
private fun InlineMarkdownText(
    text: String,
    color: Color,
    fontSize: TextUnit,
    lineHeight: TextUnit,
    fontWeight: FontWeight = WbType.Regular,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val linkHandler = LocalMarkdownLinkHandler.current
    val annotated = remember(text, color) { buildInlineMarkdown(text, color) }
    ClickableText(
        text = annotated,
        style = TextStyle(
            color = color,
            fontSize = fontSize,
            lineHeight = lineHeight,
            fontWeight = fontWeight
        ),
        modifier = modifier,
        onClick = { offset ->
            annotated.getStringAnnotations(tag = "URL", start = offset, end = offset)
                .firstOrNull()?.let { ann ->
                    if (linkHandler?.invoke(ann.item) == true) return@let
                    runCatching {
                        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(ann.item)).apply {
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                        context.startActivity(intent)
                    }
                }
        }
    )
}

/**
 * Renders a pipe table as a real grid: every column is as wide as its widest cell (capped so long
 * cells wrap), every row as tall as its tallest cell, with 1px grid lines. Scrolls sideways when
 * the table is wider than the screen.
 */
@Composable
private fun MarkdownTable(block: MdBlock.Table, color: Color) {
    val colCount = maxOf(block.headers.size, block.rows.maxOfOrNull { it.size } ?: 0)
    if (colCount == 0) return
    val allRows = listOf(block.headers) + block.rows
    val gridLine = Zinc800
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .clip(WbRadius.Small)
            .border(1.dp, gridLine, WbRadius.Small)
            .horizontalScroll(rememberScrollState())
    ) {
        Layout(
            modifier = Modifier.background(gridLine),
            content = {
                allRows.forEachIndexed { r, row ->
                    for (c in 0 until colCount) {
                        val header = r == 0
                        Box(
                            modifier = Modifier
                                .background(
                                    when {
                                        header -> Zinc900
                                        r % 2 == 0 -> Zinc850
                                        else -> Zinc950
                                    }
                                )
                                .padding(horizontal = WbSpace.sm, vertical = WbSpace.sm)
                        ) {
                            InlineMarkdownText(
                                text = row.getOrElse(c) { "" },
                                color = if (header) Zinc100 else color,
                                fontSize = WbType.Caption,
                                lineHeight = WbType.CaptionLine,
                                fontWeight = if (header) WbType.Strong else WbType.Regular
                            )
                        }
                    }
                }
            }
        ) { measurables, _ ->
            val gap = 1
            val maxCol = 260.dp.roundToPx()
            val minCol = 32.dp.roundToPx()
            val rowCount = allRows.size
            val colWidths = IntArray(colCount) { c ->
                var w = minCol
                for (r in 0 until rowCount) {
                    w = maxOf(w, measurables[r * colCount + c].maxIntrinsicWidth(Int.MAX_VALUE))
                }
                w.coerceAtMost(maxCol)
            }
            val rowHeights = IntArray(rowCount) { r ->
                var h = 0
                for (c in 0 until colCount) {
                    h = maxOf(h, measurables[r * colCount + c].minIntrinsicHeight(colWidths[c]))
                }
                h
            }
            val placeables = measurables.mapIndexed { i, m ->
                m.measure(Constraints.fixed(colWidths[i % colCount], rowHeights[i / colCount]))
            }
            val width = colWidths.sum() + gap * (colCount - 1)
            val height = rowHeights.sum() + gap * (rowCount - 1)
            layout(width, height) {
                var y = 0
                for (r in 0 until rowCount) {
                    var x = 0
                    for (c in 0 until colCount) {
                        placeables[r * colCount + c].place(x, y)
                        x += colWidths[c] + gap
                    }
                    y += rowHeights[r] + gap
                }
            }
        }
    }
}

@Composable
fun MarkdownText(
    markdown: String,
    modifier: Modifier = Modifier,
    color: Color = Zinc100,
    fontSize: TextUnit = WbType.Body,
    lineHeight: TextUnit = WbType.BodyLine
) {
    val blocks = remember(markdown) { parseMarkdownBlocks(markdown) }

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
    ) {
        blocks.forEach { block ->
            when (block) {
                is MdBlock.Heading -> {
                    val (size, line) = when (block.level) {
                        1 -> WbType.Title to WbType.TitleLine
                        2 -> WbType.Heading to WbType.HeadingLine
                        else -> WbType.Body to WbType.BodyLine
                    }
                    Spacer(modifier = Modifier.height(WbSpace.xxs))
                    InlineMarkdownText(
                        text = block.text,
                        color = Zinc100,
                        fontSize = size,
                        lineHeight = line,
                        fontWeight = WbType.Strong,
                        modifier = Modifier.semantics { heading() }
                    )
                }

                is MdBlock.CodeBlock -> {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(WbRadius.Small)
                            .background(Zinc950)
                            .border(1.dp, Zinc800, WbRadius.Small)
                    ) {
                        if (block.lang.isNotBlank()) {
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .background(Zinc900)
                                    .padding(horizontal = WbSpace.sm, vertical = WbSpace.xs)
                            ) {
                                Text(
                                    text = block.lang,
                                    color = Zinc400,
                                    fontSize = WbType.Caption,
                                    fontFamily = WbMono
                                )
                            }
                        }
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .horizontalScroll(rememberScrollState())
                                .padding(WbSpace.sm)
                        ) {
                            Text(
                                text = block.code,
                                color = Zinc200,
                                fontSize = WbType.Caption,
                                fontFamily = WbMono,
                                lineHeight = WbType.CaptionLine
                            )
                        }
                    }
                }

                is MdBlock.Quote -> {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(WbRadius.Small)
                            .background(Zinc950.copy(alpha = 0.6f))
                    ) {
                        Box(
                            modifier = Modifier
                                .width(3.dp)
                                .height(20.dp)
                                .background(Indigo500)
                        )
                        InlineMarkdownText(
                            text = block.text,
                            color = Zinc400,
                            fontSize = fontSize,
                            lineHeight = lineHeight,
                            modifier = Modifier.padding(horizontal = WbSpace.sm, vertical = WbSpace.sm)
                        )
                    }
                }

                is MdBlock.Bullet -> {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(start = (block.indent * WbSpace.md.value).dp),
                        horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                    ) {
                        Text(
                            text = block.marker,
                            color = if (block.marker == "☑") Emerald400 else Indigo400,
                            fontSize = fontSize,
                            lineHeight = lineHeight,
                            fontWeight = WbType.Strong
                        )
                        InlineMarkdownText(
                            text = block.text,
                            color = color,
                            fontSize = fontSize,
                            lineHeight = lineHeight,
                            modifier = Modifier.weight(1f)
                        )
                    }
                }

                is MdBlock.Table -> {
                    MarkdownTable(block = block, color = color)
                }

                is MdBlock.Details -> {
                    var expanded by remember(block.summary) { mutableStateOf(false) }
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(WbRadius.Small)
                            .background(Zinc950)
                            .border(1.dp, Zinc800, WbRadius.Small)
                            .padding(horizontal = WbSpace.md, vertical = WbSpace.sm),
                        verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable(role = Role.Button) { expanded = !expanded }
                                .wbTapTarget(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                        ) {
                            Text(
                                text = if (expanded) "▾" else "▸",
                                color = Indigo400,
                                fontSize = WbType.Caption,
                                fontWeight = WbType.Strong
                            )
                            Text(
                                text = block.summary,
                                color = Zinc100,
                                fontSize = fontSize,
                                fontWeight = WbType.Strong,
                                modifier = Modifier.weight(1f)
                            )
                        }
                        if (expanded && block.body.isNotBlank()) {
                            HorizontalDivider(color = Zinc800)
                            MarkdownText(
                                markdown = block.body,
                                color = color,
                                fontSize = fontSize,
                                lineHeight = lineHeight
                            )
                        }
                    }
                }

                MdBlock.Divider -> {
                    HorizontalDivider(color = Zinc800, modifier = Modifier.padding(vertical = WbSpace.xs))
                }

                is MdBlock.Paragraph -> {
                    InlineMarkdownText(
                        text = block.text,
                        color = color,
                        fontSize = fontSize,
                        lineHeight = lineHeight
                    )
                }
            }
        }
    }
}
