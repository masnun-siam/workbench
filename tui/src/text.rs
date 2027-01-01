//! Turning untrusted daemon text into safe, wrapped terminal rows.
use ratatui::{
    style::{Color, Modifier, Style},
    text::{Line, Span},
};
use unicode_width::UnicodeWidthChar;

/// Drops escape sequences, control and bidi-override characters; tabs become spaces, `\n` stays.
pub fn clean(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        match c {
            '\n' => out.push('\n'),
            '\t' => out.push_str("    "),
            '\u{1b}' | '\u{9b}' | '\u{9d}' | '\u{90}' => {
                let kind = if c == '\u{1b}' { it.next() } else { Some(c) };
                match kind {
                    // CSI: parameters up to a final byte.
                    Some('[' | '\u{9b}') => {
                        while let Some(&n) = it.peek() {
                            if n == '\n' {
                                break;
                            }
                            it.next();
                            if ('\u{40}'..='\u{7e}').contains(&n) {
                                break;
                            }
                        }
                    }
                    // OSC, DCS, ...: a string up to BEL or ST.
                    Some(']' | 'P' | '_' | '^' | 'X' | '\u{9d}' | '\u{90}') => {
                        while let Some(&n) = it.peek() {
                            if n == '\n' {
                                break;
                            }
                            it.next();
                            if n == '\u{7}' || n == '\u{9c}' {
                                break;
                            }
                            if n == '\u{1b}' {
                                if it.peek() == Some(&'\\') {
                                    it.next();
                                }
                                break;
                            }
                        }
                    }
                    Some('\n') => out.push('\n'),
                    // Charset selection carries one more byte.
                    Some('(' | ')' | '#' | '%') => {
                        it.next();
                    }
                    _ => {}
                }
            }
            c if c.is_control() => {}
            '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' => {}
            c => out.push(c),
        }
    }
    out
}

/// `clean`, on one line.
pub fn line(s: &str) -> String {
    clean(s).split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn width(s: &str) -> usize {
    s.chars().map(|c| c.width().unwrap_or(0)).sum()
}

/// Cuts to `max` columns, ending in `…` when something was cut.
pub fn fit(s: &str, max: usize) -> String {
    if width(s) <= max {
        return s.to_string();
    }
    let (mut out, mut w) = (String::new(), 0);
    for c in s.chars() {
        let cw = c.width().unwrap_or(0);
        if w + cw + 1 > max {
            break;
        }
        out.push(c);
        w += cw;
    }
    if max > 0 {
        out.push('…');
    }
    out
}

/// Word-wraps one line to `max` columns; words longer than a row are split.
pub fn wrap(s: &str, max: usize) -> Vec<String> {
    let max = max.max(2);
    let mut rows = vec![];
    let (mut row, mut w) = (String::new(), 0);
    // Byte offset in `row` and width just after the last space.
    let mut brk: Option<(usize, usize)> = None;
    for c in s.chars() {
        let cw = c.width().unwrap_or(0);
        if w + cw > max {
            if c == ' ' {
                rows.push(std::mem::take(&mut row));
                (w, brk) = (0, None);
                continue;
            }
            match brk.take() {
                Some((at, bw)) if at < row.len() && !row[..at].trim().is_empty() => {
                    let rest = row.split_off(at);
                    rows.push(std::mem::replace(&mut row, rest).trim_end().to_string());
                    w -= bw;
                }
                _ => {
                    rows.push(std::mem::take(&mut row));
                    w = 0;
                }
            }
        }
        row.push(c);
        w += cw;
        if c == ' ' {
            brk = Some((row.len(), w));
        }
    }
    rows.push(row);
    rows
}

/// Text with a style, before wrapping.
pub type Piece = (String, Style);

/// One screen row of styled pieces.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Row(pub Vec<Piece>);

impl Row {
    #[cfg(test)]
    pub fn text(&self) -> String {
        self.0.iter().map(|p| p.0.as_str()).collect()
    }
    pub fn starts_with(&self, mark: &str) -> bool {
        self.0.first().is_some_and(|p| p.0.starts_with(mark))
    }
    pub fn line(&self) -> Line<'_> {
        Line::from_iter(self.0.iter().map(|p| Span::styled(p.0.as_str(), p.1)))
    }
}

pub const DIM: Style = Style::new().fg(Color::DarkGray);
pub const BOLD: Style = Style::new().add_modifier(Modifier::BOLD);
const CODE: Style = Style::new().fg(Color::Cyan);
/// Columns of the names in front of fields.
const NAME: usize = 10;

pub fn fg(c: Color) -> Style {
    Style::new().fg(c)
}

/// Inline markdown: `code`, **bold** and links. A link keeps its address in sight.
fn inline(l: &str, base: Style) -> Vec<Piece> {
    let mut out: Vec<Piece> = vec![];
    let (mut rest, mut plain) = (l, String::new());
    while let Some(c) = rest.chars().next() {
        let hit = match c {
            '`' => rest[1..]
                .split_once('`')
                .filter(|(a, _)| !a.is_empty())
                .map(|(a, b)| (vec![(a.to_string(), CODE)], b)),
            '*' => rest
                .strip_prefix("**")
                .and_then(|r| r.split_once("**"))
                .filter(|(a, _)| !a.is_empty() && a.trim() == *a)
                .map(|(a, b)| (inline(a, base.add_modifier(Modifier::BOLD)), b)),
            '[' => rest[1..]
                .split_once("](")
                .filter(|(a, _)| !a.contains(['[', ']']))
                .and_then(|(a, b)| b.split_once(')').map(|(url, b)| (a, url, b)))
                .map(|(a, url, b)| {
                    let mut v = vec![(a.to_string(), fg(Color::Blue))];
                    if a != url {
                        v.push((format!(" ({url})"), DIM));
                    }
                    (v, b)
                }),
            _ => None,
        };
        if let Some((pieces, b)) = hit {
            if !plain.is_empty() {
                out.push((std::mem::take(&mut plain), base));
            }
            out.extend(pieces);
            rest = b;
        } else {
            plain.push(c);
            rest = &rest[c.len_utf8()..];
        }
    }
    if !plain.is_empty() {
        out.push((plain, base));
    }
    out
}

/// Length of a list marker (`- `, `* `, `+ `, `12. `) at the start of `t`, 0 for none.
fn marker(t: &str) -> usize {
    if ["- ", "* ", "+ "].iter().any(|m| t.starts_with(m)) {
        return 2;
    }
    let n = t.bytes().take_while(u8::is_ascii_digit).count();
    if (1..4).contains(&n) && (t[n..].starts_with(". ") || t[n..].starts_with(") ")) {
        n + 2
    } else {
        0
    }
}

/// A page of wrapped rows being built.
pub struct Page {
    pub rows: Vec<Row>,
    width: usize,
}

impl Page {
    pub fn new(width: usize) -> Self {
        Self {
            rows: vec![],
            width,
        }
    }
    /// Adds one line of untrusted pieces, wrapped. The first row starts with `first`, the others
    /// with `next`.
    pub fn rich(&mut self, pieces: &[Piece], first: (&str, Style), next: (&str, Style)) {
        let src: Vec<(char, Style)> = pieces
            .iter()
            .flat_map(|(t, st)| {
                let t: Vec<char> = clean(t).chars().collect();
                t.into_iter()
                    .map(|c| (if c == '\n' { ' ' } else { c }, *st))
            })
            .collect();
        let all: String = src.iter().map(|c| c.0).collect();
        let room = self.width.saturating_sub(width(first.0).max(width(next.0)));
        let mut src = src.into_iter();
        for (n, r) in wrap(all.trim_end_matches(' '), room)
            .into_iter()
            .enumerate()
        {
            let pre = if n == 0 { first } else { next };
            let mut row: Vec<Piece> = vec![];
            if !pre.0.is_empty() {
                row.push((pre.0.to_string(), pre.1));
            }
            for c in r.trim_end_matches(' ').chars() {
                // Wrapping only ever drops spaces, so the next equal character is this one.
                let st = src.find(|s| s.0 == c).map(|s| s.1).unwrap_or_default();
                match row.last_mut() {
                    Some(l) if l.1 == st && !l.0.is_empty() => l.0.push(c),
                    _ => row.push((c.to_string(), st)),
                }
            }
            self.rows.push(Row(row));
        }
    }
    /// Adds untrusted text, each line behind `indent` columns.
    pub fn put(&mut self, text: &str, style: Style, indent: usize) {
        let pad = " ".repeat(indent);
        self.behind(text, style, (&pad, Style::new()));
    }
    /// Adds untrusted text with `gutter` in front of every row.
    pub fn behind(&mut self, text: &str, style: Style, gutter: (&str, Style)) {
        for l in clean(text).lines() {
            self.rich(&[(l.into(), style)], gutter, gutter);
        }
    }
    pub fn text(&mut self, text: &str) {
        self.put(text, Style::new(), 0);
    }
    /// A coloured mark, then the pieces, hanging behind it.
    pub fn marked(&mut self, mark: &str, color: Color, pieces: &[Piece]) {
        let pad = " ".repeat(width(mark) + 1);
        self.rich(
            pieces,
            (&format!("{mark} "), fg(color)),
            (&pad, Style::new()),
        );
    }
    pub fn gap(&mut self) {
        if self.rows.last().is_some_and(|r| !r.0.is_empty()) {
            self.rows.push(Row::default());
        }
    }
    pub fn head(&mut self, text: &str) {
        self.gap();
        self.put(text, BOLD.fg(Color::Blue), 0);
    }
    /// A horizontal rule with a label in it.
    pub fn rule(&mut self, label: &str, style: Style) {
        let t = fit(&line(label), self.width.saturating_sub(4));
        let mut row = vec![("──".to_string(), DIM)];
        let mut used = 2;
        if !t.is_empty() {
            used += width(&t) + 2;
            row.push((format!(" {t} "), style));
        }
        row.push(("─".repeat(self.width.saturating_sub(used)), DIM));
        self.rows.push(Row(row));
    }
    /// Name and value in two columns, skipped when empty.
    pub fn field(&mut self, name: &str, value: &str) {
        self.field_styled(name, value, Style::new());
    }
    pub fn field_styled(&mut self, name: &str, value: &str, style: Style) {
        let name = format!("{:<NAME$} ", line(name));
        let pad = " ".repeat(NAME + 1);
        let value = clean(value);
        for (n, l) in value.trim().lines().enumerate() {
            let first = if n == 0 { name.as_str() } else { &pad };
            self.rich(&[(l.into(), style)], (first, DIM), (&pad, DIM));
        }
    }
    pub fn markdown(&mut self, text: &str) {
        let none = ("", Style::new());
        let text = clean(text);
        let mut lines = text.lines().peekable();
        let mut code = false;
        while let Some(l) = lines.next() {
            let t = l.trim_start();
            if t.starts_with("```") || t.starts_with("~~~") {
                code = !code;
            } else if code {
                self.behind(if l.is_empty() { " " } else { l }, CODE, ("│ ", DIM));
            } else if t.is_empty() {
                self.gap();
            } else if t.starts_with('#') && t.trim_start_matches('#').starts_with(' ') {
                self.gap();
                let h = inline(t.trim_start_matches('#').trim(), BOLD.fg(Color::Blue));
                self.rich(&h, none, none);
            } else if let Some(q) = t.strip_prefix('>') {
                let bar = ("▎ ", DIM);
                self.rich(&inline(q.trim_start(), Style::new()), bar, bar);
            } else if t.len() > 2 && ["-", "*", "_"].iter().any(|c| t.replace(c, "").is_empty()) {
                self.rule("", DIM);
            } else if t.starts_with('|') {
                let mut table = vec![l];
                while let Some(n) = lines.next_if(|n| n.trim_start().starts_with('|')) {
                    table.push(n);
                }
                self.table(&table);
            } else {
                let indent = (l.len() - t.len()).min(self.width / 2);
                let m = marker(t);
                let (sign, body, color) = match &t[m..] {
                    b if m == 2 && b.starts_with("[ ] ") => ("○ ", &b[4..], Color::Cyan),
                    b if m == 2 && b.to_lowercase().starts_with("[x] ") => {
                        ("✓ ", &b[4..], Color::Green)
                    }
                    b if m == 2 => ("• ", b, Color::Blue),
                    b => (&t[..m], b, Color::Blue),
                };
                let first = format!("{}{sign}", " ".repeat(indent));
                let next = " ".repeat(width(&first));
                self.rich(
                    &inline(body, Style::new()),
                    (&first, fg(color)),
                    (&next, Style::new()),
                );
            }
        }
    }
    /// Columns are lined up when the table fits; otherwise it stays as written.
    fn table(&mut self, lines: &[&str]) {
        let cells: Vec<Vec<Vec<Piece>>> = lines
            .iter()
            .map(|l| {
                let l = l.trim().trim_matches('|');
                l.split('|')
                    .map(|c| inline(c.trim(), Style::new()))
                    .collect()
            })
            .collect();
        let size = |c: &[Piece]| c.iter().map(|p| width(&p.0)).sum::<usize>();
        let is_rule = |l: &str| l.contains('-') && l.chars().all(|c| "|-: ".contains(c));
        let n = cells.iter().map(Vec::len).max().unwrap_or(0);
        let widths: Vec<usize> = (0..n)
            .map(|i| {
                let rows = cells.iter().zip(lines).filter(|(_, l)| !is_rule(l));
                rows.filter_map(|(r, _)| r.get(i).map(|c| size(c)))
                    .max()
                    .unwrap_or(0)
            })
            .collect();
        if widths.iter().sum::<usize>() + 3 * n.saturating_sub(1) > self.width {
            for l in lines {
                self.text(l);
            }
            return;
        }
        for (r, l) in cells.iter().zip(lines) {
            if is_rule(l) {
                let bars: Vec<String> = widths.iter().map(|w| "─".repeat(*w)).collect();
                self.rows.push(Row(vec![(bars.join("─┼─"), DIM)]));
                continue;
            }
            let mut row = vec![];
            for (i, w) in widths.iter().enumerate() {
                if i > 0 {
                    row.push((" │ ".to_string(), DIM));
                }
                let cell = r.get(i).map_or(&[][..], |c| c);
                row.extend_from_slice(cell);
                row.push((" ".repeat(w - size(cell)), Style::new()));
            }
            self.rows.push(Row(row));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_escapes_and_controls() {
        assert_eq!(clean("a\x1b[31mred\x1b[0m b"), "ared b");
        assert_eq!(clean("x\x1b]0;title\x07y\x1b]8;;http://e\x1b\\z"), "xyz");
        assert_eq!(clean("a\rb\u{8}\u{202e}c\u{9b}2Jd"), "abcd");
        assert_eq!(clean("keep\n\tthis \u{1b}"), "keep\n    this ");
        // An unterminated sequence cannot swallow the next line.
        assert_eq!(clean("a\x1b]0;evil\nnext"), "a\nnext");
    }

    #[test]
    fn wraps_words_wide_characters_and_long_words() {
        assert_eq!(wrap("hello big world", 9), ["hello big", "world"]);
        assert_eq!(wrap("hello brave world", 9), ["hello", "brave", "world"]);
        assert_eq!(wrap("abcdefgh", 3), ["abc", "def", "gh"]);
        assert_eq!(wrap("日本語", 4), ["日本", "語"]);
        assert_eq!(wrap("", 4), [""]);
        for r in wrap(
            "    indented line with some/very/long/path/that/never/ends here",
            12,
        ) {
            assert!(width(&r) <= 12, "{r:?}");
        }
    }

    #[test]
    fn fits() {
        assert_eq!(fit("hello", 5), "hello");
        assert_eq!(fit("hello!", 5), "hell…");
        assert_eq!(fit("日本語", 4), "日…");
    }

    fn md(t: &str, w: usize) -> Vec<String> {
        let mut p = Page::new(w);
        p.markdown(t);
        p.rows.iter().map(Row::text).collect()
    }

    #[test]
    fn markdown_rows() {
        assert_eq!(
            md(
                "# Why\nuse `a_b` and **bold words**\n- [x] one two\n  - x",
                12
            ),
            ["Why", "use a_b and", "bold words", "✓ one two", "  • x"]
        );
        assert_eq!(md("- hello big world", 11), ["• hello big", "  world"]);
        assert_eq!(md("```rs\nlet **a**;\n```", 20), ["│ let **a**;"]);
        assert_eq!(md("[here](http://e)", 30), ["here (http://e)"]);
        // Unfinished markup stays as written.
        assert_eq!(md("a ** b `c [d](e", 30), ["a ** b `c [d](e"]);
        assert_eq!(
            md("|a|long|\n|-|:-:|\n|bcd|`e`|", 30),
            ["a   │ long", "────┼─────", "bcd │ e   "]
        );
    }

    #[test]
    fn styles_survive_wrapping() {
        let mut p = Page::new(8);
        p.markdown("one **two three** four");
        let bold: String = p
            .rows
            .iter()
            .flat_map(|r| &r.0)
            .filter(|x| x.1 == BOLD)
            .map(|x| x.0.as_str())
            .collect();
        assert_eq!(bold, "twothree");
    }
}
