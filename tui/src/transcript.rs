//! Run events to display rows. Mirrors `buildDisplayItems` / `toolSummary` of
//! `web/src/components/RunTranscript.tsx`.
use std::collections::{BTreeMap, HashMap};

use ratatui::style::{Color, Style};
use serde_json::{Map, Value};

use crate::{
    model::RunEvent,
    text::{self, BOLD, DIM, Page, Row, clean, fg, fit, line},
};

const NOISE: [&str; 6] = [
    "stream_event",
    "rate_limit_event",
    "tool_progress",
    "system",
    "thinking",
    "step_update",
];
/// Rows of one tool's output when outputs are shown.
const MAX_OUTPUT_LINES: usize = 40;
const BAR: (&str, Style) = ("  │ ", DIM);

#[derive(Debug, Clone)]
struct Tool {
    name: String,
    input: Map<String, Value>,
    /// Output text, is error.
    result: Option<(String, bool)>,
}

#[derive(Debug, Clone)]
enum Item {
    Event(String, Value),
    Tools(Vec<Tool>),
}

#[derive(Debug, Default)]
pub struct Transcript {
    events: BTreeMap<i64, (String, Value)>,
    pub version: u64,
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}

fn result_text(c: &Value) -> String {
    match c {
        Value::String(t) => t.clone(),
        Value::Null => String::new(),
        Value::Array(a) => a
            .iter()
            .map(|c| match c {
                Value::String(t) => t.clone(),
                _ if s(c, "type") == "image" => "[image]".into(),
                _ if c.get("text").is_some_and(Value::is_string) => s(c, "text").into(),
                _ if c.get("tool_name").is_some_and(Value::is_string) => {
                    format!("→ {}", s(c, "tool_name"))
                }
                _ => c.to_string(),
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => c.to_string(),
    }
}

fn first_line(t: &str) -> &str {
    t.lines()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("")
        .trim()
}

pub fn tool_summary(name: &str, input: &Map<String, Value>) -> String {
    let g = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or("");
    let keys: &[&str] = if name == "Bash" {
        &["description", "command"]
    } else {
        &[
            "toolSummary",
            "description",
            "file_path",
            "path",
            "pattern",
            "query",
            "url",
            "command",
            "prompt",
            "CommandLine",
            "Path",
        ]
    };
    let pick = keys.iter().map(|k| g(k)).find(|v| !v.is_empty());
    let pick = pick
        .or_else(|| input.values().find_map(Value::as_str))
        .unwrap_or("");
    fit(first_line(pick), 140)
}

impl Transcript {
    /// False when the event was already there: a reconnected stream replays all of them.
    pub fn push(&mut self, ev: RunEvent) -> bool {
        if self.events.contains_key(&ev.seq) {
            return false;
        }
        let payload = serde_json::from_str(&ev.payload_json)
            .ok()
            .filter(Value::is_object)
            .unwrap_or_else(|| serde_json::json!({ "text": ev.payload_json }));
        self.events.insert(ev.seq, (ev.event_type, payload));
        self.version += 1;
        true
    }

    pub fn is_empty(&self) -> bool {
        self.events.is_empty()
    }

    fn items(&self) -> Vec<Item> {
        let mut results: HashMap<&str, (String, bool)> = HashMap::new();
        for (t, p) in self.events.values() {
            if t == "tool_result" {
                for r in p
                    .get("results")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                {
                    let err = r.get("is_error").and_then(Value::as_bool).unwrap_or(false);
                    results.insert(
                        s(r, "tool_use_id"),
                        (result_text(r.get("content").unwrap_or(&Value::Null)), err),
                    );
                }
            }
        }
        let mut out: Vec<Item> = vec![];
        for (t, p) in self.events.values() {
            match t.as_str() {
                "tool_result" => {}
                n if NOISE.contains(&n) => {}
                "tool_use" => {
                    if !s(p, "text").trim().is_empty() {
                        out.push(Item::Event("assistant".into(), p.clone()));
                    }
                    let tools = p
                        .get("tools")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                        .map(|t| Tool {
                            name: t
                                .get("name")
                                .and_then(Value::as_str)
                                .unwrap_or("tool")
                                .into(),
                            input: t
                                .get("input")
                                .and_then(Value::as_object)
                                .cloned()
                                .unwrap_or_default(),
                            result: results
                                .get(s(t, "id"))
                                .filter(|_| !s(t, "id").is_empty())
                                .cloned(),
                        });
                    match out.last_mut() {
                        Some(Item::Tools(l)) => l.extend(tools),
                        _ => out.push(Item::Tools(tools.collect())),
                    }
                }
                "assistant_delta" => match out.last_mut() {
                    Some(Item::Event(k, prev)) if k == "assistant" => {
                        prev["text"] = format!("{}{}", s(prev, "text"), s(p, "text")).into();
                    }
                    _ => out.push(Item::Event("assistant".into(), p.clone())),
                },
                _ => out.push(Item::Event(t.clone(), p.clone())),
            }
        }
        out
    }

    pub fn rows(&self, width: usize, outputs: bool) -> Vec<Row> {
        let mut page = Page::new(width);
        for item in self.items() {
            match item {
                Item::Tools(tools) => {
                    page.gap();
                    for t in tools {
                        tool_rows(&mut page, &t, width, outputs);
                    }
                }
                Item::Event(kind, p) => event_rows(&mut page, &kind, &p),
            }
        }
        page.rows
    }
}

fn tool_rows(page: &mut Page, t: &Tool, width: usize, outputs: bool) {
    let (mark, color) = match &t.result {
        None => ("…", Color::Yellow),
        Some((_, true)) => ("✗", Color::Red),
        Some(_) => ("✓", Color::Green),
    };
    let name = fit(&line(&t.name), width.saturating_sub(2));
    let room = width.saturating_sub(3 + text::width(&name));
    let what = fit(&line(&tool_summary(&t.name, &t.input)), room);
    page.marked(mark, color, &[(format!("{name} "), BOLD), (what, DIM)]);
    if !outputs {
        return;
    }
    if let Some(cmd) = t.input.get("command").and_then(Value::as_str) {
        page.behind(&format!("$ {cmd}"), fg(Color::Cyan), BAR);
    }
    if let Some((out, _)) = &t.result {
        let out = clean(out);
        let n = out.trim_end().lines().count();
        for l in out.trim_end().lines().take(MAX_OUTPUT_LINES) {
            page.behind(l, DIM, BAR);
        }
        if n > MAX_OUTPUT_LINES {
            page.behind(&format!("… {} more lines", n - MAX_OUTPUT_LINES), DIM, BAR);
        }
    }
}

fn event_rows(page: &mut Page, kind: &str, p: &Value) {
    let text = if s(p, "text").is_empty() {
        s(p, "prompt")
    } else {
        s(p, "text")
    };
    match kind {
        "assistant" => {
            if !text.trim().is_empty() {
                page.gap();
                page.markdown(text);
            }
        }
        "user_prompt" | "user_reply" | "user_message" => {
            page.gap();
            let bar = ("▌ ", fg(Color::Blue));
            page.behind("You", BOLD.fg(Color::Blue), bar);
            for l in clean(text).lines() {
                page.behind(if l.is_empty() { " " } else { l }, Style::new(), bar);
            }
            page.gap();
        }
        "question" => {
            page.gap();
            let one = [p.clone()];
            let list = p
                .get("questions")
                .and_then(Value::as_array)
                .filter(|a| !a.is_empty())
                .map_or(&one[..], |a| a);
            for q in list {
                let t = s(q, "question");
                page.put(
                    &format!("? {}", if t.is_empty() { "Waiting for input" } else { t }),
                    fg(Color::Yellow),
                    0,
                );
                for o in q
                    .get("options")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                {
                    page.put(&format!("- {}", s(o, "label")), fg(Color::Yellow), 2);
                }
            }
        }
        "result" => {
            let bad = p.get("is_error").and_then(Value::as_bool).unwrap_or(false);
            let cost = p
                .get("total_cost_usd")
                .and_then(Value::as_f64)
                .filter(|c| *c > 0.0);
            let cost = cost.map(|c| format!(" · ${c:.4}")).unwrap_or_default();
            page.gap();
            page.rule(
                &format!("{}{cost}", if bad { "failed" } else { "turn complete" }),
                fg(if bad { Color::Red } else { Color::Green }),
            );
        }
        "error" | "stderr" => {
            page.gap();
            let m = if s(p, "message").is_empty() {
                text
            } else {
                s(p, "message")
            };
            page.put(if m.is_empty() { "error" } else { m }, fg(Color::Red), 0);
        }
        "frontdoor_request" => {
            page.rule(&format!("approval: {}", s(p, "summary")), fg(Color::Yellow))
        }
        "terminal_started" | "terminal_resumed" => page.rule(
            &format!("{} {}", kind.replace('_', " "), s(p, "terminal")),
            DIM,
        ),
        _ => {
            let t = if text.is_empty() {
                kind.replace('_', " ")
            } else {
                first_line(text).to_string()
            };
            page.rule(&t, DIM);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ev(seq: i64, t: &str, p: Value) -> RunEvent {
        RunEvent {
            seq,
            event_type: t.into(),
            payload_json: p.to_string(),
        }
    }
    fn texts(t: &Transcript, out: bool) -> Vec<String> {
        t.rows(60, out)
            .into_iter()
            .map(|r| r.text())
            .filter(|t| !t.is_empty())
            .collect()
    }

    #[test]
    fn replayed_and_out_of_order_events() {
        let mut t = Transcript::default();
        assert!(t.push(ev(2, "assistant", json!({"text":"two"}))));
        assert!(t.push(ev(1, "user_prompt", json!({"prompt":"one"}))));
        assert!(!t.push(ev(2, "assistant", json!({"text":"two"}))));
        assert_eq!(texts(&t, false), ["▌ You", "▌ one", "two"]);
    }

    #[test]
    fn groups_tools_and_pairs_results() {
        let mut t = Transcript::default();
        t.push(ev(1, "tool_use", json!({"text":"looking","tools":[{"id":"a","name":"Bash","input":{"command":"ls","description":"List"}}]})));
        t.push(ev(2, "tool_result", json!({"results":[{"tool_use_id":"a","content":[{"type":"text","text":"\u{1b}[31mf1\nf2"}]}]})));
        t.push(ev(
            3,
            "tool_use",
            json!({"tools":[{"id":"b","name":"Read","input":{"file_path":"/x"}}]}),
        ));
        assert_eq!(texts(&t, false), ["looking", "✓ Bash List", "… Read /x"]);
        assert_eq!(
            texts(&t, true),
            [
                "looking",
                "✓ Bash List",
                "  │ $ ls",
                "  │ f1",
                "  │ f2",
                "… Read /x"
            ]
        );
    }

    #[test]
    fn joins_deltas() {
        let mut t = Transcript::default();
        for (i, d) in ["He", "llo"].iter().enumerate() {
            t.push(ev(i as i64, "assistant_delta", json!({"text": d})));
        }
        assert_eq!(texts(&t, false), ["Hello"]);
    }
}
