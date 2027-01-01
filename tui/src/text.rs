//! Turning untrusted daemon text into safe, wrapped terminal rows.
use ratatui::style::{Color, Modifier, Style};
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

#[derive(Debug, Clone, PartialEq)]
pub struct Row {
    pub text: String,
    pub style: Style,
}

pub const DIM: Style = Style::new().fg(Color::DarkGray);
pub const BOLD: Style = Style::new().add_modifier(Modifier::BOLD);
pub fn fg(c: Color) -> Style {
    Style::new().fg(c)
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
    /// Adds untrusted text, each line behind `indent` columns.
    pub fn put(&mut self, text: &str, style: Style, indent: usize) {
        let pad = " ".repeat(indent);
        for l in clean(text).lines() {
            for r in wrap(l.trim_end(), self.width.saturating_sub(indent)) {
                self.rows.push(Row {
                    text: format!("{pad}{r}"),
                    style,
                });
            }
        }
    }
    pub fn text(&mut self, text: &str) {
        self.put(text, Style::new(), 0);
    }
    pub fn gap(&mut self) {
        if self.rows.last().is_some_and(|r| !r.text.is_empty()) {
            self.rows.push(Row {
                text: String::new(),
                style: Style::new(),
            });
        }
    }
    pub fn head(&mut self, text: &str) {
        self.gap();
        self.put(text, BOLD.fg(Color::Cyan), 0);
    }
    /// `name  value`, skipped when empty.
    pub fn field(&mut self, name: &str, value: &str) {
        if !value.trim().is_empty() {
            self.put(&format!("{name}: {value}"), Style::new(), 0);
        }
    }
    /// Light markdown: headings, quotes and code fences get a style, the rest stays as written.
    pub fn markdown(&mut self, text: &str) {
        let mut code = false;
        for l in clean(text).lines() {
            let t = l.trim_start();
            if t.starts_with("```") || t.starts_with("~~~") {
                code = !code;
                self.put(l, DIM, 0);
            } else if code {
                self.put(l, fg(Color::Green), 0);
            } else if t.starts_with('#') {
                self.put(t.trim_start_matches('#').trim_start(), BOLD, 0);
            } else if t.starts_with('>') {
                self.put(l, DIM, 0);
            } else if t.is_empty() {
                self.gap();
            } else {
                self.put(l, Style::new(), 0);
            }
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
}
