//! Drawing. Only 16-colour styles, no animation: an unchanged state draws an unchanged screen,
//! so mosh has nothing to send.
use ratatui::{
    Frame,
    layout::{Position, Rect},
    style::{Color, Modifier, Style},
    text::{Line, Span},
    widgets::{Block, Clear, Paragraph},
};
use unicode_width::UnicodeWidthChar;

use crate::{
    app::{App, FILE_MARK, Input, Load, Overlay, PR_SECTIONS, TABS, View},
    model::{CheckState, age},
    text::{BOLD, DIM, Page, Row, fg, fit, line, width},
};

/// From this width on, list and detail are side by side.
pub const WIDE: u16 = 90;
const REV: Style = Style::new().add_modifier(Modifier::REVERSED);

fn rect(x: u16, y: u16, width: u16, height: u16) -> Rect {
    Rect {
        x,
        y,
        width,
        height,
    }
}

pub fn draw(f: &mut Frame, app: &mut App) {
    let a = f.area();
    if a.width < 20 || a.height < 6 {
        f.render_widget("Too small", a);
        return;
    }
    tabs(f, app, rect(a.x, a.y, a.width, 1));
    // A composer sits under the page, so what is being answered stays readable.
    let input_h = match &app.overlay {
        Some(Overlay::Input(i)) => {
            let (rows, ..) = input_rows(i, a.width as usize - 2);
            (rows.len() as u16).clamp(1, (a.height / 3).max(1)) + 2
        }
        _ => 0,
    };
    let body = rect(a.x, a.y + 1, a.width, a.height - 2 - input_h);
    if a.width >= WIDE {
        let lw = (a.width * 2 / 5).min(64);
        list(f, app, rect(body.x, body.y, lw, body.height));
        for y in body.top()..body.bottom() {
            f.buffer_mut().set_string(lw, y, "│", DIM);
        }
        detail(
            f,
            app,
            rect(lw + 1, body.y, body.width - lw - 1, body.height),
        );
    } else if app.detail {
        detail(f, app, body);
    } else {
        list(f, app, body);
    }
    footer(f, app, rect(a.x, a.bottom() - 1, a.width, 1));
    overlay(f, app, body, rect(a.x, body.bottom(), a.width, input_h));
}

fn tabs(f: &mut Frame, app: &App, r: Rect) {
    let mut spans = vec![];
    let here = if app.view == View::Terms {
        View::Runs
    } else {
        app.view
    };
    let full = r.width >= 60;
    for (i, (v, name)) in TABS.iter().enumerate() {
        let n = app.badge(*v);
        let badge = if n > 0 {
            format!("({n})")
        } else {
            String::new()
        };
        let on = *v == here;
        let label = if full || on {
            format!("{} {name}{badge}", i + 1)
        } else {
            format!("{}{badge}", i + 1)
        };
        let st = if on {
            REV
        } else if n > 0 {
            fg(Color::Yellow)
        } else {
            Style::new()
        };
        spans.push(Span::styled(format!(" {label} "), st));
    }
    f.render_widget(Line::from(spans), r);
    if let Some(t) = &app.trouble {
        let t = fit(&format!(" {t} "), r.width as usize);
        let w = width(&t) as u16;
        f.render_widget(
            Span::styled(t, Style::new().fg(Color::White).bg(Color::Red)),
            rect(r.right() - w, r.y, w, 1),
        );
    }
}

fn footer(f: &mut Frame, app: &App, r: Rect) {
    let w = r.width as usize;
    if let Some((msg, bad)) = &app.notice {
        let st = fg(if *bad { Color::Red } else { Color::Green });
        f.render_widget(Span::styled(fit(&line(msg), w), st), r);
        return;
    }
    let keys = match &app.overlay {
        Some(Overlay::Input(_)) => "Enter send · Ctrl+J new line · Esc close".to_string(),
        Some(Overlay::Confirm(_)) => "y yes · n no · j/k scroll".into(),
        Some(Overlay::Picker(p)) if p.typing() => "type to filter · ↑↓ · Enter · Esc".into(),
        Some(Overlay::Answer(a)) => {
            let multi = if a.q.multi_select {
                "Space pick · "
            } else {
                ""
            };
            let own = if a.custom_ok() { " · c write" } else { "" };
            format!("{multi}Enter answer{own} · Esc")
        }
        Some(_) => "j/k · Enter · Esc".into(),
        None => {
            const END: &str = "Space · ?";
            let mut s = String::new();
            for (c, l) in app.actions() {
                // Too long for a phone, where it would push the key itself off the line.
                let leave = if app.view == View::Runs && c == 'o' && r.width >= WIDE {
                    " (Ctrl+\\ returns)"
                } else {
                    ""
                };
                let part = format!("{c} {l}{leave} · ");
                if width(&s) + width(&part) + width(END) > w {
                    break;
                }
                s += &part;
            }
            s + END
        }
    };
    f.render_widget(Span::styled(fit(&keys, w), DIM), r);
}

fn list(f: &mut Frame, app: &App, r: Rect) {
    let w = r.width as usize;
    let mut r = r;
    let head = match app.view {
        View::Prs => Some(format!(
            "Open PRs: {}",
            line(app.project_name(&app.pr_project))
        )),
        View::Terms => Some("Terminals (Ctrl+\\ detaches)".into()),
        _ => None,
    };
    let filter = app.filter.get(&app.view).filter(|q| !q.is_empty());
    for (t, st) in [
        (head, BOLD),
        (filter.map(|q| format!("Filter: {q}")), fg(Color::Yellow)),
    ] {
        if let Some(t) = t {
            f.render_widget(Span::styled(fit(&t, w), st), rect(r.x, r.y, r.width, 1));
            r = rect(r.x, r.y + 1, r.width, r.height.saturating_sub(1));
        }
    }
    let entries = app.entries();
    if entries.is_empty() {
        let load = app.list_load();
        let t = if app.trouble.is_some() && !app.loaded.contains(&load) {
            "Waiting for Workbench"
        } else if app.loading.contains(&load) && !app.loaded.contains(&load) {
            "Loading…"
        } else if filter.is_some() {
            "No match"
        } else {
            match app.view {
                View::Inbox => "Nothing needs you",
                View::Prs => "No open pull requests",
                _ => "Nothing here",
            }
        };
        f.render_widget(Span::styled(t, DIM), r);
        return;
    }
    let sel = app.index(&entries);
    let shown = (r.height as usize / 2).max(1);
    let top = (sel + 1).saturating_sub(shown);
    for (n, e) in entries.iter().enumerate().skip(top).take(shown) {
        let y = r.y + 2 * (n - top) as u16;
        let st = match (n == sel, app.detail) {
            (true, false) => REV,
            (true, true) => BOLD,
            _ => Style::new(),
        };
        let title = fit(&e.title, w.saturating_sub(3));
        let pad = " ".repeat(w.saturating_sub(3 + width(&title)));
        let l = Line::from(vec![
            Span::styled(format!("{} ", e.mark.0), fg(e.mark.1)),
            Span::styled(format!("{title}{pad}"), st),
        ]);
        f.render_widget(l, rect(r.x, y, r.width, 1));
        if y + 1 < r.bottom() {
            f.render_widget(
                Span::styled(format!("  {}", fit(&e.sub, w.saturating_sub(3))), DIM),
                rect(r.x, y + 1, r.width, 1),
            );
        }
    }
}

fn detail(f: &mut Frame, app: &mut App, r: Rect) {
    let w = r.width as usize;
    let item = app.detail_key();
    if item.is_empty() {
        app.page.clear();
        app.page_key = Default::default();
        f.render_widget(Span::styled("Enter opens the selected item", DIM), r);
        return;
    }
    let key = (format!("{:?}/{item}", app.view), w, app.rev);
    if app.page_key != key {
        if app.page_key.0 != key.0 {
            app.scroll = 0;
            app.follow = app.follows();
        }
        app.page = page(app, w);
        app.page_key = key;
    }
    let head = match app.view {
        View::Runs => app
            .runs
            .iter()
            .find(|x| x.id == item)
            .map(|x| format!("{} · {}", x.label(), x.title)),
        View::Ask => app
            .chats
            .iter()
            .find(|x| x.id == item)
            .map(|x| format!("{} · {}", x.label(), x.title)),
        View::Prs => app
            .pr_open
            .as_ref()
            .map(|p| format!("#{} {} (h/l)", p.number, PR_SECTIONS[app.pr_section])),
        _ => None,
    };
    let mut r = r;
    if let Some(h) = head {
        let st = BOLD.fg(if app.detail {
            Color::Cyan
        } else {
            Color::Reset
        });
        f.render_widget(
            Span::styled(fit(&line(&h), w), st),
            rect(r.x, r.y, r.width, 1),
        );
        r = rect(r.x, r.y + 1, r.width, r.height.saturating_sub(1));
    }
    app.page_h = (r.height as usize).max(1);
    let max = app.page.len().saturating_sub(app.page_h);
    app.scroll = if app.follow { max } else { app.scroll.min(max) };
    let rows = app
        .page
        .iter()
        .skip(app.scroll)
        .take(app.page_h)
        .map(|x| Line::styled(x.text.as_str(), x.style));
    f.render_widget(Paragraph::new(rows.collect::<Vec<_>>()), r);
    let below = max - app.scroll;
    if below > 0 && r.height > 1 {
        let t = format!(" ↓{below} ");
        let tw = width(&t) as u16;
        f.render_widget(
            Span::styled(t, REV),
            rect(r.right() - tw, r.bottom() - 1, tw, 1),
        );
    }
}

fn page(app: &App, w: usize) -> Vec<Row> {
    let mut p = Page::new(w);
    match app.view {
        View::Runs | View::Ask => {
            let o = if app.view == View::Runs {
                &app.run_open
            } else {
                &app.chat_open
            };
            p.rows = o.log.rows(w, app.outputs);
            if o.log.is_empty() {
                p.text("No messages yet");
            }
            if app.view == View::Ask {
                for c in app.confirmations.iter().filter(|c| c.chat_id == o.id) {
                    p.gap();
                    p.put(
                        &format!("! Needs approval: {}", c.summary),
                        fg(Color::Magenta),
                        0,
                    );
                }
            }
            if let Some(q) = app
                .runs
                .iter()
                .find(|r| r.id == o.id && r.rank() == 0)
                .and_then(|r| r.question())
            {
                p.gap();
                p.put(&format!("? {}", q.question), BOLD.fg(Color::Yellow), 0);
                p.put("Press a to answer", fg(Color::Yellow), 2);
            }
        }
        View::Inbox => {
            if let Some(c) = app.confirmation_item() {
                p.put(&c.summary, BOLD, 0);
                p.gap();
                p.field("Tool", &c.tool);
                p.field("Asked by", &c.client);
                p.field(
                    "Risk",
                    &c.risk_level
                        .map(|r| format!("{r:.0} of 4"))
                        .unwrap_or_default(),
                );
                p.field("Asked", &age(&c.created_at));
                p.head("Arguments");
                p.text(&serde_json::to_string_pretty(&c.args).unwrap_or_default());
            } else if let Some(i) = app.attention_item() {
                p.put(&i.title, BOLD, 0);
                p.text(&i.subtitle);
                p.gap();
                p.field("Kind", &i.kind.replace('_', " "));
                p.field("Project", &i.project_name);
                p.field("PR", &i.pr_url);
                p.field("Since", &age(&i.timestamp));
            }
        }
        View::Terms => {
            let id = app.selected();
            if let Some(s) = app.sessions.iter().find(|s| s.id == id) {
                p.field("Terminal", &s.id);
                p.field("Name", &s.name);
                p.field("Program", &s.command);
                p.field(
                    "Status",
                    if s.status.is_empty() {
                        &s.state
                    } else {
                        &s.status
                    },
                );
                p.field("Folder", &s.cwd);
            }
        }
        View::Notes => {
            if let Some(n) = app.note() {
                if !n.title.trim().is_empty() {
                    p.put(&n.title, BOLD, 0);
                    p.gap();
                }
                p.markdown(&n.body);
            }
        }
        View::Tasks => task(app, &mut p),
        View::Prs => pr(app, &mut p),
    }
    p.rows
}

fn task(app: &App, p: &mut Page) {
    let Some(t) = app.task() else { return };
    p.put(&format!("#{} {}", t.number, t.title), BOLD, 0);
    for (n, v) in [
        ("Status", &t.status),
        ("Project", &t.project),
        ("Thread", &t.thread),
        ("Assignee", &t.assignee),
        ("Due", &t.due),
    ] {
        p.field(n, v);
    }
    if !t.notes.trim().is_empty() {
        p.gap();
        p.markdown(&t.notes);
    }
    if !t.steps.is_empty() {
        p.head("Steps");
        for s in &t.steps {
            p.text(&format!(
                "{} {}",
                if s.done { "[x]" } else { "[ ]" },
                s.text
            ));
        }
    }
    if let Some(b) = &t.block {
        p.head("Blocked");
        for (n, v) in [("Why", &b.why), ("Needs", &b.needs), ("On", &b.on)] {
            p.field(n, v);
        }
        b.options
            .iter()
            .for_each(|o| p.put(&format!("- {o}"), Style::new(), 2));
        b.replies.iter().for_each(|r| p.field(&r.by, &r.text));
    }
    if let Some(r) = &t.review {
        p.head("Review");
        p.field("Done", &r.done);
        for c in &r.checks {
            p.text(&format!("{}: {}", c.state, c.text));
        }
        p.field("Next", &r.next);
        r.feedback.iter().for_each(|x| p.field(&x.by, &x.text));
    }
}

fn pr(app: &App, p: &mut Page) {
    let Some(d) = &app.pr else {
        let busy = app
            .pr_open
            .as_ref()
            .is_some_and(|id| app.loading.contains(&Load::Pr(id.clone())));
        return p.text(if busy {
            "Loading…"
        } else {
            "Could not load; R tries again"
        });
    };
    let pr = &d.detail;
    match app.pr_section {
        0 => {
            p.put(&pr.title, BOLD, 0);
            p.text(&format!(
                "{} into {} by {}",
                pr.head, pr.base, pr.author.login
            ));
            p.gap();
            let state = if pr.draft {
                "draft".into()
            } else {
                pr.state.to_lowercase()
            };
            p.field(
                "State",
                &format!(
                    "{state}, {} {}",
                    pr.mergeable.to_lowercase(),
                    pr.merge_state.to_lowercase()
                ),
            );
            p.field("Review", &pr.review.to_lowercase().replace('_', " "));
            p.field("Checks", &pr.ci_text());
            p.field(
                "Changes",
                &format!(
                    "{} files, +{} -{}",
                    d.diff_files.len(),
                    pr.additions,
                    pr.deletions
                ),
            );
            p.field("URL", &pr.url);
            p.gap();
            p.markdown(&pr.body);
        }
        1 => {
            let mut checks: Vec<_> = pr.checks.iter().map(|c| (c.result(), c.label())).collect();
            checks.sort_by_key(|c| {
                [CheckState::Fail, CheckState::Pending, CheckState::Pass]
                    .iter()
                    .position(|s| *s == c.0)
            });
            for (s, l) in checks {
                let (m, c) = match s {
                    CheckState::Fail => ("✗", Color::Red),
                    CheckState::Pending => ("…", Color::Yellow),
                    CheckState::Pass => ("✓", Color::Green),
                };
                p.put(&format!("{m} {l}"), fg(c), 0);
            }
            if p.rows.is_empty() {
                p.text("No checks");
            }
        }
        2 => {
            // Reviews without text or verdict only carry the inline comments listed below.
            let reviews = pr
                .reviews
                .iter()
                .filter(|r| !r.body.trim().is_empty() || r.state != "COMMENTED");
            let mut all: Vec<_> = reviews
                .chain(&pr.comments)
                .chain(&d.inline_comments)
                .collect();
            all.sort_by(|a, b| a.at.cmp(&b.at));
            for c in all {
                let who = if c.author.login.is_empty() {
                    &c.user.login
                } else {
                    &c.author.login
                };
                let place = if c.path.is_empty() {
                    String::new()
                } else {
                    format!(" on {}:{}", c.path, c.line)
                };
                let state = c.state.to_lowercase().replace('_', " ");
                p.head(&line(&format!("{who} {state}{place} · {}", age(&c.at))));
                p.markdown(&c.body);
            }
            if p.rows.is_empty() {
                p.text("No comments");
            }
        }
        _ => {
            for file in &d.diff_files {
                let name = if file.status == "deleted" {
                    &file.old_path
                } else {
                    &file.new_path
                };
                p.put(
                    &line(&format!(
                        "{FILE_MARK} {name} {} +{} -{}",
                        file.status, file.additions, file.deletions
                    )),
                    BOLD.fg(Color::Yellow),
                    0,
                );
                for h in &file.hunks {
                    p.put(&line(&h.header), fg(Color::Cyan), 0);
                    for l in h.lines.iter().filter(|l| l.kind != "hunk") {
                        let (sign, st) = match l.kind.as_str() {
                            "add" => ('+', fg(Color::Green)),
                            "del" => ('-', fg(Color::Red)),
                            _ => (' ', Style::new()),
                        };
                        p.put(&format!("{sign}{}", l.content), st, 0);
                    }
                }
            }
            if p.rows.is_empty() {
                p.text("No diff");
            }
        }
    }
}

/// The composer's text wrapped hard at `max` columns, and the cursor's row and column.
pub fn input_rows(i: &Input, max: usize) -> (Vec<String>, usize, usize) {
    // One column stays free for the cursor after the last character.
    let max = max.saturating_sub(1).max(2);
    let (mut rows, mut w, mut at) = (vec![String::new()], 0, (0, 0));
    for (n, c) in i.text.char_indices() {
        let cw = c.width().unwrap_or(0);
        if c != '\n' && w + cw > max {
            rows.push(String::new());
            w = 0;
        }
        if n == i.cur {
            at = (rows.len() - 1, w);
        }
        if c == '\n' {
            rows.push(String::new());
            w = 0;
        } else {
            rows.last_mut().unwrap().push(c);
            w += cw;
        }
    }
    if i.cur >= i.text.len() {
        at = (rows.len() - 1, w);
    }
    (rows, at.0, at.1)
}

/// A box at the bottom of `body`, tall enough for `rows`; returns where the rows go.
fn sheet(f: &mut Frame, body: Rect, title: &str, rows: usize) -> Rect {
    let h = (rows as u16 + 2).min(body.height);
    let w = body.width.min(100);
    let r = rect(body.x + (body.width - w) / 2, body.bottom() - h, w, h);
    f.render_widget(Clear, r);
    let block = Block::bordered()
        .border_style(fg(Color::Cyan))
        .title(fit(&line(title), w as usize - 4));
    let inner = block.inner(r);
    f.render_widget(block, r);
    inner
}

/// Shows `rows` from `scroll`, clamped, and says how much is hidden below.
fn scrolled(f: &mut Frame, r: Rect, rows: &[Row], scroll: &mut usize) {
    let h = r.height as usize;
    let max = rows.len().saturating_sub(h);
    *scroll = (*scroll).min(max);
    let shown: Vec<Line> = rows
        .iter()
        .skip(*scroll)
        .take(h)
        .map(|x| Line::styled(x.text.as_str(), x.style))
        .collect();
    f.render_widget(Paragraph::new(shown), r);
    if max > *scroll {
        let t = format!(" {} more lines, j scrolls ", max - *scroll);
        let t = fit(&t, r.width as usize);
        let w = width(&t) as u16;
        f.render_widget(
            Span::styled(t, REV.fg(Color::Yellow)),
            rect(r.right() - w, r.bottom(), w, 1),
        );
    }
}

fn overlay(f: &mut Frame, app: &mut App, body: Rect, input: Rect) {
    let inner_w = body.width.min(100) as usize - 2;
    let help = matches!(app.overlay, Some(Overlay::Help(_))).then(|| help(app, inner_w));
    match &mut app.overlay {
        None => {}
        Some(Overlay::Help(s)) => {
            let rows = help.unwrap_or_default();
            let r = sheet(f, body, "Keys", rows.len());
            scrolled(f, r, &rows, s);
        }
        Some(Overlay::Confirm(c)) => {
            let mut p = Page::new(inner_w);
            p.text(&c.text);
            let r = sheet(f, body, &c.title, p.rows.len());
            scrolled(f, r, &p.rows, &mut c.scroll);
        }
        Some(Overlay::Picker(p)) => {
            let shown = p.shown();
            let title = if p.typing() {
                format!("{}: {}", p.title, p.query)
            } else {
                p.title.clone()
            };
            let r = sheet(f, body, &title, shown.len().max(1));
            let top = (p.sel + 1).saturating_sub(r.height as usize);
            for (n, (l, _)) in shown.iter().enumerate().skip(top).take(r.height as usize) {
                let st = if n == p.sel { REV } else { Style::new() };
                let y = r.y + (n - top) as u16;
                f.render_widget(
                    Span::styled(fit(l, r.width as usize), st),
                    rect(r.x, y, r.width, 1),
                );
            }
            if shown.is_empty() {
                f.render_widget(Span::styled("No match", DIM), r);
            }
        }
        Some(Overlay::Answer(a)) => {
            let mut p = Page::new(inner_w);
            p.put(&a.q.question, BOLD, 0);
            let mut sel = (0, 0);
            for (n, o) in a.q.options.iter().enumerate() {
                let start = p.rows.len();
                let tick = match (a.q.multi_select, a.picked.contains(&n)) {
                    (false, _) => "",
                    (true, true) => "[x] ",
                    (true, false) => "[ ] ",
                };
                let st = if n == a.sel { REV } else { Style::new() };
                p.put(&format!("{} {tick}{}", n + 1, line(&o.label)), st, 0);
                p.put(&o.description, DIM, 2);
                if n == a.sel {
                    sel = (start, p.rows.len());
                }
            }
            let title = match a.q.questions.len() {
                0 | 1 => "Question".to_string(),
                n => format!("Question {} of {n}", a.q.current + 1),
            };
            let r = sheet(f, body, &title, p.rows.len());
            // Keep the selected option visible, and the question too while it fits.
            let h = r.height as usize;
            let mut top = if sel.1 <= h {
                0
            } else {
                (sel.1 - h).min(sel.0)
            };
            scrolled(f, r, &p.rows, &mut top);
        }
        Some(Overlay::Input(i)) => {
            let block = Block::bordered()
                .border_style(fg(Color::Cyan))
                .title(fit(&line(&i.title), input.width.saturating_sub(4) as usize));
            let r = block.inner(input);
            f.render_widget(Clear, input);
            f.render_widget(block, input);
            let (rows, cy, cx) = input_rows(i, input.width as usize - 2);
            let top = (cy + 1).saturating_sub(r.height as usize);
            let shown: Vec<Line> = rows
                .iter()
                .skip(top)
                .take(r.height as usize)
                .map(|t| Line::raw(t.as_str()))
                .collect();
            f.render_widget(Paragraph::new(shown), r);
            // The real cursor: mosh predicts the echo of typing at it.
            f.set_cursor_position(Position::new(r.x + cx as u16, r.y + (cy - top) as u16));
        }
    }
}

fn help(app: &App, w: usize) -> Vec<Row> {
    let mut p = Page::new(w);
    for (k, t) in [
        ("1-6 Tab", "switch tab"),
        ("j k ↑ ↓", "move or scroll"),
        ("f b", "page down, up"),
        ("g G", "first, last"),
        ("Enter Esc", "open, back"),
        ("/", "filter the list"),
        ("Space", "menu of actions"),
        ("R", "refresh"),
        ("q", "quit; runs keep going"),
        ("Ctrl+\\", "leave an attached terminal"),
    ] {
        p.text(&format!("{k:<10} {t}"));
    }
    p.head("Here");
    for (c, l) in app.actions() {
        p.text(&format!("{c:<10} {l}"));
    }
    p.rows
}
