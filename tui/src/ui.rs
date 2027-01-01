//! Drawing, in the manner of lazygit. Only 16-colour styles, no animation: an unchanged state draws an unchanged screen,
//! so mosh has nothing to send.
use ratatui::{
    Frame,
    layout::{Position, Rect},
    style::{Color, Modifier, Style},
    text::{Line, Span},
    widgets::{Block, BorderType, Borders, Clear, Paragraph},
};
use unicode_width::UnicodeWidthChar;

use crate::{
    app::{App, FILE_MARK, Input, Load, Overlay, PR_SECTIONS, Pick, TABS, View},
    model::{CheckState, Pr, Run, age},
    text::{BOLD, DIM, Page, Piece, Row, fg, fit, line, width},
};

/// From this width on, all lists are stacked on the left with the detail beside them.
pub const WIDE: u16 = 90;
/// Below this height only the focused list is open.
const TALL: u16 = 24;

// Colour roles. Green is the focus, blue the selection; yellow, red and magenta only ever mean
// a state.
const FOCUS: Style = Style::new().fg(Color::Green);
const KEY: Style = Style::new().fg(Color::Cyan);

fn sel_style() -> Style {
    // With NO_COLOR set the background would be dropped, and the selection with it.
    if crossterm::style::Colored::ansi_color_disabled_memoized() {
        BOLD.add_modifier(Modifier::REVERSED)
    } else {
        BOLD.fg(Color::White).bg(Color::Blue)
    }
}

fn rect(x: u16, y: u16, width: u16, height: u16) -> Rect {
    Rect {
        x,
        y,
        width,
        height,
    }
}

fn wide(a: Rect) -> bool {
    a.width >= WIDE
}

pub fn draw(f: &mut Frame, app: &mut App) {
    let a = f.area();
    if a.width < 20 || a.height < 6 {
        f.render_widget("Too small", a);
        return;
    }
    // A composer sits under the page, so what is being answered stays readable.
    let input_h = match &app.overlay {
        Some(Overlay::Input(i)) => {
            let (rows, ..) = input_rows(i, a.width as usize - 2);
            (rows.len() as u16).clamp(1, (a.height / 3).max(1)) + 2
        }
        _ => 0,
    };
    let bar = !wide(a) as u16;
    let body = rect(a.x, a.y + bar, a.width, a.height - 1 - bar - input_h);
    if wide(a) {
        let lw = (a.width / 3).clamp(36, 56);
        panels(f, app, rect(body.x, body.y, lw, body.height));
        let r = rect(body.x + lw, body.y, body.width - lw, body.height);
        detail(f, app, r);
    } else {
        tabs(f, app, rect(a.x, a.y, a.width, 1));
        if app.detail {
            detail(f, app, body);
        } else {
            list(f, app, app.view, body);
        }
    }
    footer(f, app, rect(a.x, a.bottom() - 1, a.width, 1));
    overlay(f, app, body, rect(a.x, body.bottom(), a.width, input_h));
}

/// The tab whose panel shows `v`: terminals live in the Runs panel.
fn home(v: View) -> View {
    if v == View::Terms { View::Runs } else { v }
}

fn trouble(f: &mut Frame, app: &App, r: Rect) {
    if let Some(t) = &app.trouble {
        let t = fit(&format!(" {t} "), r.width as usize);
        let w = width(&t) as u16;
        f.render_widget(
            Span::styled(t, Style::new().fg(Color::White).bg(Color::Red)),
            rect(r.right() - w, r.y, w, 1),
        );
    }
}

fn tabs(f: &mut Frame, app: &App, r: Rect) {
    let mut spans = vec![];
    let full = r.width >= 60;
    for (i, (v, name)) in TABS.iter().enumerate() {
        let on = *v == home(app.view);
        let label = if full || on {
            format!("{} {name}", i + 1)
        } else {
            format!("{}", i + 1)
        };
        let n = app.badge(*v);
        let st = if on { sel_style() } else { DIM };
        spans.push(Span::styled(format!(" {label}"), st));
        if n > 0 {
            let st = if on { sel_style() } else { fg(Color::Yellow) };
            spans.push(Span::styled(format!("({n})"), st));
        }
        spans.push(Span::styled(" ", st));
    }
    f.render_widget(Line::from(spans), r);
    trouble(f, app, r);
}

fn footer(f: &mut Frame, app: &App, r: Rect) {
    let w = r.width as usize;
    if let Some((msg, bad)) = &app.notice {
        let (m, st) = if *bad {
            ("✗", fg(Color::Red))
        } else {
            ("✓", fg(Color::Green))
        };
        let t = format!(" {m} {}", line(msg));
        f.render_widget(Span::styled(fit(&t, w), st), r);
        return;
    }
    let plain = |v: &[(&str, &str)]| -> Vec<(String, String)> {
        v.iter()
            .map(|(l, k)| (l.to_string(), k.to_string()))
            .collect()
    };
    // What always stays, and what is dropped from the end when there is no room.
    let (mut keys, end) = match &app.overlay {
        Some(Overlay::Input(_)) => (
            plain(&[("send", "Enter"), ("close", "Esc"), ("new line", "Ctrl+J")]),
            vec![],
        ),
        Some(Overlay::Confirm(_)) => (
            plain(&[("yes", "y"), ("no", "n"), ("scroll", "j/k")]),
            vec![],
        ),
        Some(Overlay::Picker(p)) if p.typing() => (
            plain(&[
                ("choose", "Enter"),
                ("close", "Esc"),
                ("move", "↑↓"),
                ("filter", "type"),
            ]),
            vec![],
        ),
        Some(Overlay::Answer(a)) => {
            let mut k = plain(&[("answer", "Enter"), ("close", "Esc")]);
            if a.q.multi_select {
                k.insert(0, ("pick".into(), "Space".into()));
            }
            if a.custom_ok() {
                k.push(("write".into(), "c".into()));
            }
            (k, vec![])
        }
        Some(Overlay::Help(_)) => (plain(&[("scroll", "j/k"), ("close", "Esc")]), vec![]),
        Some(_) => (
            plain(&[("choose", "Enter"), ("close", "Esc"), ("move", "j/k")]),
            vec![],
        ),
        None => {
            let terms = matches!(app.view, View::Runs | View::Terms);
            let acts = app.actions().into_iter().map(|(c, l)| {
                // Too long for a phone, where it would push the key itself off the line.
                let leave = if terms && c == 'o' && r.width >= WIDE {
                    " (Ctrl+\\ returns)"
                } else {
                    ""
                };
                (l.to_string(), format!("{c}{leave}"))
            });
            let end = [("menu", "Space"), ("help", "?")];
            // Help is in the way of more useful keys on a phone.
            let end = if wide(r) { &end[..] } else { &end[..1] };
            (acts.collect(), plain(end))
        }
    };
    let sep = if wide(r) { " │ " } else { "  " };
    let gap = width(sep);
    let size = |k: &(String, String)| width(&k.0) + width(&k.1) + 1;
    let mut room = w.saturating_sub(1 + end.iter().map(|k| size(k) + gap).sum::<usize>());
    let fits = keys
        .iter()
        .take_while(|k| {
            let n = size(k) + gap;
            let ok = n <= room;
            room = room.saturating_sub(n);
            ok
        })
        .count();
    keys.truncate(fits.max(end.is_empty() as usize));
    keys.extend(end);
    let mut spans = vec![Span::raw(" ")];
    for (n, (l, k)) in keys.into_iter().enumerate() {
        if n > 0 {
            spans.push(Span::styled(sep, DIM));
        }
        spans.push(Span::raw(format!("{l} ")));
        spans.push(Span::styled(k, KEY));
    }
    f.render_widget(Line::from(spans), r);
    if wide(r) {
        trouble(f, app, r);
    }
}

/// A rounded frame; one row high it is only its title line.
fn frame(
    mut title: Line<'static>,
    mut right: Line<'static>,
    border: Style,
    h: u16,
) -> Block<'static> {
    // Panel numbers touch the line, words keep a space.
    let lead = if title.to_string().starts_with('[') {
        "─"
    } else {
        "─ "
    };
    title.spans.insert(0, Span::styled(lead, border));
    title.spans.push(Span::raw(" "));
    if right.width() > 0 {
        right.spans.push(Span::styled("─", border));
    }
    let sides = if h < 2 {
        Borders::TOP | Borders::LEFT | Borders::RIGHT
    } else {
        Borders::ALL
    };
    Block::new()
        .borders(sides)
        .border_type(BorderType::Rounded)
        .border_style(border)
        .title_top(title)
        .title_top(right.right_aligned())
}

fn bottom(text: String, border: Style) -> Line<'static> {
    Line::from(vec![Span::styled(text, DIM), Span::styled("─", border)]).right_aligned()
}

/// Marks on the right border which part of `total` rows is shown.
fn thumb(f: &mut Frame, r: Rect, top: usize, total: usize, st: Style) {
    let h = r.height.saturating_sub(2) as usize;
    if h < 3 || total <= h {
        return;
    }
    let len = (h * h / total).max(1);
    let at = top * (h - len) / (total - h);
    for y in at..(at + len).min(h) {
        let cell = rect(r.right() - 1, r.y + 1 + y as u16, 1, 1);
        f.render_widget(Span::styled("▐", st), cell);
    }
}

/// Heights of the stacked panels, for lists of `n` entries with `focus` being used. Spare rows
/// go to the lists in order, which puts Inbox and Runs first.
fn heights(n: [usize; 6], focus: usize, total: u16) -> [u16; 6] {
    let mut h = [1u16; 6];
    let others = 5;
    if total <= others {
        // Not even the titles fit.
        h = [0; 6];
        h[focus] = total;
        return h;
    }
    let mut spare = total - others;
    if total + 1 >= TALL {
        let want = |i: usize, max: usize| (n[i].min(max) as u16) + 2;
        h[focus] = want(focus, 500).clamp(5, total / 2);
        spare -= h[focus];
        for most in [3, 500] {
            for i in (0..6).filter(|i| *i != focus && n[*i] > 0) {
                if most > 3 && i > 1 {
                    continue;
                }
                let more = want(i, most).saturating_sub(h[i]).min(spare);
                // A frame without a row in it is worth nothing.
                if h[i] + more >= 3 {
                    h[i] += more;
                    spare -= more;
                }
            }
        }
        h[focus] += spare;
    } else {
        h[focus] = spare;
    }
    h
}

fn panels(f: &mut Frame, app: &App, r: Rect) {
    let shown = TABS.map(|(v, _)| if v == home(app.view) { app.view } else { v });
    let n = shown.map(|v| app.entries_of(v).len());
    let focus = shown.iter().position(|v| *v == app.view).unwrap_or(0);
    let mut y = r.y;
    for (v, h) in shown.into_iter().zip(heights(n, focus, r.height)) {
        list(f, app, v, rect(r.x, y, r.width, h));
        y += h;
    }
}

fn list(f: &mut Frame, app: &App, v: View, r: Rect) {
    if r.height == 0 {
        return;
    }
    let here = v == app.view;
    let focus = here && !app.detail && app.overlay.is_none();
    let entries = app.entries_of(v);
    let sel = if here { app.index(&entries) } else { 0 };
    let filter = app.filter.get(&v).filter(|q| !q.is_empty());

    let number = TABS.iter().position(|t| t.0 == home(v)).unwrap_or(0);
    let on = BOLD.patch(if focus { FOCUS } else { fg(Color::Reset) });
    let name = |t: View, s: &'static str| Span::styled(s, if t == v { on } else { DIM });
    let mut title = vec![Span::styled(
        format!("[{}] ", number + 1),
        if focus { FOCUS } else { DIM },
    )];
    if home(v) == View::Runs {
        title.push(name(View::Runs, "Runs"));
        if here {
            title.push(Span::styled(" - ", DIM));
            title.push(name(View::Terms, "Terminals"));
        }
    } else {
        title.push(Span::styled(TABS[number].1, on));
    }
    let room = (r.width as usize).saturating_sub(24);
    if let Some(q) = filter {
        let t = format!(" /{}", fit(&line(q), room.min(20)));
        title.push(Span::styled(t, fg(Color::Yellow)));
    } else if v == View::Prs {
        let p = fit(&line(app.project_name(&app.pr_project)), room);
        title.push(Span::styled(format!(" {p}"), DIM));
    }
    let count = match (v, app.badge(home(v))) {
        (View::Runs, n) if n > 0 => Span::styled(format!(" {n} waiting "), fg(Color::Yellow)),
        (View::Inbox, n) if n > 0 => Span::styled(format!(" {n} "), fg(Color::Yellow)),
        _ if r.height < 3 && !entries.is_empty() => {
            Span::styled(format!(" {} ", entries.len()), DIM)
        }
        _ => Span::raw(""),
    };
    let border = if focus { FOCUS } else { DIM };
    let mut block = frame(Line::from(title), Line::from(count), border, r.height);
    if r.height > 2 && !entries.is_empty() && (here || v != View::Inbox) {
        block = block.title_bottom(bottom(
            if here {
                format!(" {} of {} ", sel + 1, entries.len())
            } else {
                format!(" {} ", entries.len())
            },
            border,
        ));
    }
    let inner = block.inner(r);
    f.render_widget(block, r);
    if inner.height == 0 || r.height < 3 {
        return;
    }
    if entries.is_empty() {
        let load = app.load_of(v);
        let loaded = app.loaded.contains(&load);
        let t = if app.trouble.is_some() && !loaded {
            "Waiting for Workbench"
        } else if app.loading.contains(&load) && !loaded {
            "Loading…"
        } else if filter.is_some() {
            "No match"
        } else if !loaded && v != View::Prs {
            "Not loaded"
        } else {
            match v {
                View::Inbox => "Nothing needs you",
                View::Prs => "No open pull requests",
                _ => "Nothing here",
            }
        };
        f.render_widget(Span::styled(format!(" {t}"), DIM), inner);
        return;
    }
    let w = inner.width as usize;
    let h = inner.height as usize;
    let top = (sel + 1).saturating_sub(h);
    for (n, e) in entries.iter().enumerate().skip(top).take(h) {
        let (mark, text, side) = match (here && n == sel, app.detail) {
            (true, false) => (sel_style(), sel_style(), sel_style()),
            (true, true) => (fg(e.mark.1), BOLD, DIM),
            _ => (fg(e.mark.1), Style::new(), DIM),
        };
        // mark, title, right edge, each with a column between them.
        let right = fit(&e.right, w / 3);
        let title = fit(&e.title, w.saturating_sub(width(&right) + 5));
        let pad = w.saturating_sub(4 + width(&title) + width(&right));
        let l = Line::from(vec![
            Span::styled(format!(" {} ", e.mark.0), mark),
            Span::styled(format!("{title}{}", " ".repeat(pad)), text),
            Span::styled(format!("{right} "), side),
        ]);
        let y = inner.y + (n - top) as u16;
        f.render_widget(l, rect(inner.x, y, inner.width, 1));
    }
    thumb(f, r, top, entries.len(), border);
}

/// The run or chat the detail pane is about.
fn shown_run(app: &App) -> Option<&Run> {
    let (all, open) = match app.view {
        View::Runs => (&app.runs, &app.run_open),
        View::Ask => (&app.chats, &app.chat_open),
        _ => return None,
    };
    let id = app.preview().unwrap_or_else(|| open.id.clone());
    all.iter().find(|r| r.id == id)
}

fn detail_title(app: &App, focus: bool, room: usize) -> Line<'static> {
    let on = BOLD.patch(if focus { FOCUS } else { fg(Color::Reset) });
    if let Some(r) = shown_run(app) {
        let t = line(&format!("{} · {}", r.engine, r.title));
        return Line::styled(fit(&t, room), on);
    }
    let plain = match app.view {
        View::Prs => {
            let Some(id) = app.pr_open.as_ref().filter(|_| app.preview().is_none()) else {
                return Line::styled("Pull request", on);
            };
            let number = format!("#{} ", id.number);
            let all = width(&number) + width(&PR_SECTIONS.join(" - "));
            let mut t = vec![Span::styled(number, if focus { FOCUS } else { DIM })];
            for (n, s) in PR_SECTIONS.iter().enumerate() {
                let here = n == app.pr_section;
                if all > room && !here {
                    continue;
                }
                if t.len() > 1 {
                    t.push(Span::styled(" - ", DIM));
                }
                t.push(Span::styled(*s, if here { on } else { DIM }));
            }
            return Line::from(t);
        }
        View::Inbox if app.confirmation_item().is_some() => "Approval",
        View::Inbox => "Needs you",
        View::Terms => "Terminal",
        View::Notes => "Note",
        View::Tasks => "Task",
        View::Runs | View::Ask => "Transcript",
    };
    Line::styled(plain, on)
}

fn detail(f: &mut Frame, app: &mut App, r: Rect) {
    if r.height == 0 {
        return;
    }
    let focus = app.detail && app.overlay.is_none();
    let border = if focus { FOCUS } else { DIM };
    let title = detail_title(app, focus, (r.width as usize).saturating_sub(6));
    let mut block = frame(title, Line::default(), border, r.height);
    // One column of air on both sides of the text.
    let inner = block.inner(r);
    let mut inner = rect(
        inner.x + 1,
        inner.y,
        inner.width.saturating_sub(2),
        inner.height,
    );
    let w = inner.width as usize;
    let item = app.detail_key();
    if item.is_empty() || r.height < 3 {
        if item.is_empty() {
            app.page.clear();
            app.page_key = Default::default();
        }
        f.render_widget(block, r);
        if r.height > 2 {
            f.render_widget(Span::styled("Nothing selected", DIM), inner);
        }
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
    // The state of an open run stays in sight while its transcript scrolls.
    let strip = shown_run(app)
        .filter(|_| app.preview().is_none() && inner.height > 3)
        .map(|x| {
            let (m, c) = x.mark();
            let mut v = vec![Span::styled(format!("{m} {}", line(x.label())), fg(c))];
            for t in [app.project_name(&x.project_id), &x.host_name] {
                if !t.is_empty() {
                    v.push(Span::styled(format!("   {}", line(t)), DIM));
                }
            }
            v.push(Span::styled(format!("   {}", age(&x.created_at)), DIM));
            Line::from(v)
        });
    let strip_h = match &strip {
        None => 0,
        Some(_) if inner.height > 16 => 2,
        Some(_) => 1,
    };
    let at = rect(inner.x, inner.y, inner.width, 1);
    inner = rect(
        inner.x,
        inner.y + strip_h,
        inner.width,
        inner.height - strip_h,
    );
    app.page_h = (inner.height as usize).max(1);
    let total = app.page.len();
    let max = total.saturating_sub(app.page_h);
    app.scroll = if app.follow { max } else { app.scroll.min(max) };
    if max > 0 {
        let last = (app.scroll + app.page_h).min(total);
        block = block.title_bottom(bottom(format!(" {last} of {total} "), border));
    }
    f.render_widget(block, r);
    if let Some(s) = strip {
        f.render_widget(s, at);
    }
    let rows = app.page.iter().skip(app.scroll).take(app.page_h);
    f.render_widget(
        Paragraph::new(rows.map(Row::line).collect::<Vec<_>>()),
        inner,
    );
    if max > 0 {
        let track = rect(r.x, inner.y - 1, r.width, inner.height + 2);
        thumb(f, track, app.scroll, total, border);
    }
}

/// What the list knows about a run or chat that is not open.
fn run_summary(app: &App, r: &Run, p: &mut Page) {
    p.put(&r.title, BOLD, 0);
    p.gap();
    let (m, c) = r.mark();
    p.field_styled("Status", &format!("{m} {}", r.label()), fg(c));
    p.field("Engine", &r.engine);
    p.field("Project", app.project_name(&r.project_id));
    p.field("Host", &r.host_name);
    if r.pr_number > 0 {
        p.field("PR", &format!("#{}", r.pr_number));
    }
    p.field("Started", &age(&r.created_at));
    p.field("Ended", &age(&r.finished_at));
    if !r.prompt.trim().is_empty() {
        p.head("Prompt");
        p.markdown(&r.prompt);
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
            let preview = app.preview();
            let id = preview.as_ref().unwrap_or(&o.id);
            if let Some(r) = shown_run(app).filter(|_| preview.is_some()) {
                run_summary(app, r, &mut p);
            } else {
                p.rows = o.log.rows(w, app.outputs);
                if o.log.is_empty() {
                    p.put("No messages yet", DIM, 0);
                }
            }
            if app.view == View::Ask {
                for c in app.confirmations.iter().filter(|c| c.chat_id == *id) {
                    p.gap();
                    let t = format!("Needs approval: {}", c.summary);
                    p.marked("!", Color::Magenta, &[(line(&t), BOLD.fg(Color::Magenta))]);
                }
            }
            if let Some(q) = app
                .runs
                .iter()
                .find(|r| r.id == *id && r.rank() == 0)
                .and_then(|r| r.question())
            {
                p.gap();
                p.marked("?", Color::Yellow, &[(q.question, BOLD.fg(Color::Yellow))]);
                p.put("Press a to answer", fg(Color::Yellow), 2);
            }
            if preview.is_some() {
                p.gap();
                p.put("Enter opens the transcript", DIM, 0);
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
    p.gap();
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
            let (m, c, st) = if s.done {
                ("✓", Color::Green, DIM)
            } else {
                ("○", Color::Cyan, Style::new())
            };
            p.marked(m, c, &[(s.text.clone(), st)]);
        }
    }
    if let Some(b) = &t.block {
        p.head("Blocked");
        for (n, v) in [("Why", &b.why), ("Needs", &b.needs), ("On", &b.on)] {
            p.field(n, v);
        }
        b.options
            .iter()
            .for_each(|o| p.marked("•", Color::Blue, &[(o.clone(), Style::new())]));
        b.replies.iter().for_each(|r| p.field(&r.by, &r.text));
    }
    if let Some(r) = &t.review {
        p.head("Review");
        p.field("Done", &r.done);
        for c in &r.checks {
            p.field(&c.state, &c.text);
        }
        p.field("Next", &r.next);
        r.feedback.iter().for_each(|x| p.field(&x.by, &x.text));
    }
}

fn words(s: &str) -> String {
    s.to_lowercase().replace('_', " ")
}

fn pr_overview(p: &mut Page, pr: &Pr, files: usize) {
    p.put(&format!("#{} {}", pr.number, pr.title), BOLD, 0);
    p.gap();
    let (state, color) = match pr.state.as_str() {
        _ if pr.draft => ("draft".into(), Color::DarkGray),
        "OPEN" => ("open".into(), Color::Green),
        "MERGED" => ("merged".into(), Color::Magenta),
        s => (s.to_lowercase(), Color::Red),
    };
    p.field_styled("State", &state, fg(color));
    p.field("Author", &pr.author.login);
    p.field("Branch", &format!("{} → {}", pr.head, pr.base));
    let color = match pr.mergeable.as_str() {
        "CONFLICTING" => Color::Red,
        _ => Color::Reset,
    };
    let merge = format!("{} {}", words(&pr.mergeable), words(&pr.merge_state));
    p.field_styled("Merge", &merge, fg(color));
    let color = match pr.review.as_str() {
        "APPROVED" => Color::Green,
        "CHANGES_REQUESTED" => Color::Red,
        _ => Color::Yellow,
    };
    p.field_styled("Review", &words(&pr.review), fg(color));
    let (mark, color) = match pr.ci() {
        (0, 0, 0) => ("·", Color::DarkGray),
        (_, 0, 0) => ("✓", Color::Green),
        (_, 0, _) => ("…", Color::Yellow),
        _ => ("✗", Color::Red),
    };
    p.field_styled("Checks", &format!("{mark} {}", pr.ci_text()), fg(color));
    let mut changes: Vec<Piece> = vec![];
    if files > 0 {
        changes.push((format!("{files} files, "), Style::new()));
    }
    changes.push((format!("+{} ", pr.additions), fg(Color::Green)));
    changes.push((format!("-{}", pr.deletions), fg(Color::Red)));
    p.rich(&changes, ("Changes    ", DIM), ("           ", DIM));
    p.field("Updated", &age(&pr.updated_at));
    p.field("URL", &pr.url);
    if !pr.body.trim().is_empty() {
        p.gap();
        p.rule("", DIM);
        p.gap();
        p.markdown(&pr.body);
    }
}

fn pr(app: &App, p: &mut Page) {
    if let Some(key) = app.preview() {
        let mut all = app.prs.iter();
        if let Some(x) = all.find(|x| key == format!("{}#{}", x.github_repo, x.number)) {
            pr_overview(p, x, 0);
            p.gap();
            p.put("Enter opens checks, comments and the diff", DIM, 0);
        }
        return;
    }
    let Some(d) = &app.pr else {
        let busy = app
            .pr_open
            .as_ref()
            .is_some_and(|id| app.loading.contains(&Load::Pr(id.clone())));
        return p.put(
            if busy {
                "Loading…"
            } else {
                "Could not load; R tries again"
            },
            DIM,
            0,
        );
    };
    let pr = &d.detail;
    match app.pr_section {
        0 => pr_overview(p, pr, d.diff_files.len()),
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
                p.marked(m, c, &[(l, Style::new())]);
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
                let color = match c.state.as_str() {
                    "APPROVED" => Color::Green,
                    "CHANGES_REQUESTED" => Color::Red,
                    _ => Color::DarkGray,
                };
                p.gap();
                let head = [
                    (who.clone(), BOLD.fg(Color::Blue)),
                    (format!(" {state}"), fg(color)),
                    (format!("{place} · {}", age(&c.at)), DIM),
                ];
                p.rich(&head, ("", DIM), ("", DIM));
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
                p.gap();
                let head = [
                    (line(name), BOLD),
                    (format!("  {} ", file.status), DIM),
                    (format!("+{} ", file.additions), fg(Color::Green)),
                    (format!("-{}", file.deletions), fg(Color::Red)),
                ];
                let mark = format!("{FILE_MARK} ");
                p.rich(&head, (&mark, fg(Color::Blue)), ("  ", DIM));
                let lines = || file.hunks.iter().flat_map(|h| &h.lines);
                let most = lines().map(|l| l.new_line.max(l.old_line)).max();
                let digits = most.unwrap_or(0).to_string().len();
                for h in &file.hunks {
                    p.put(&line(&h.header), fg(Color::Cyan), 0);
                    for l in h.lines.iter().filter(|l| l.kind != "hunk") {
                        let (sign, st, no) = match l.kind.as_str() {
                            "add" => ("+", fg(Color::Green), l.new_line),
                            "del" => ("-", fg(Color::Red), l.old_line),
                            _ => (" ", Style::new(), l.new_line),
                        };
                        let no = if no > 0 {
                            no.to_string()
                        } else {
                            String::new()
                        };
                        let gutter = format!("{no:>digits$} ");
                        let next = " ".repeat(digits + 2);
                        let code = format!("{sign}{}", l.content);
                        p.rich(&[(code, st)], (&gutter, DIM), (&next, DIM));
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

/// Width of the boxes over the page.
fn popup_width(body: Rect) -> u16 {
    if body.width < WIDE {
        body.width
    } else {
        (body.width * 3 / 5).clamp(70, 100)
    }
}

/// A centred box, tall enough for `rows`; returns where the rows go.
fn popup(f: &mut Frame, body: Rect, title: Line<'static>, border: Style, rows: usize) -> Rect {
    let h = (rows.min(1000) as u16 + 2).min(body.height);
    let w = popup_width(body);
    let r = rect(
        body.x + (body.width - w) / 2,
        body.y + (body.height - h) / 2,
        w,
        h,
    );
    f.render_widget(Clear, r);
    let block = frame(title, Line::default(), border, h);
    let inner = block.inner(r);
    f.render_widget(block, r);
    rect(
        inner.x + 1,
        inner.y,
        inner.width.saturating_sub(2),
        inner.height,
    )
}

/// Shows `rows` from `scroll`, clamped, and says how much is hidden below.
fn scrolled(f: &mut Frame, r: Rect, rows: &[Row], scroll: &mut usize) {
    let h = r.height as usize;
    let max = rows.len().saturating_sub(h);
    *scroll = (*scroll).min(max);
    let shown: Vec<Line> = rows.iter().skip(*scroll).take(h).map(Row::line).collect();
    f.render_widget(Paragraph::new(shown), r);
    if max > *scroll {
        let t = format!(" {} more lines, j scrolls ", max - *scroll);
        let t = fit(&t, r.width as usize);
        let w = width(&t) as u16;
        f.render_widget(
            Span::styled(t, fg(Color::Yellow)),
            rect(r.right() - w, r.bottom(), w, 1),
        );
    }
}

fn overlay(f: &mut Frame, app: &mut App, body: Rect, input: Rect) {
    let inner_w = popup_width(body) as usize - 4;
    let title = |t: &str, st: Style| Line::styled(fit(&line(t), inner_w - 2), BOLD.patch(st));
    let help = matches!(app.overlay, Some(Overlay::Help(_))).then(|| help(app, inner_w));
    match &mut app.overlay {
        None => {}
        Some(Overlay::Help(s)) => {
            let rows = help.unwrap_or_default();
            let r = popup(f, body, title("Keys", FOCUS), FOCUS, rows.len());
            scrolled(f, r, &rows, s);
        }
        Some(Overlay::Confirm(c)) => {
            let st = fg(if c.danger { Color::Red } else { Color::Yellow });
            let mut p = Page::new(inner_w);
            p.text(&c.text);
            let r = popup(f, body, title(&c.title, st), st, p.rows.len());
            scrolled(f, r, &p.rows, &mut c.scroll);
        }
        Some(Overlay::Picker(p)) => {
            let shown = p.shown();
            let t = if p.typing() && !p.query.is_empty() {
                format!("{}: {}", p.title, p.query)
            } else {
                p.title.clone()
            };
            // As tall as all items, so the box stays put while the filter narrows them.
            let r = popup(f, body, title(&t, FOCUS), FOCUS, p.items.len().clamp(1, 20));
            let w = r.width as usize;
            let top = (p.sel + 1).saturating_sub(r.height as usize);
            for (n, (l, pick)) in shown.iter().enumerate().skip(top).take(r.height as usize) {
                let l = fit(l, w);
                let row = if n == p.sel {
                    Line::styled(format!("{l}{}", " ".repeat(w - width(&l))), sel_style())
                } else if let (Pick::Act(_), Some((k, rest))) = (pick, l.split_at_checked(1)) {
                    Line::from(vec![
                        Span::styled(k.to_string(), KEY),
                        Span::raw(rest.to_string()),
                    ])
                } else {
                    Line::raw(l)
                };
                f.render_widget(row, rect(r.x, r.y + (n - top) as u16, r.width, 1));
            }
            if shown.is_empty() {
                f.render_widget(Span::styled("No match", DIM), r);
            }
        }
        Some(Overlay::Answer(a)) => {
            let mut p = Page::new(inner_w);
            p.put(&a.q.question, BOLD, 0);
            p.gap();
            let mut sel = (0, 0);
            for (n, o) in a.q.options.iter().enumerate() {
                let start = p.rows.len();
                let tick = match (a.q.multi_select, a.picked.contains(&n)) {
                    (false, _) => "",
                    (true, true) => "[x] ",
                    (true, false) => "[ ] ",
                };
                let st = if n == a.sel {
                    sel_style()
                } else {
                    Style::new()
                };
                let mut label = format!("{} {tick}{}", n + 1, line(&o.label));
                let short = inner_w.saturating_sub(width(&label));
                if n == a.sel {
                    // No-break spaces survive the wrapping, so the bar spans the box.
                    label += &"\u{a0}".repeat(short);
                }
                p.put(&label, st, 0);
                p.put(&o.description, DIM, 2);
                if n == a.sel {
                    sel = (start, p.rows.len());
                }
            }
            let t = match a.q.questions.len() {
                0 | 1 => "Question".to_string(),
                n => format!("Question {} of {n}", a.q.current + 1),
            };
            let st = fg(Color::Yellow);
            let r = popup(f, body, title(&t, st), st, p.rows.len());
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
            let t = fit(&line(&i.title), input.width.saturating_sub(6) as usize);
            let t = Line::styled(t, BOLD.patch(FOCUS));
            let block = frame(t, Line::default(), FOCUS, input.height);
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
    let key = |p: &mut Page, k: &str, t: &str| {
        let pad = " ".repeat(11);
        p.rich(
            &[(t.into(), Style::new())],
            (&format!("{k:<11}"), KEY),
            (&pad, KEY),
        );
    };
    let mut p = Page::new(w);
    for (k, t) in [
        ("1-6 Tab", "switch panel"),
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
        key(&mut p, k, t);
    }
    p.head("Here");
    for (c, l) in app.actions() {
        key(&mut p, &c.to_string(), l);
    }
    p.rows
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn panel_heights_fill_the_column() {
        for total in 0..80 {
            for focus in 0..6 {
                for n in [[0; 6], [1, 2, 3, 4, 5, 6], [90; 6]] {
                    let h = heights(n, focus, total);
                    assert_eq!(h.iter().sum::<u16>(), total, "{n:?} {focus} {total}");
                    // Only a title, or room for at least one row.
                    assert!(total < 8 || h.iter().all(|h| *h == 1 || *h >= 3), "{h:?}");
                    assert!(h[focus] == *h.iter().max().unwrap() || n != [90; 6]);
                }
            }
        }
        // Short: only the focused list is open.
        assert_eq!(heights([9; 6], 1, 20), [1, 15, 1, 1, 1, 1]);
    }
}
