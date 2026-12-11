package com.workbench.mobile.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle

/**
 * Lightweight, 100% native VT100/xterm screen-buffer terminal emulator for Compose.
 * Handles split WebSocket frames, cursor positioning (CUF/CUP/etc.), erase ops,
 * scroll regions, alternate screen buffer, and 16/256/24-bit SGR colors.
 */
class TerminalEmulator(
    initialCols: Int = 56,
    initialRows: Int = 28,
    private val maxScrollback: Int = 600
) {
    private data class Cell(
        var ch: Char = ' ',
        var fg: Int = DEFAULT_FG,
        var bg: Int = DEFAULT_BG,
        var flags: Int = 0
    ) {
        fun reset() {
            ch = ' '
            fg = DEFAULT_FG
            bg = DEFAULT_BG
            flags = 0
        }

        fun setFrom(c: Char, fgColor: Int, bgColor: Int, f: Int) {
            ch = c
            fg = fgColor
            bg = bgColor
            flags = f
        }

        fun copyCell(): Cell = Cell(ch, fg, bg, flags)
    }

    private enum class State {
        NORMAL, ESC, CSI, OSC, OSC_ESC, IGNORE_ST, IGNORE_ST_ESC, CHARSET
    }

    var cols: Int = initialCols.coerceIn(20, 200)
        private set
    var rows: Int = initialRows.coerceIn(8, 120)
        private set

    private var grid: Array<Array<Cell>> = makeGrid(rows, cols)
    private var altGrid: Array<Array<Cell>>? = null
    private var inAltScreen = false
    private val scrollback = ArrayDeque<Array<Cell>>()

    private var curRow = 0
    private var curCol = 0
    private var pendingWrap = false
    private var scrollTop = 0
    private var scrollBottom = rows - 1

    private var savedRow = 0
    private var savedCol = 0
    private var altSavedRow = 0
    private var altSavedCol = 0

    // Current SGR state
    private var curFg = DEFAULT_FG
    private var curBg = DEFAULT_BG
    private var curFlags = 0

    // Stateful escape parser
    private var state = State.NORMAL
    private val csiBuf = StringBuilder(32)

    private fun makeRow(width: Int): Array<Cell> = Array(width) { Cell() }
    private fun makeGrid(r: Int, c: Int): Array<Array<Cell>> = Array(r) { makeRow(c) }

    @Synchronized
    fun clearAll() {
        scrollback.clear()
        for (r in 0 until rows) {
            for (c in 0 until cols) grid[r][c].reset()
        }
        curRow = 0
        curCol = 0
        pendingWrap = false
    }

    @Synchronized
    fun resize(newCols: Int, newRows: Int): Boolean {
        val nc = newCols.coerceIn(20, 200)
        val nr = newRows.coerceIn(8, 120)
        if (nc == cols && nr == rows) return false

        val oldGrid = grid
        val oldRows = rows
        val oldCols = cols
        val next = makeGrid(nr, nc)
        val copyRows = minOf(oldRows, nr)
        val copyCols = minOf(oldCols, nc)
        for (r in 0 until copyRows) {
            for (c in 0 until copyCols) {
                next[r][c] = oldGrid[r][c]
            }
        }
        grid = next
        if (altGrid != null) {
            altGrid = makeGrid(nr, nc)
        }
        cols = nc
        rows = nr
        scrollTop = 0
        scrollBottom = nr - 1
        curRow = curRow.coerceIn(0, nr - 1)
        curCol = curCol.coerceIn(0, nc - 1)
        pendingWrap = false
        return true
    }

    @Synchronized
    fun feed(chunk: String) {
        var i = 0
        val len = chunk.length
        while (i < len) {
            val ch = chunk[i++]
            when (state) {
                State.NORMAL -> handleNormal(ch)
                State.ESC -> handleEsc(ch)
                State.CHARSET -> state = State.NORMAL
                State.CSI -> handleCsi(ch)
                State.OSC -> {
                    if (ch == '\u0007') state = State.NORMAL
                    else if (ch == '\u001B') state = State.OSC_ESC
                }
                State.OSC_ESC -> {
                    state = if (ch == '\\') State.NORMAL else State.OSC
                }
                State.IGNORE_ST -> {
                    if (ch == '\u001B') state = State.IGNORE_ST_ESC
                }
                State.IGNORE_ST_ESC -> {
                    state = if (ch == '\\') State.NORMAL else State.IGNORE_ST
                }
            }
        }
    }

    private fun handleNormal(ch: Char) {
        when (ch) {
            '\u001B' -> state = State.ESC
            '\r' -> {
                curCol = 0
                pendingWrap = false
            }
            '\n', '\u000B', '\u000C' -> {
                lineFeed()
                pendingWrap = false
            }
            '\b' -> {
                pendingWrap = false
                if (curCol > 0) curCol--
            }
            '\t' -> {
                pendingWrap = false
                val nextStop = ((curCol / 8) + 1) * 8
                curCol = nextStop.coerceAtMost(cols - 1)
            }
            '\u0007', '\u0000', '\uFE0F', '\uFE0E', '\u200D' -> {
                // Ignore bell, NUL, and emoji variation selectors
            }
            else -> {
                if (ch.code < 0x20 || ch == '\u007F') return
                // Map U+23FA (⏺) to monochrome ● so Android doesn't render a giant blue emoji
                val mapped = when (ch) {
                    '\u23FA' -> '\u25CF'
                    else -> ch
                }
                putChar(mapped)
            }
        }
    }

    private fun putChar(ch: Char) {
        if (pendingWrap) {
            curCol = 0
            lineFeed()
            pendingWrap = false
        }
        grid[curRow][curCol].setFrom(ch, curFg, curBg, curFlags)
        if (curCol == cols - 1) {
            pendingWrap = true
        } else {
            curCol++
        }
    }

    private fun lineFeed() {
        if (curRow == scrollBottom) {
            scrollUp(1)
        } else if (curRow < rows - 1) {
            curRow++
        }
    }

    private fun reverseIndex() {
        if (curRow == scrollTop) {
            scrollDown(1)
        } else if (curRow > 0) {
            curRow--
        }
    }

    private fun scrollUp(count: Int) {
        val n = count.coerceIn(1, scrollBottom - scrollTop + 1)
        val pushToHistory = !inAltScreen && scrollTop == 0 && scrollBottom == rows - 1
        for (k in 0 until n) {
            if (pushToHistory) {
                val topCopy = Array(cols) { c -> grid[0][c].copyCell() }
                scrollback.addLast(topCopy)
                if (scrollback.size > maxScrollback) scrollback.removeFirst()
            }
            val recycled = grid[scrollTop]
            for (r in scrollTop until scrollBottom) {
                grid[r] = grid[r + 1]
            }
            for (c in 0 until cols) recycled[c].reset()
            grid[scrollBottom] = recycled
        }
    }

    private fun scrollDown(count: Int) {
        val n = count.coerceIn(1, scrollBottom - scrollTop + 1)
        for (k in 0 until n) {
            val recycled = grid[scrollBottom]
            for (r in scrollBottom downTo scrollTop + 1) {
                grid[r] = grid[r - 1]
            }
            for (c in 0 until cols) recycled[c].reset()
            grid[scrollTop] = recycled
        }
    }

    private fun handleEsc(ch: Char) {
        when (ch) {
            '[' -> {
                csiBuf.setLength(0)
                state = State.CSI
            }
            ']' -> state = State.OSC
            'P', '_', '^', 'X' -> state = State.IGNORE_ST
            '(', ')', '*', '+' -> state = State.CHARSET
            '7' -> {
                savedRow = curRow
                savedCol = curCol
                state = State.NORMAL
            }
            '8' -> {
                curRow = savedRow.coerceIn(0, rows - 1)
                curCol = savedCol.coerceIn(0, cols - 1)
                pendingWrap = false
                state = State.NORMAL
            }
            'M' -> {
                reverseIndex()
                pendingWrap = false
                state = State.NORMAL
            }
            'E' -> {
                curCol = 0
                lineFeed()
                pendingWrap = false
                state = State.NORMAL
            }
            'D' -> {
                lineFeed()
                pendingWrap = false
                state = State.NORMAL
            }
            'c' -> {
                resetTerminal()
                state = State.NORMAL
            }
            else -> state = State.NORMAL
        }
    }

    private fun resetTerminal() {
        curFg = DEFAULT_FG
        curBg = DEFAULT_BG
        curFlags = 0
        scrollTop = 0
        scrollBottom = rows - 1
        curRow = 0
        curCol = 0
        pendingWrap = false
        for (r in 0 until rows) for (c in 0 until cols) grid[r][c].reset()
    }

    private fun handleCsi(ch: Char) {
        if (ch.code in 0x40..0x7E) {
            dispatchCsi(csiBuf.toString(), ch)
            state = State.NORMAL
        } else if (csiBuf.length < 64) {
            csiBuf.append(ch)
        }
    }

    private fun parseParams(raw: String): IntArray {
        val clean = raw.trimStart('?', '>', '<', '=', '!')
        if (clean.isEmpty()) return IntArray(0)
        val parts = clean.split(';')
        return IntArray(parts.size) { idx ->
            parts[idx].takeWhile { it.isDigit() }.toIntOrNull() ?: 0
        }
    }

    private fun param(params: IntArray, idx: Int, default: Int): Int {
        if (idx >= params.size || params[idx] == 0) return default
        return params[idx]
    }

    private fun dispatchCsi(raw: String, finalChar: Char) {
        val isPrivate = raw.startsWith("?")
        if (raw.startsWith(">") || raw.startsWith("<") || raw.startsWith("=") || raw.startsWith("!")) {
            return
        }
        val params = parseParams(raw)

        if (isPrivate) {
            if (finalChar == 'h' || finalChar == 'l') {
                val enable = (finalChar == 'h')
                for (p in params) {
                    if (p == 1049 || p == 1047 || p == 47) {
                        switchAltScreen(enable)
                    }
                }
            }
            return
        }

        when (finalChar) {
            'A' -> { // CUU
                curRow = (curRow - param(params, 0, 1)).coerceAtLeast(0)
                pendingWrap = false
            }
            'B' -> { // CUD
                curRow = (curRow + param(params, 0, 1)).coerceAtMost(rows - 1)
                pendingWrap = false
            }
            'C' -> { // CUF (cursor forward — critical for TUI spacing!)
                curCol = (curCol + param(params, 0, 1)).coerceAtMost(cols - 1)
                pendingWrap = false
            }
            'D' -> { // CUB
                curCol = (curCol - param(params, 0, 1)).coerceAtLeast(0)
                pendingWrap = false
            }
            'E' -> { // CNL
                curRow = (curRow + param(params, 0, 1)).coerceAtMost(rows - 1)
                curCol = 0
                pendingWrap = false
            }
            'F' -> { // CPL
                curRow = (curRow - param(params, 0, 1)).coerceAtLeast(0)
                curCol = 0
                pendingWrap = false
            }
            'G', '`' -> { // CHA
                curCol = (param(params, 0, 1) - 1).coerceIn(0, cols - 1)
                pendingWrap = false
            }
            'd' -> { // VPA
                curRow = (param(params, 0, 1) - 1).coerceIn(0, rows - 1)
                pendingWrap = false
            }
            'H', 'f' -> { // CUP / HVP
                curRow = (param(params, 0, 1) - 1).coerceIn(0, rows - 1)
                curCol = (param(params, 1, 1) - 1).coerceIn(0, cols - 1)
                pendingWrap = false
            }
            'J' -> { // ED
                when (params.firstOrNull() ?: 0) {
                    0 -> {
                        for (c in curCol until cols) grid[curRow][c].reset()
                        for (r in curRow + 1 until rows) for (c in 0 until cols) grid[r][c].reset()
                    }
                    1 -> {
                        for (r in 0 until curRow) for (c in 0 until cols) grid[r][c].reset()
                        for (c in 0..curCol) grid[curRow][c].reset()
                    }
                    2, 3 -> {
                        for (r in 0 until rows) for (c in 0 until cols) grid[r][c].reset()
                    }
                }
            }
            'K' -> { // EL
                when (params.firstOrNull() ?: 0) {
                    0 -> for (c in curCol until cols) grid[curRow][c].reset()
                    1 -> for (c in 0..curCol) grid[curRow][c].reset()
                    2 -> for (c in 0 until cols) grid[curRow][c].reset()
                }
            }
            'X' -> { // ECH
                val n = param(params, 0, 1)
                val end = (curCol + n).coerceAtMost(cols)
                for (c in curCol until end) grid[curRow][c].reset()
            }
            'L' -> { // IL
                val n = param(params, 0, 1).coerceAtMost(scrollBottom - curRow + 1)
                repeat(n) {
                    val recycled = grid[scrollBottom]
                    for (r in scrollBottom downTo curRow + 1) grid[r] = grid[r - 1]
                    for (c in 0 until cols) recycled[c].reset()
                    grid[curRow] = recycled
                }
            }
            'M' -> { // DL
                val n = param(params, 0, 1).coerceAtMost(scrollBottom - curRow + 1)
                repeat(n) {
                    val recycled = grid[curRow]
                    for (r in curRow until scrollBottom) grid[r] = grid[r + 1]
                    for (c in 0 until cols) recycled[c].reset()
                    grid[scrollBottom] = recycled
                }
            }
            '@' -> { // ICH
                val n = param(params, 0, 1).coerceAtMost(cols - curCol)
                val row = grid[curRow]
                for (c in cols - 1 downTo curCol + n) row[c] = row[c - n].copyCell()
                for (c in curCol until curCol + n) row[c].reset()
            }
            'P' -> { // DCH
                val n = param(params, 0, 1).coerceAtMost(cols - curCol)
                val row = grid[curRow]
                for (c in curCol until cols - n) row[c] = row[c + n].copyCell()
                for (c in cols - n until cols) row[c].reset()
            }
            'S' -> scrollUp(param(params, 0, 1))
            'T' -> scrollDown(param(params, 0, 1))
            'r' -> { // DECSTBM
                val top = (param(params, 0, 1) - 1).coerceIn(0, rows - 1)
                val bot = (param(params, 1, rows) - 1).coerceIn(top, rows - 1)
                scrollTop = top
                scrollBottom = bot
                curRow = 0
                curCol = 0
                pendingWrap = false
            }
            's' -> {
                savedRow = curRow
                savedCol = curCol
            }
            'u' -> {
                curRow = savedRow.coerceIn(0, rows - 1)
                curCol = savedCol.coerceIn(0, cols - 1)
                pendingWrap = false
            }
            'm' -> handleSgr(params)
        }
    }

    private fun switchAltScreen(enable: Boolean) {
        if (enable && !inAltScreen) {
            altGrid = grid
            altSavedRow = curRow
            altSavedCol = curCol
            grid = makeGrid(rows, cols)
            curRow = 0
            curCol = 0
            scrollTop = 0
            scrollBottom = rows - 1
            pendingWrap = false
            inAltScreen = true
        } else if (!enable && inAltScreen) {
            grid = altGrid ?: makeGrid(rows, cols)
            altGrid = null
            curRow = altSavedRow.coerceIn(0, rows - 1)
            curCol = altSavedCol.coerceIn(0, cols - 1)
            scrollTop = 0
            scrollBottom = rows - 1
            pendingWrap = false
            inAltScreen = false
        }
    }

    private fun handleSgr(params: IntArray) {
        if (params.isEmpty()) {
            curFg = DEFAULT_FG
            curBg = DEFAULT_BG
            curFlags = 0
            return
        }
        var i = 0
        while (i < params.size) {
            when (val code = params[i]) {
                0 -> {
                    curFg = DEFAULT_FG
                    curBg = DEFAULT_BG
                    curFlags = 0
                }
                1 -> curFlags = curFlags or FLAG_BOLD
                2 -> curFlags = curFlags or FLAG_DIM
                3 -> curFlags = curFlags or FLAG_ITALIC
                4 -> curFlags = curFlags or FLAG_UNDERLINE
                7 -> curFlags = curFlags or FLAG_REVERSE
                22 -> curFlags = curFlags and (FLAG_BOLD or FLAG_DIM).inv()
                23 -> curFlags = curFlags and FLAG_ITALIC.inv()
                24 -> curFlags = curFlags and FLAG_UNDERLINE.inv()
                27 -> curFlags = curFlags and FLAG_REVERSE.inv()
                in 30..37 -> curFg = ANSI_16[code - 30]
                39 -> curFg = DEFAULT_FG
                in 40..47 -> curBg = ANSI_16[code - 40]
                49 -> curBg = DEFAULT_BG
                in 90..97 -> curFg = ANSI_16[code - 90 + 8]
                in 100..107 -> curBg = ANSI_16[code - 100 + 8]
                38, 48 -> {
                    val isFg = code == 38
                    val mode = params.getOrNull(i + 1) ?: 0
                    if (mode == 5 && i + 2 < params.size) {
                        val color = ansi256Color(params[i + 2])
                        if (isFg) curFg = color else curBg = color
                        i += 2
                    } else if (mode == 2 && i + 4 < params.size) {
                        val r = params[i + 2].coerceIn(0, 255)
                        val g = params[i + 3].coerceIn(0, 255)
                        val b = params[i + 4].coerceIn(0, 255)
                        val color = (0xFF shl 24) or (r shl 16) or (g shl 8) or b
                        if (isFg) curFg = color else curBg = color
                        i += 4
                    }
                }
            }
            i++
        }
    }

    @Synchronized
    fun renderAnnotatedString(): AnnotatedString {
        // Combine scrollback (only when not in alt screen) + active screen
        val allRows = ArrayList<Array<Cell>>(if (inAltScreen) rows else scrollback.size + rows)
        if (!inAltScreen) {
            allRows.addAll(scrollback)
        }
        for (r in 0 until rows) allRows.add(grid[r])

        // Trim trailing completely empty rows
        var lastNonEmpty = allRows.size - 1
        while (lastNonEmpty >= 0 && isBlankRow(allRows[lastNonEmpty])) {
            lastNonEmpty--
        }
        if (lastNonEmpty < 0) return AnnotatedString("")

        return buildAnnotatedString {
            for (r in 0..lastNonEmpty) {
                val row = allRows[r]
                // Trim trailing unstyled spaces on each row
                var end = row.size - 1
                while (end >= 0 && row[end].ch == ' ' && row[end].bg == DEFAULT_BG && (row[end].flags and FLAG_REVERSE) == 0) {
                    end--
                }
                if (end >= 0) {
                    var runStart = 0
                    while (runStart <= end) {
                        val first = row[runStart]
                        val fg = first.fg
                        val bg = first.bg
                        val flags = first.flags
                        var runEnd = runStart + 1
                        while (runEnd <= end &&
                            row[runEnd].fg == fg &&
                            row[runEnd].bg == bg &&
                            row[runEnd].flags == flags
                        ) {
                            runEnd++
                        }
                        val segment = CharArray(runEnd - runStart) { k -> row[runStart + k].ch }
                        val text = String(segment)
                        val isDefault = fg == DEFAULT_FG && bg == DEFAULT_BG && flags == 0
                        if (isDefault) {
                            append(text)
                        } else {
                            val reverse = (flags and FLAG_REVERSE) != 0
                            val effFgInt = if (reverse) (if (bg == DEFAULT_BG) BG_FALLBACK else bg) else fg
                            val effBgInt = if (reverse) (if (fg == DEFAULT_FG) FG_FALLBACK else fg) else bg
                            val fgColor = when {
                                effFgInt == DEFAULT_FG -> Color.Unspecified
                                (flags and FLAG_DIM) != 0 -> Color(effFgInt).copy(alpha = 0.6f)
                                else -> Color(effFgInt)
                            }
                            val bgColor = if (effBgInt == DEFAULT_BG) Color.Unspecified else Color(effBgInt)
                            withStyle(
                                SpanStyle(
                                    color = fgColor,
                                    background = bgColor,
                                    fontWeight = if ((flags and FLAG_BOLD) != 0) FontWeight.Bold else null,
                                    fontStyle = if ((flags and FLAG_ITALIC) != 0) FontStyle.Italic else null,
                                    textDecoration = if ((flags and FLAG_UNDERLINE) != 0) TextDecoration.Underline else null
                                )
                            ) {
                                append(text)
                            }
                        }
                        runStart = runEnd
                    }
                }
                if (r < lastNonEmpty) append('\n')
            }
        }
    }

    private fun isBlankRow(row: Array<Cell>): Boolean {
        for (c in row) {
            if (c.ch != ' ' || c.bg != DEFAULT_BG || (c.flags and FLAG_REVERSE) != 0) return false
        }
        return true
    }

    companion object {
        private const val DEFAULT_FG = 0
        private const val DEFAULT_BG = 0
        private const val FG_FALLBACK = 0xFFE4E4E7.toInt()
        private const val BG_FALLBACK = 0xFF050507.toInt()

        private const val FLAG_BOLD = 1
        private const val FLAG_DIM = 2
        private const val FLAG_ITALIC = 4
        private const val FLAG_UNDERLINE = 8
        private const val FLAG_REVERSE = 16

        private val ANSI_16 = intArrayOf(
            0xFF27272A.toInt(), // 0 black
            0xFFF87171.toInt(), // 1 red
            0xFF4ADE80.toInt(), // 2 green
            0xFFFACC15.toInt(), // 3 yellow
            0xFF60A5FA.toInt(), // 4 blue
            0xFFC084FC.toInt(), // 5 magenta
            0xFF22D3EE.toInt(), // 6 cyan
            0xFFE4E4E7.toInt(), // 7 white
            0xFF71717A.toInt(), // 8 bright black
            0xFFFCA5A5.toInt(), // 9 bright red
            0xFF86EFAC.toInt(), // 10 bright green
            0xFFFDE047.toInt(), // 11 bright yellow
            0xFF93C5FD.toInt(), // 12 bright blue
            0xFFD8B4FE.toInt(), // 13 bright magenta
            0xFF67E8F9.toInt(), // 14 bright cyan
            0xFFFFFFFF.toInt()  // 15 bright white
        )

        private fun ansi256Color(index: Int): Int {
            val n = index.coerceIn(0, 255)
            if (n < 16) return ANSI_16[n]
            if (n >= 232) {
                val v = 8 + (n - 232) * 10
                return (0xFF shl 24) or (v shl 16) or (v shl 8) or v
            }
            val c = n - 16
            val r = (c / 36).let { if (it == 0) 0 else 55 + it * 40 }
            val g = ((c / 6) % 6).let { if (it == 0) 0 else 55 + it * 40 }
            val b = (c % 6).let { if (it == 0) 0 else 55 + it * 40 }
            return (0xFF shl 24) or (r shl 16) or (g shl 8) or b
        }
    }
}
