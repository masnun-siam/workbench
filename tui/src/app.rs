//! State and key handling. Pure: `App` turns keys and results into `Cmd`s and never does I/O,
//! so every flow is testable without a terminal or a daemon.
use std::collections::{HashMap, HashSet};

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use reqwest::Method;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use crate::{
    api::{ApiError, enc},
    model::*,
    text::{self, Row},
    transcript::Transcript,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum View {
    Inbox,
    Runs,
    Terms,
    Prs,
    Notes,
    Tasks,
    Ask,
}

pub const TABS: [(View, &str); 6] = [
    (View::Inbox, "Inbox"),
    (View::Runs, "Runs"),
    (View::Prs, "PRs"),
    (View::Notes, "Notes"),
    (View::Tasks, "Tasks"),
    (View::Ask, "Ask"),
];
pub const PR_SECTIONS: [&str; 4] = ["Overview", "Checks", "Comments", "Diff"];
/// First column of a file header in the diff; diff lines never start with it.
pub const FILE_MARK: &str = "▌";

/// Something to fetch; `path` is where from.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Load {
    Runs,
    Run(String),
    Projects,
    Agents,
    Sessions,
    Attention,
    Confirmations,
    Prs(String),
    Pr(PrId),
    Notes,
    Tasks,
    Task(String),
    Chats,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct PrId {
    pub project: String,
    pub repo: String,
    pub number: i64,
}

impl PrId {
    fn path(&self, action: &str) -> String {
        format!(
            "/api/projects/{}/prs/{}{action}",
            enc(&self.project),
            self.number
        )
    }
    fn name(&self) -> String {
        format!("{}#{}", self.repo, self.number)
    }
}

impl Load {
    pub fn path(&self) -> String {
        match self {
            Load::Runs => "/api/runs?limit=100".into(),
            Load::Run(id) => format!("/api/runs/{}", enc(id)),
            Load::Projects => "/api/projects".into(),
            Load::Agents => "/api/agents".into(),
            Load::Sessions => "/api/pty/sessions".into(),
            Load::Attention => "/api/attention".into(),
            Load::Confirmations => "/api/mcp/confirmations?status=pending".into(),
            Load::Prs(p) => format!("/api/projects/{}/prs", enc(p)),
            Load::Pr(id) if id.repo.is_empty() => id.path(""),
            Load::Pr(id) => id.path(&format!("?repo={}", enc(&id.repo))),
            Load::Notes => "/api/quick-notes?limit=500".into(),
            Load::Tasks => "/api/tsk/tasks".into(),
            Load::Task(id) => format!("/api/tsk/tasks/{}", enc(id)),
            Load::Chats => "/api/frontdoor/chats?limit=50".into(),
        }
    }
    /// Refetched by the timer, so a failure is shown as the connection state, not as a notice.
    fn polled(&self) -> bool {
        matches!(
            self,
            Load::Runs
                | Load::Run(_)
                | Load::Sessions
                | Load::Attention
                | Load::Confirmations
                | Load::Chats
        )
    }
}

/// What a successful write leads to.
#[derive(Debug, Clone, PartialEq)]
pub enum Then {
    Nothing,
    AttachRun,
    AttachSession,
    OpenRun,
    OpenChat,
    Answered,
}

/// One write. It is sent once and never retried on its own.
#[derive(Debug, Clone, PartialEq)]
pub struct Send {
    pub label: String,
    pub method: Method,
    pub path: String,
    pub body: Option<Value>,
    pub then: Then,
    pub reload: Vec<Load>,
    /// Draft key and text, to give back if this fails.
    pub draft: Option<(String, String)>,
    /// Run id and question key that must still be open right before sending.
    pub guard: Option<(String, String)>,
}

impl Send {
    fn post(label: impl Into<String>, path: String, body: Value) -> Self {
        Self {
            label: label.into(),
            method: Method::POST,
            path,
            body: Some(body),
            then: Then::Nothing,
            reload: vec![],
            draft: None,
            guard: None,
        }
    }
    fn then(mut self, t: Then) -> Self {
        self.then = t;
        self
    }
    fn reload(mut self, l: &[Load]) -> Self {
        self.reload = l.to_vec();
        self
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Cmd {
    Get(Load),
    Send(Send),
    /// Stream this run's events (None: stop).
    Follow(Option<String>),
    Attach(String),
    Edit(Note),
    Quit,
}

#[derive(Debug)]
pub enum Msg {
    Key(KeyEvent),
    Paste(String),
    Got(Load, Result<Value, ApiError>),
    Sent(Send, Result<Value, ApiError>),
    Stream(String, Value),
    /// Back from a terminal or the editor, with something to say.
    Back(Option<(String, bool)>),
    Poll,
    Minute,
    Resize,
}

/// What a composer's text is for; also the key its draft is kept under.
#[derive(Debug, Clone, PartialEq)]
pub enum Purpose {
    Filter,
    Reply(String),
    Custom(String, String),
    NewRun(String, String),
    NewChat(String),
    ChatReply(String),
    NewNote,
    AppendNote(String),
    Review(PrId, &'static str),
    Comment(PrId),
    NewTask,
    TaskReply(String),
    Block(String),
}

#[derive(Debug, Clone)]
pub struct Input {
    pub title: String,
    pub text: String,
    /// Byte offset, always on a character boundary.
    pub cur: usize,
    pub purpose: Purpose,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Pick {
    Act(char),
    PrProject(String),
    RunProject(String),
    RunEngine(String, String),
    ShellIn(String),
    ChatEngine(String),
    Snooze(String, i64),
    Status(String, &'static str),
    Step(String, String),
    Merge(&'static str),
}

#[derive(Debug, Clone)]
pub struct Picker {
    pub title: String,
    pub items: Vec<(String, Pick)>,
    pub sel: usize,
    pub query: String,
}

impl Picker {
    /// Long lists filter as you type; short ones take j/k and a number.
    pub fn typing(&self) -> bool {
        self.items.len() > 9
    }
    pub fn shown(&self) -> Vec<&(String, Pick)> {
        let q = self.query.to_lowercase();
        self.items
            .iter()
            .filter(|(l, _)| l.to_lowercase().contains(&q))
            .collect()
    }
}

#[derive(Debug, Clone)]
pub struct Confirm {
    pub title: String,
    pub text: String,
    pub send: Send,
    pub scroll: usize,
    /// Something is destroyed by it: drawn in red.
    pub danger: bool,
}

#[derive(Debug, Clone)]
pub struct Answer {
    pub run: String,
    pub q: Question,
    pub sel: usize,
    pub picked: Vec<usize>,
}

impl Answer {
    /// A tool permission is allow or deny; free text makes no sense there.
    pub fn custom_ok(&self) -> bool {
        !matches!(
            self.q.source.as_str(),
            "claude_permission" | "qwen_approval"
        )
    }
}

#[derive(Debug, Clone)]
pub enum Overlay {
    Help(usize),
    Picker(Picker),
    Input(Input),
    Confirm(Confirm),
    Answer(Answer),
}

pub struct Entry {
    pub key: String,
    pub mark: (&'static str, ratatui::style::Color),
    pub title: String,
    /// Shown at the right edge: an age, a due date or a state.
    pub right: String,
    /// Not shown, but the filter finds it.
    pub sub: String,
}

#[derive(Default)]
pub struct Opened {
    pub id: String,
    pub log: Transcript,
}

pub struct App {
    pub view: View,
    /// The detail pane has the focus (on a narrow screen: is the one shown).
    pub detail: bool,
    pub overlay: Option<Overlay>,
    pub notice: Option<(String, bool)>,
    /// Why polling fails, if it does; shown until it works again.
    pub trouble: Option<String>,
    pub runs: Vec<Run>,
    pub chats: Vec<Run>,
    pub projects: Vec<Project>,
    pub agents: Vec<Agent>,
    pub sessions: Vec<Session>,
    pub attention: Vec<Attention>,
    pub confirmations: Vec<Confirmation>,
    pub prs: Vec<Pr>,
    pub pr_project: String,
    pub pr_open: Option<PrId>,
    pub pr: Option<PrDetail>,
    pub pr_section: usize,
    pub notes: Vec<Note>,
    pub tasks: Vec<Task>,
    pub run_open: Opened,
    pub chat_open: Opened,
    pub outputs: bool,
    pub loaded: HashSet<Load>,
    pub loading: HashSet<Load>,
    sel: HashMap<View, String>,
    pub filter: HashMap<View, String>,
    drafts: HashMap<String, String>,
    sending: HashSet<String>,
    following: Option<String>,
    /// Bumped whenever what is shown may have changed; keys the detail cache.
    pub rev: u64,
    pub scroll: usize,
    /// Stick to the end as the transcript grows.
    pub follow: bool,
    /// Set by the last draw: detail rows and the height they are shown in.
    pub page: Vec<Row>,
    pub page_key: (String, usize, u64),
    pub page_h: usize,
}

impl App {
    pub fn new() -> Self {
        Self {
            view: View::Inbox,
            detail: false,
            overlay: None,
            notice: None,
            trouble: None,
            runs: vec![],
            chats: vec![],
            projects: vec![],
            agents: vec![],
            sessions: vec![],
            attention: vec![],
            confirmations: vec![],
            prs: vec![],
            pr_project: String::new(),
            pr_open: None,
            pr: None,
            pr_section: 0,
            notes: vec![],
            tasks: vec![],
            run_open: Opened::default(),
            chat_open: Opened::default(),
            outputs: false,
            loaded: HashSet::new(),
            loading: HashSet::new(),
            sel: HashMap::new(),
            filter: HashMap::new(),
            drafts: HashMap::new(),
            sending: HashSet::new(),
            following: None,
            rev: 0,
            scroll: 0,
            follow: false,
            page: vec![],
            page_key: Default::default(),
            page_h: 1,
        }
    }

    pub fn start(&mut self) -> Vec<Cmd> {
        let mut out = vec![];
        for l in [
            Load::Attention,
            Load::Confirmations,
            Load::Runs,
            Load::Projects,
            Load::Agents,
            // Once, so that every panel has something to show.
            Load::Notes,
            Load::Tasks,
            Load::Chats,
        ] {
            self.get(l, &mut out);
        }
        out
    }

    // --- updates ---

    /// Applies a message. Returns what to do and whether the screen may have changed.
    pub fn update(&mut self, msg: Msg) -> (Vec<Cmd>, bool) {
        let mut out = vec![];
        let mut dirty = true;
        match msg {
            Msg::Key(k) => {
                self.notice = None;
                self.key(k, &mut out);
                self.rev += 1;
            }
            Msg::Paste(t) => {
                if let Some(Overlay::Input(i)) = &mut self.overlay {
                    i.insert(&text::clean(&t.replace("\r\n", "\n").replace('\r', "\n")));
                }
                self.sync_filter();
                self.rev += 1;
            }
            Msg::Poll => {
                self.poll(&mut out);
                dirty = false;
            }
            Msg::Minute => self.rev += 1,
            Msg::Resize => {}
            Msg::Back(note) => {
                self.notice = note;
                self.get(Load::Runs, &mut out);
                if self.view == View::Terms {
                    self.get(Load::Sessions, &mut out);
                }
                if self.view == View::Notes {
                    self.get(Load::Notes, &mut out);
                }
                self.rev += 1;
            }
            Msg::Got(load, res) => {
                self.loading.remove(&load);
                dirty = self.got(load, res, &mut out);
                self.rev += dirty as u64;
            }
            Msg::Sent(send, res) => {
                self.sent(send, res, &mut out);
                self.rev += 1;
            }
            Msg::Stream(id, v) => {
                dirty = self.stream(&id, v, &mut out);
                self.rev += dirty as u64;
            }
        }
        let want = match self.view {
            View::Runs => &self.run_open.id,
            View::Ask => &self.chat_open.id,
            _ => "",
        };
        let want = Some(want.to_string()).filter(|w| !w.is_empty());
        if want != self.following {
            self.following = want.clone();
            out.push(Cmd::Follow(want));
        }
        (out, dirty)
    }

    fn get(&mut self, load: Load, out: &mut Vec<Cmd>) {
        if self.loading.insert(load.clone()) {
            out.push(Cmd::Get(load));
        }
    }

    fn poll(&mut self, out: &mut Vec<Cmd>) {
        for l in [Load::Attention, Load::Confirmations, Load::Runs] {
            self.get(l, out);
        }
        match self.view {
            View::Terms => self.get(Load::Sessions, out),
            View::Ask => self.get(Load::Chats, out),
            _ => {}
        }
        // Lists that never arrived (the daemon was down) are asked for again.
        for l in [Load::Projects, Load::Agents] {
            if !self.loaded.contains(&l) {
                self.get(l, out);
            }
        }
    }

    fn got(&mut self, load: Load, res: Result<Value, ApiError>, out: &mut Vec<Cmd>) -> bool {
        fn set<T: DeserializeOwned + PartialEq>(slot: &mut T, v: Value) -> Result<bool, String> {
            let new: T =
                serde_json::from_value(v).map_err(|e| format!("unexpected answer: {e}"))?;
            let changed = *slot != new;
            *slot = new;
            Ok(changed)
        }
        let v = match res {
            Ok(v) => v,
            Err(e) => {
                // A list loaded ahead of its first visit; the visit asks again and reports.
                let ahead = [View::Prs, View::Notes, View::Tasks, View::Ask]
                    .iter()
                    .any(|v| *v != self.view && self.load_of(*v) == load);
                if ahead && e != ApiError::Offline {
                    return true;
                }
                if load.polled() || e == ApiError::Offline {
                    // A run that is gone is no connection problem.
                    if matches!((&load, &e), (Load::Run(_), ApiError::Status(..))) {
                        return false;
                    }
                    let t = Some(e.to_string());
                    let changed = self.trouble != t;
                    self.trouble = t;
                    return changed;
                }
                self.notice = Some((e.to_string(), true));
                return true;
            }
        };
        let had_trouble = load.polled() && self.trouble.take().is_some();
        let first = self.loaded.insert(load.clone());
        let changed = match load {
            Load::Runs => {
                let mut new = vec![];
                set(&mut new, v).map(|_| {
                    let open = self.runs.iter().find(|r| r.id == self.run_open.id).cloned();
                    if let Some(r) = open.filter(|r| !new.iter().any(|n: &Run| n.id == r.id)) {
                        new.push(r);
                    }
                    self.set_runs(new)
                })
            }
            Load::Run(id) => {
                let mut r = Run::default();
                set(&mut r, v).map(|_| {
                    if r.mode == "frontdoor" {
                        let Some(c) = self.chats.iter_mut().find(|c| c.id == id) else {
                            return false;
                        };
                        let changed = *c != r;
                        *c = r;
                        return changed;
                    }
                    let mut new = self.runs.clone();
                    match new.iter_mut().find(|x| x.id == id) {
                        Some(x) => *x = r,
                        None => new.push(r),
                    }
                    self.set_runs(new)
                })
            }
            Load::Projects => set(&mut self.projects, v),
            Load::Agents => set(&mut self.agents, v),
            Load::Sessions => set(&mut self.sessions, v),
            Load::Attention => {
                let mut s = AttentionSnapshot::default();
                set(&mut s, v).map(|_| {
                    // Confirmations are listed from their own endpoint, with their arguments.
                    s.items.retain(|i| i.kind != "mcp_confirmation");
                    let changed = self.attention != s.items;
                    self.attention = s.items;
                    changed
                })
            }
            Load::Confirmations => set(&mut self.confirmations, v),
            Load::Prs(p) if p == self.pr_project => set(&mut self.prs, v),
            Load::Pr(id) if Some(&id) == self.pr_open.as_ref() => {
                let mut d = PrDetail::default();
                set(&mut d, v).map(|_| {
                    if let Some(open) = &mut self.pr_open
                        && open.repo.is_empty()
                    {
                        open.repo = d.github_repo.clone();
                    }
                    self.pr = Some(d);
                    true
                })
            }
            Load::Prs(_) | Load::Pr(_) => Ok(false),
            Load::Notes => set(&mut self.notes, v),
            Load::Tasks => set(&mut self.tasks, v),
            Load::Task(id) => {
                let mut t = Task::default();
                set(&mut t, v).map(|_| match self.tasks.iter_mut().find(|x| x.id == id) {
                    Some(x) => {
                        let changed = *x != t;
                        *x = t;
                        changed
                    }
                    None => {
                        self.tasks.push(t);
                        true
                    }
                })
            }
            Load::Chats => set(&mut self.chats, v),
        };
        let changed = changed.unwrap_or_else(|e| {
            self.notice = Some((e, true));
            true
        });
        let known = [Load::Projects, Load::Runs]
            .iter()
            .all(|l| self.loaded.contains(l));
        if self.pr_project.is_empty() && (known || self.view == View::Prs) {
            self.enter_prs(out);
        }
        if had_trouble {
            // What was asked for while the daemon was away.
            for v in [View::Prs, View::Notes, View::Tasks, View::Ask] {
                let l = self.load_of(v);
                if !self.loaded.contains(&l) && l != Load::Prs(String::new()) {
                    self.get(l, out);
                }
            }
        }
        changed || had_trouble || first
    }

    fn set_runs(&mut self, mut new: Vec<Run>) -> bool {
        new.sort_by_key(|r| {
            if r.pinned != 0 {
                r.rank().min(2)
            } else {
                r.rank()
            }
        });
        if self.runs == new {
            return false;
        }
        self.runs = new;
        if let Some(Overlay::Answer(a)) = &self.overlay {
            let now = self
                .runs
                .iter()
                .find(|r| r.id == a.run)
                .and_then(Run::question);
            if now.is_none_or(|q| q.key() != a.q.key()) {
                self.overlay = None;
                self.notice = Some(("That question is no longer open".into(), false));
            }
        }
        true
    }

    fn stream(&mut self, id: &str, v: Value, out: &mut Vec<Cmd>) -> bool {
        let Ok(item) = serde_json::from_value::<StreamItem>(v) else {
            return false;
        };
        if item.kind != "event" {
            // The run itself is the one truth about its status and question.
            self.get(Load::Run(id.to_string()), out);
        }
        let Some(ev) = item.event else { return false };
        for o in [&mut self.run_open, &mut self.chat_open] {
            if o.id == id {
                return o.log.push(ev);
            }
        }
        false
    }

    fn send(&mut self, mut send: Send, out: &mut Vec<Cmd>) {
        if !self.sending.insert(send.label.clone()) {
            self.notice = Some((format!("Still waiting: {}", send.label), false));
            return;
        }
        // On its way: the next composer starts empty.
        if let Some((key, text)) = &mut send.draft {
            *text = self.drafts.remove(key).unwrap_or_default();
        }
        self.notice = Some((format!("{}…", send.label), false));
        out.push(Cmd::Send(send));
    }

    fn sent(&mut self, send: Send, res: Result<Value, ApiError>, out: &mut Vec<Cmd>) {
        self.sending.remove(&send.label);
        // Whatever happened, show what is true now.
        for l in &send.reload {
            self.loading.remove(l);
            self.get(l.clone(), out);
        }
        let v = match res {
            Ok(v) => v,
            Err(e) => {
                let kept = if let Some((key, text)) = send.draft {
                    self.give_back(key, text);
                    " (text kept)"
                } else {
                    ""
                };
                self.notice = Some((format!("{}: {e}{kept}", send.label), true));
                return;
            }
        };
        self.notice = Some((format!("{}: done", send.label), false));
        let s = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        // Never pull the screen away from something being written.
        let free = self.overlay.is_none();
        match send.then {
            Then::Nothing => {
                // An approval can carry a failed result inside a 200.
                if let Some(e) = v.pointer("/result/error").and_then(Value::as_str) {
                    self.notice =
                        Some((format!("{}: failed: {}", send.label, text::line(e)), true));
                }
                if let Some(e) = v.pointer("/reply_errors/0").and_then(Value::as_str) {
                    self.notice = Some((text::line(e), true));
                }
            }
            Then::AttachRun | Then::AttachSession => {
                let key = if send.then == Then::AttachRun {
                    "pty_session_id"
                } else {
                    "id"
                };
                if free {
                    self.attach(s(&v, key), s(&v, "backend"), out);
                } else {
                    self.notice = Some(("The terminal is ready".into(), false));
                }
            }
            Then::OpenRun if free => self.open_run(s(&v, "id"), out),
            Then::OpenChat if free => {
                if let Some(Ok(c)) = v
                    .get("chat")
                    .map(|c| serde_json::from_value::<Run>(c.clone()))
                {
                    let id = c.id.clone();
                    if !self.chats.iter().any(|x| x.id == id) {
                        self.chats.insert(0, c);
                    }
                    self.open_chat(id);
                }
            }
            Then::OpenRun | Then::OpenChat => {}
            Then::Answered => {
                if let Ok(r) = serde_json::from_value::<Run>(v) {
                    let (id, q) = (r.id.clone(), r.question());
                    let mut runs = self.runs.clone();
                    if let Some(x) = runs.iter_mut().find(|x| x.id == id) {
                        *x = r;
                    }
                    self.set_runs(runs);
                    // The next question of the same call.
                    if let Some(q) = q.filter(|_| free) {
                        self.overlay = Some(Overlay::Answer(Answer {
                            run: id,
                            q,
                            sel: 0,
                            picked: vec![],
                        }));
                    }
                }
            }
        }
    }

    /// Returns unsent text to its composer, in front of anything written since.
    fn give_back(&mut self, key: String, text: String) {
        if let Some(Overlay::Input(i)) = &mut self.overlay
            && i.draft_key() == key
        {
            let sep = if i.text.is_empty() { "" } else { "\n" };
            i.cur += text.len() + sep.len();
            i.text.insert_str(0, &format!("{text}{sep}"));
            return;
        }
        let newer = self
            .drafts
            .remove(&key)
            .map(|d| format!("\n{d}"))
            .unwrap_or_default();
        self.drafts.insert(key, text + &newer);
    }

    fn attach(&mut self, id: String, backend: String, out: &mut Vec<Cmd>) {
        // Daemon-owned fallback terminals have a UUID, hc ones an address such as `t7` or `box/t7`.
        let local = backend == "local" || (id.len() == 36 && id.matches('-').count() == 4);
        if id.is_empty() || id.starts_with('-') || local {
            self.notice = Some((
                "This terminal can only be opened in the web UI".into(),
                true,
            ));
        } else {
            self.notice = None;
            out.push(Cmd::Attach(id));
        }
    }

    // --- lists ---

    pub fn project_name(&self, id: &str) -> &str {
        self.projects
            .iter()
            .find(|p| p.id == id)
            .map_or("", |p| &p.name)
    }

    pub fn list_load(&self) -> Load {
        self.load_of(self.view)
    }

    pub fn load_of(&self, view: View) -> Load {
        match view {
            View::Inbox => Load::Attention,
            View::Runs => Load::Runs,
            View::Terms => Load::Sessions,
            View::Prs => Load::Prs(self.pr_project.clone()),
            View::Notes => Load::Notes,
            View::Tasks => Load::Tasks,
            View::Ask => Load::Chats,
        }
    }

    pub fn entries(&self) -> Vec<Entry> {
        self.entries_of(self.view)
    }

    pub fn entries_of(&self, view: View) -> Vec<Entry> {
        use ratatui::style::Color::*;
        let join = |parts: &[&str]| {
            parts
                .iter()
                .map(|p| text::line(p))
                .filter(|p| !p.is_empty())
                .collect::<Vec<_>>()
                .join(" · ")
        };
        let all: Vec<Entry> = match view {
            View::Inbox => {
                let c = self.confirmations.iter().map(|c| Entry {
                    key: format!("c:{}", c.token),
                    mark: ("!", Magenta),
                    title: text::line(&c.summary),
                    right: age(&c.created_at),
                    sub: join(&["approve?", &c.tool]),
                });
                let rank = |s: &str| {
                    ["urgent", "warning"]
                        .iter()
                        .position(|x| *x == s)
                        .unwrap_or(2)
                };
                let mut items: Vec<&Attention> = self.attention.iter().collect();
                items.sort_by_key(|i| rank(&i.severity));
                let a = items.into_iter().map(|i| Entry {
                    key: format!("a:{}", i.key),
                    mark: [("●", Red), ("●", Yellow), ("·", DarkGray)][rank(&i.severity)],
                    title: text::line(&i.title),
                    right: age(&i.timestamp),
                    sub: join(&[&i.subtitle, &i.project_name]),
                });
                c.chain(a).collect()
            }
            View::Runs => self
                .runs
                .iter()
                .map(|r| Entry {
                    key: r.id.clone(),
                    mark: r.mark(),
                    title: format!(
                        "{}{}",
                        if r.pinned != 0 { "* " } else { "" },
                        text::line(&r.title)
                    ),
                    right: age(&r.created_at),
                    sub: join(&[
                        r.label(),
                        &r.engine,
                        self.project_name(&r.project_id),
                        &r.host_name,
                    ]),
                })
                .collect(),
            View::Ask => self
                .chats
                .iter()
                .map(|r| Entry {
                    key: r.id.clone(),
                    mark: r.mark(),
                    title: text::line(&r.title),
                    right: age(&r.created_at),
                    sub: join(&[r.label(), &r.engine]),
                })
                .collect(),
            View::Terms => self
                .sessions
                .iter()
                .map(|s| Entry {
                    key: s.id.clone(),
                    mark: if s.status == "blocked" {
                        ("?", Yellow)
                    } else {
                        ("$", Green)
                    },
                    title: join(&[
                        &s.id,
                        if s.name.is_empty() {
                            &s.command
                        } else {
                            &s.name
                        },
                    ]),
                    right: text::line(if s.status.is_empty() {
                        &s.state
                    } else {
                        &s.status
                    }),
                    sub: join(&[&s.command, &s.state, &s.status, &s.role, &s.cwd]),
                })
                .collect(),
            View::Prs => self
                .prs
                .iter()
                .map(|p| {
                    let (ok, bad, wait) = p.ci();
                    Entry {
                        key: format!("{}#{}", p.github_repo, p.number),
                        mark: match () {
                            _ if bad > 0 => ("✗", Red),
                            _ if wait > 0 => ("…", Yellow),
                            _ if ok > 0 => ("✓", Green),
                            _ => ("·", DarkGray),
                        },
                        title: format!("#{} {}", p.number, text::line(&p.title)),
                        right: age(&p.updated_at),
                        sub: join(&[
                            if p.draft { "draft" } else { "" },
                            &p.review.to_lowercase().replace('_', " "),
                            &p.author.login,
                            &p.ci_text(),
                        ]),
                    }
                })
                .collect(),
            View::Notes => self
                .notes
                .iter()
                .map(|n| Entry {
                    key: n.id.clone(),
                    mark: if n.pinned {
                        ("*", Yellow)
                    } else {
                        ("·", DarkGray)
                    },
                    title: text::line(if n.title.trim().is_empty() {
                        n.body.lines().next().unwrap_or("")
                    } else {
                        &n.title
                    }),
                    right: age(&n.updated_at),
                    sub: join(&[&n.tags.join(" ")]),
                })
                .collect(),
            View::Tasks => self
                .tasks
                .iter()
                .map(|t| Entry {
                    key: t.id.clone(),
                    mark: match t.status.as_str() {
                        "blocked" => ("?", Yellow),
                        "review" => ("!", Magenta),
                        "started" => ("●", Green),
                        "done" => ("✓", DarkGray),
                        _ => ("○", Cyan),
                    },
                    title: format!("#{} {}", t.number, text::line(&t.title)),
                    right: text::line(&t.due),
                    sub: join(&[&t.status, &t.project, &t.thread, &t.assignee, &t.due]),
                })
                .collect(),
        };
        let q = self
            .filter
            .get(&view)
            .map(|f| f.to_lowercase())
            .unwrap_or_default();
        if q.is_empty() {
            return all;
        }
        let in_body = |key: &str| {
            view == View::Notes
                && self
                    .notes
                    .iter()
                    .any(|n| n.id == key && n.body.to_lowercase().contains(&q))
        };
        all.into_iter()
            .filter(|e| {
                format!("{} {}", e.title, e.sub).to_lowercase().contains(&q) || in_body(&e.key)
            })
            .collect()
    }

    /// Index of the selected entry. The selection follows the item, not its position.
    pub fn index(&self, entries: &[Entry]) -> usize {
        let key = self.sel.get(&self.view);
        entries
            .iter()
            .position(|e| Some(&e.key) == key)
            .unwrap_or(0)
    }

    pub fn selected(&self) -> String {
        let e = self.entries();
        e.get(self.index(&e))
            .map(|e| e.key.clone())
            .unwrap_or_default()
    }

    fn step(&mut self, by: isize) {
        if self.detail {
            let max = self.page.len().saturating_sub(self.page_h);
            self.scroll = self.scroll.min(max).saturating_add_signed(by).min(max);
            self.follow = self.follows() && self.scroll == max;
            return;
        }
        let e = self.entries();
        if !e.is_empty() {
            let i = self.index(&e).saturating_add_signed(by).min(e.len() - 1);
            self.sel.insert(self.view, e[i].key.clone());
        }
    }

    pub fn follows(&self) -> bool {
        matches!(self.view, View::Runs | View::Ask) && self.preview().is_none()
    }

    /// The selected item, when it is not the one that is open: the detail pane then sums it up
    /// from the list, because fetching a transcript on every `j` is too much for a slow link.
    pub fn preview(&self) -> Option<String> {
        let open = match self.view {
            View::Runs => self.run_open.id.clone(),
            View::Ask => self.chat_open.id.clone(),
            View::Prs => self.pr_open.as_ref().map(PrId::name).unwrap_or_default(),
            _ => return None,
        };
        Some(self.selected()).filter(|s| !self.detail && !s.is_empty() && *s != open)
    }

    /// Which item the detail pane shows; empty for none.
    pub fn detail_key(&self) -> String {
        if let Some(p) = self.preview() {
            return format!("preview/{p}");
        }
        match self.view {
            View::Runs => self.run_open.id.clone(),
            View::Ask => self.chat_open.id.clone(),
            View::Prs => self
                .pr_open
                .as_ref()
                .map(|p| format!("{}/{}", p.name(), self.pr_section))
                .unwrap_or_default(),
            _ => self.selected(),
        }
    }

    /// The item keys act on: what the focused pane shows.
    fn target(&self) -> String {
        match self.view {
            View::Runs if self.detail => self.run_open.id.clone(),
            View::Ask if self.detail => self.chat_open.id.clone(),
            _ => self.selected(),
        }
    }

    pub fn target_run(&self) -> Option<&Run> {
        let t = self.target();
        self.runs.iter().find(|r| r.id == t)
    }
    fn confirmation(&self) -> Option<&Confirmation> {
        let t = self.target();
        match self.view {
            View::Inbox => self
                .confirmations
                .iter()
                .find(|c| t == format!("c:{}", c.token)),
            View::Ask => self
                .confirmations
                .iter()
                .find(|c| c.chat_id == t && !t.is_empty()),
            _ => None,
        }
    }
    pub fn note(&self) -> Option<&Note> {
        let t = self.target();
        self.notes.iter().find(|n| n.id == t)
    }
    pub fn task(&self) -> Option<&Task> {
        let t = self.target();
        self.tasks.iter().find(|n| n.id == t)
    }
    pub fn attention_item(&self) -> Option<&Attention> {
        let t = self.target();
        self.attention.iter().find(|i| t == format!("a:{}", i.key))
    }
    pub fn confirmation_item(&self) -> Option<&Confirmation> {
        self.confirmation()
    }

    // --- navigation ---

    pub fn go(&mut self, view: View, out: &mut Vec<Cmd>) {
        self.view = view;
        self.detail = false;
        match view {
            View::Inbox | View::Runs => self.poll(out),
            View::Prs => self.enter_prs(out),
            _ => {
                let l = self.list_load();
                self.get(l, out);
            }
        }
    }

    fn enter_prs(&mut self, out: &mut Vec<Cmd>) {
        if self.pr_project.is_empty() {
            // The project worked on most recently is the likeliest one.
            let ok = |id: &str| self.projects.iter().any(|p| p.id == id && p.has_github());
            let recent = self
                .runs
                .iter()
                .filter(|r| ok(&r.project_id))
                .max_by_key(|r| r.created_at.clone());
            let any = self.projects.iter().find(|p| p.has_github());
            match recent
                .map(|r| r.project_id.clone())
                .or(any.map(|p| p.id.clone()))
            {
                Some(p) => self.pr_project = p,
                None => return,
            }
        }
        let l = Load::Prs(self.pr_project.clone());
        if !self.loaded.contains(&l) {
            self.get(l, out);
        }
    }

    fn open_run(&mut self, id: String, out: &mut Vec<Cmd>) {
        if id.is_empty() {
            return;
        }
        self.view = View::Runs;
        self.detail = true;
        self.filter.remove(&View::Runs);
        self.sel.insert(View::Runs, id.clone());
        if self.run_open.id != id {
            self.run_open = Opened {
                id: id.clone(),
                log: Transcript::default(),
            };
        }
        self.get(Load::Run(id), out);
    }

    fn open_chat(&mut self, id: String) {
        self.view = View::Ask;
        self.detail = true;
        self.filter.remove(&View::Ask);
        self.sel.insert(View::Ask, id.clone());
        if self.chat_open.id != id {
            self.chat_open = Opened {
                id,
                log: Transcript::default(),
            };
        }
    }

    fn open_pr(&mut self, id: PrId, out: &mut Vec<Cmd>) {
        self.view = View::Prs;
        self.detail = true;
        if self.pr_open.as_ref() != Some(&id) {
            self.pr = None;
            self.pr_section = 0;
        }
        if self.pr_project != id.project {
            self.pr_project = id.project.clone();
            self.prs.clear();
            self.get(Load::Prs(id.project.clone()), out);
        }
        self.sel.insert(View::Prs, id.name());
        self.pr_open = Some(id.clone());
        self.get(Load::Pr(id), out);
    }

    fn open(&mut self, out: &mut Vec<Cmd>) {
        let key = self.selected();
        if key.is_empty() {
            return;
        }
        match self.view {
            View::Runs => self.open_run(key, out),
            View::Ask => self.open_chat(key),
            View::Terms => self.act('o', out),
            View::Prs => {
                let Some(p) = self
                    .prs
                    .iter()
                    .find(|p| key == format!("{}#{}", p.github_repo, p.number))
                else {
                    return;
                };
                let id = PrId {
                    project: self.pr_project.clone(),
                    repo: p.github_repo.clone(),
                    number: p.number,
                };
                self.open_pr(id, out);
            }
            View::Tasks => {
                self.detail = true;
                self.get(Load::Task(key), out);
            }
            View::Inbox | View::Notes => self.detail = true,
        }
    }

    /// Opens what an inbox item is about.
    fn open_link(&mut self, out: &mut Vec<Cmd>) {
        let Some(i) = self.attention_item().cloned() else {
            return;
        };
        if !i.run_id.is_empty() {
            self.open_run(i.run_id, out);
        } else if i.pr_number > 0 && !i.project_id.is_empty() {
            self.open_pr(
                PrId {
                    project: i.project_id,
                    repo: repo_of_url(&i.pr_url),
                    number: i.pr_number,
                },
                out,
            );
        } else if !i.task_id.is_empty() {
            self.go(View::Tasks, out);
            self.filter.remove(&View::Tasks);
            self.sel.insert(View::Tasks, i.task_id.clone());
            self.detail = true;
            self.get(Load::Task(i.task_id), out);
        } else if !i.chat_id.is_empty() {
            self.get(Load::Chats, out);
            self.open_chat(i.chat_id);
        }
    }

    // --- actions ---

    /// The keys that do something here; also the footer, the Space menu and the help.
    pub fn actions(&self) -> Vec<(char, &'static str)> {
        let mut a = vec![];
        let approve = self.confirmation().is_some();
        if approve {
            a.extend([('y', "approve"), ('d', "deny")]);
        }
        match self.view {
            View::Inbox => {
                if let Some(i) = self.attention_item() {
                    if !i.run_id.is_empty()
                        || i.pr_number > 0
                        || !i.task_id.is_empty()
                        || !i.chat_id.is_empty()
                    {
                        a.push(('o', "open"));
                    }
                    a.extend([('d', "dismiss"), ('s', "snooze")]);
                }
            }
            View::Runs => {
                if let Some(r) = self.target_run() {
                    if r.rank() == 0 {
                        a.push(('a', "answer"));
                    }
                    a.extend([('r', "reply"), ('o', "terminal")]);
                    if self.detail {
                        a.push(('v', "tool output"));
                    }
                    a.push(('p', if r.pinned != 0 { "unpin" } else { "pin" }));
                    if r.rank() < 3 {
                        a.push(('x', "end run"));
                    }
                }
                a.extend([('n', "new run"), ('t', "terminals")]);
            }
            View::Terms => {
                if !self.sessions.is_empty() {
                    a.extend([('o', "attach"), ('x', "kill")]);
                }
                a.extend([('n', "new shell"), ('t', "runs")]);
            }
            View::Prs => {
                if self.detail && self.pr.is_some() {
                    a.extend([('l', "next section"), ('h', "previous section")]);
                    if self.pr_section == 3 {
                        a.extend([(']', "next file"), ('[', "previous file")]);
                    }
                    a.extend([
                        ('c', "comment"),
                        ('y', "approve"),
                        ('x', "request changes"),
                        ('e', "rerun failed CI"),
                        ('m', "merge"),
                    ]);
                }
                a.push(('p', "project"));
            }
            View::Notes => {
                a.push(('n', "new"));
                if self.note().is_some() {
                    a.extend([('a', "append"), ('e', "edit"), ('x', "trash")]);
                }
            }
            View::Tasks => {
                a.push(('n', "new"));
                if let Some(t) = self.task() {
                    a.extend([('s', "status"), ('r', "reply")]);
                    if !t.steps.is_empty() {
                        a.push(('i', "tick step"));
                    }
                }
            }
            View::Ask => {
                if let Some(c) = self.chat() {
                    a.push(('r', "reply"));
                    if c.status == "running" {
                        a.push(('x', "stop"));
                    }
                    if self.detail {
                        a.push(('v', "tool output"));
                    }
                }
                a.push(('n', "new chat"));
            }
        }
        a
    }

    pub fn chat(&self) -> Option<&Run> {
        let t = self.target();
        self.chats.iter().find(|r| r.id == t)
    }

    fn compose(&mut self, title: impl Into<String>, purpose: Purpose) {
        let text = match &purpose {
            Purpose::Filter => self.filter.get(&self.view).cloned().unwrap_or_default(),
            p => self
                .drafts
                .get(&format!("{p:?}"))
                .cloned()
                .unwrap_or_default(),
        };
        self.overlay = Some(Overlay::Input(Input {
            title: title.into(),
            cur: text.len(),
            text,
            purpose,
        }));
    }

    fn pick(&mut self, title: impl Into<String>, items: Vec<(String, Pick)>) {
        self.overlay = Some(Overlay::Picker(Picker {
            title: title.into(),
            items,
            sel: 0,
            query: String::new(),
        }));
    }

    fn confirm(&mut self, title: impl Into<String>, text: impl Into<String>, send: Send) {
        let danger = send.method == Method::DELETE || send.path.ends_with("/cancel");
        self.overlay = Some(Overlay::Confirm(Confirm {
            title: title.into(),
            text: text.into(),
            send,
            scroll: 0,
            danger,
        }));
    }

    fn pick_project(&mut self, title: &str, make: fn(String) -> Pick, only_github: bool) {
        let items = self
            .projects
            .iter()
            .filter(|p| !only_github || p.has_github())
            .map(|p| (text::line(&p.name), make(p.id.clone())))
            .collect();
        self.pick(title, items);
    }

    fn act(&mut self, c: char, out: &mut Vec<Cmd>) {
        if matches!(c, 'y' | 'd')
            && let Some(k) = self.confirmation().cloned()
        {
            let verb = if c == 'y' { "approve" } else { "deny" };
            let risk = k
                .risk_level
                .map(|r| format!("Risk: {r:.0} of 4\n"))
                .unwrap_or_default();
            let args = serde_json::to_string_pretty(&k.args).unwrap_or_default();
            let body = format!(
                "{}\n\nTool: {}\nAsked by: {}\n{risk}\n{args}",
                k.summary, k.tool, k.client
            );
            let send = Send::post(
                format!("{verb} {}", text::line(&k.tool)),
                format!("/api/mcp/confirmations/{}/{verb}", enc(&k.token)),
                json!({}),
            )
            .reload(&[Load::Confirmations, Load::Attention]);
            return self.confirm(
                if c == 'y' {
                    "Approve this action?"
                } else {
                    "Deny this action?"
                },
                body,
                send,
            );
        }
        match self.view {
            View::Inbox => self.act_inbox(c, out),
            View::Runs => self.act_run(c, out),
            View::Terms => self.act_term(c, out),
            View::Prs => self.act_pr(c),
            View::Notes => self.act_note(c, out),
            View::Tasks => self.act_task(c),
            View::Ask => self.act_ask(c, out),
        }
    }

    fn act_inbox(&mut self, c: char, out: &mut Vec<Cmd>) {
        let Some(i) = self.attention_item().cloned() else {
            return;
        };
        match c {
            'o' => self.open_link(out),
            'd' => self.send(
                Send::post(
                    "dismiss",
                    "/api/attention/dismiss".into(),
                    json!({ "key": i.key }),
                )
                .reload(&[Load::Attention]),
                out,
            ),
            's' => {
                let times = [
                    ("15 minutes", 15),
                    ("1 hour", 60),
                    ("4 hours", 240),
                    ("1 day", 1440),
                ];
                let items = times.map(|(l, m)| (l.to_string(), Pick::Snooze(i.key.clone(), m)));
                self.pick("Snooze for", items.into());
            }
            _ => {}
        }
    }

    fn act_run(&mut self, c: char, out: &mut Vec<Cmd>) {
        match c {
            'n' => return self.pick_project("New run in", Pick::RunProject, false),
            't' => return self.go(View::Terms, out),
            'v' => {
                self.outputs = !self.outputs;
                return;
            }
            _ => {}
        }
        let Some(r) = self.target_run().cloned() else {
            return;
        };
        let title = text::fit(&text::line(&r.title), 60);
        let path = |a: &str| format!("/api/runs/{}{a}", enc(&r.id));
        let reload = [Load::Runs, Load::Run(r.id.clone())];
        match c {
            'a' => match r.question() {
                Some(q) => {
                    self.overlay = Some(Overlay::Answer(Answer {
                        run: r.id,
                        q,
                        sel: 0,
                        picked: vec![],
                    }))
                }
                None => self.notice = Some(("No open question".into(), false)),
            },
            'r' => self.compose(format!("Reply to {title}"), Purpose::Reply(r.id)),
            'p' => {
                let mut s =
                    Send::post("pin", path(""), json!({ "pinned": r.pinned == 0 })).reload(&reload);
                s.method = Method::PATCH;
                self.send(s, out);
            }
            'o' => {
                let s = Send::post("open terminal", path("/open-terminal"), json!({}))
                    .then(Then::AttachRun)
                    .reload(&reload);
                if r.live() {
                    self.send(s, out);
                } else {
                    self.confirm(
                        "Resume this run in a terminal?",
                        format!("{title}\n\nIt has ended; this starts the agent again."),
                        s,
                    );
                }
            }
            'x' => {
                let s = Send::post("end run", path("/cancel"), json!({})).reload(&reload);
                self.confirm(
                    "End this run?",
                    format!("{title}\n{}\n\nIts terminal is killed.", r.label()),
                    s,
                );
            }
            _ => {}
        }
    }

    fn act_term(&mut self, c: char, out: &mut Vec<Cmd>) {
        match c {
            'n' => return self.pick_project("New shell in", Pick::ShellIn, false),
            't' => return self.go(View::Runs, out),
            _ => {}
        }
        let key = self.selected();
        let Some(s) = self.sessions.iter().find(|s| s.id == key).cloned() else {
            return;
        };
        match c {
            'o' => self.attach(s.id, s.backend, out),
            'x' => {
                let mut send = Send::post(
                    "kill terminal",
                    format!("/api/pty/sessions/{}", enc(&s.id)),
                    json!({}),
                )
                .reload(&[Load::Sessions, Load::Runs]);
                send.method = Method::DELETE;
                send.body = None;
                self.confirm(
                    "Kill this terminal?",
                    format!("{} {}\n{}\n{}", s.id, s.name, s.command, s.cwd),
                    send,
                );
            }
            _ => {}
        }
    }

    fn act_pr(&mut self, c: char) {
        if c == 'p' {
            return self.pick_project("PRs of", Pick::PrProject, true);
        }
        let (Some(id), Some(pr)) = (self.pr_open.clone(), self.pr.as_ref().map(|p| &p.detail))
        else {
            return;
        };
        let name = id.name();
        match c {
            'l' => self.pr_section = (self.pr_section + 1) % PR_SECTIONS.len(),
            'h' => self.pr_section = (self.pr_section + PR_SECTIONS.len() - 1) % PR_SECTIONS.len(),
            ']' => {
                let next = self
                    .page
                    .iter()
                    .skip(self.scroll + 1)
                    .position(|r| r.starts_with(FILE_MARK));
                if let Some(n) = next {
                    self.scroll += n + 1;
                }
            }
            '[' => {
                let n = self.scroll.min(self.page.len());
                self.scroll = self.page[..n]
                    .iter()
                    .rposition(|r| r.starts_with(FILE_MARK))
                    .unwrap_or(0);
            }
            'c' => self.compose(format!("Comment on {name}"), Purpose::Comment(id)),
            'y' => self.compose(
                format!("Approve {name} (text optional)"),
                Purpose::Review(id, "APPROVE"),
            ),
            'x' => self.compose(
                format!("Request changes on {name}"),
                Purpose::Review(id, "REQUEST_CHANGES"),
            ),
            'e' => {
                let text = format!("{name} {}\n{}", pr.title, pr.ci_text());
                let s = Send::post(
                    "rerun failed CI",
                    id.path("/rerun-failed"),
                    json!({ "repo": id.repo }),
                )
                .reload(&[Load::Pr(id)]);
                self.confirm("Rerun the failed checks?", text, s);
            }
            'm' => {
                if pr.head_sha.is_empty() || pr.state != "OPEN" {
                    self.notice = Some((
                        format!("{name} cannot be merged ({})", pr.state.to_lowercase()),
                        true,
                    ));
                    return;
                }
                let items = [
                    ("Squash and merge", "squash"),
                    ("Merge commit", "merge"),
                    ("Rebase and merge", "rebase"),
                ];
                self.pick(
                    format!("Merge {name}"),
                    items.map(|(l, m)| (l.into(), Pick::Merge(m))).into(),
                );
            }
            _ => {}
        }
    }

    fn merge(&mut self, method: &'static str) {
        let (Some(id), Some(pr)) = (self.pr_open.clone(), self.pr.as_ref().map(|p| &p.detail))
        else {
            return;
        };
        let mut text = format!(
            "{}\n{}\n\n{} into {}\nMethod: {method}\nChecks: {}\n",
            id.name(),
            pr.title,
            pr.head,
            pr.base,
            pr.ci_text()
        );
        text += &format!(
            "Review: {}\nState: {} {}\n",
            pr.review, pr.mergeable, pr.merge_state
        );
        text += &format!("Commit: {}", pr.head_sha.get(..10).unwrap_or(&pr.head_sha));
        if pr.draft {
            text += "\nThis is a draft.";
        }
        let body = json!({ "repo": id.repo, "method": method, "expected_head_sha": pr.head_sha, "delete_branch": false });
        let s = Send::post(format!("merge {}", id.name()), id.path("/merge"), body)
            .reload(&[Load::Prs(id.project.clone()), Load::Pr(id)]);
        self.confirm("Merge this pull request?", text, s);
    }

    fn act_note(&mut self, c: char, out: &mut Vec<Cmd>) {
        if c == 'n' {
            return self.compose("New note", Purpose::NewNote);
        }
        let Some(n) = self.note().cloned() else {
            return;
        };
        match c {
            'a' => self.compose("Append to note", Purpose::AppendNote(n.id)),
            'e' => out.push(Cmd::Edit(n)),
            'x' => {
                let s = Send::post(
                    "trash note",
                    format!("/api/quick-notes/{}/trash", enc(&n.id)),
                    json!({}),
                )
                .reload(&[Load::Notes]);
                let text = if n.title.trim().is_empty() {
                    text::fit(&text::line(&n.body), 200)
                } else {
                    n.title
                };
                self.confirm("Move this note to the trash?", text, s);
            }
            _ => {}
        }
    }

    fn act_task(&mut self, c: char) {
        if c == 'n' {
            return self.compose("New task", Purpose::NewTask);
        }
        let Some(t) = self.task().cloned() else {
            return;
        };
        match c {
            'r' => self.compose(format!("Reply on #{}", t.number), Purpose::TaskReply(t.id)),
            's' => {
                let items = ["open", "ready", "started", "blocked", "done"]
                    .iter()
                    .filter(|s| **s != t.status)
                    .map(|s| (s.to_string(), Pick::Status(t.id.clone(), s)))
                    .collect();
                self.pick(format!("Set #{} to", t.number), items);
            }
            'i' => {
                let items = t.steps.iter().map(|s| {
                    let mark = if s.done { "[x]" } else { "[ ]" };
                    (
                        format!("{mark} {}", text::line(&s.text)),
                        Pick::Step(t.id.clone(), s.short_id.clone()),
                    )
                });
                self.pick("Tick or untick", items.collect());
            }
            _ => {}
        }
    }

    fn act_ask(&mut self, c: char, out: &mut Vec<Cmd>) {
        match c {
            'n' => {
                let items = [("Hermes", "hermes"), ("Claude", "claude")];
                self.pick(
                    "Ask",
                    items
                        .map(|(l, e)| (l.into(), Pick::ChatEngine(e.into())))
                        .into(),
                );
            }
            'v' => self.outputs = !self.outputs,
            'r' | 'x' => {
                let Some(id) = self.chat().map(|c| c.id.clone()) else {
                    return;
                };
                if c == 'r' {
                    return self.compose("Message", Purpose::ChatReply(id));
                }
                let s = Send::post(
                    "stop answer",
                    format!("/api/frontdoor/chats/{}/cancel", enc(&id)),
                    json!({}),
                );
                self.send(s.reload(&[Load::Chats]), out);
            }
            _ => {}
        }
    }

    fn picked(&mut self, p: Pick, out: &mut Vec<Cmd>) {
        match p {
            Pick::Act(c) => self.act(c, out),
            Pick::PrProject(id) => {
                if id != self.pr_project {
                    self.prs.clear();
                    (self.pr, self.pr_open) = (None, None);
                }
                self.pr_project = id.clone();
                self.detail = false;
                self.get(Load::Prs(id), out);
            }
            Pick::RunProject(id) => {
                let items = self.agents.iter().map(|a| {
                    (
                        text::line(&a.label),
                        Pick::RunEngine(id.clone(), a.id.clone()),
                    )
                });
                let items = items.collect();
                self.pick("Agent", items);
            }
            Pick::RunEngine(p, e) => {
                let title = format!("Prompt for {e} in {}", self.project_name(&p));
                self.compose(title, Purpose::NewRun(p, e));
            }
            Pick::ShellIn(id) => {
                let Some(p) = self.projects.iter().find(|p| p.id == id) else {
                    return;
                };
                let body = json!({ "cwd": p.path, "command": "shell" });
                let s = Send::post("open shell", "/api/pty/sessions".into(), body);
                self.send(s.then(Then::AttachSession).reload(&[Load::Sessions]), out);
            }
            Pick::ChatEngine(e) => self.compose(format!("Ask {e}"), Purpose::NewChat(e)),
            Pick::Snooze(key, minutes) => {
                let s = Send::post(
                    "snooze",
                    "/api/attention/snooze".into(),
                    json!({ "key": key, "minutes": minutes }),
                );
                self.send(s.reload(&[Load::Attention]), out);
            }
            Pick::Status(id, "blocked") => self.compose("Why is it blocked?", Purpose::Block(id)),
            Pick::Status(id, status) => self.task_status(id, json!({ "status": status }), out),
            Pick::Step(id, step) => {
                let s = Send::post(
                    "tick step",
                    format!("/api/tsk/tasks/{}/steps", enc(&id)),
                    json!({ "action": "toggle", "value": step }),
                );
                self.send(s.reload(&[Load::Task(id)]), out);
            }
            Pick::Merge(m) => self.merge(m),
        }
    }

    fn task_status(&mut self, id: String, body: Value, out: &mut Vec<Cmd>) {
        let s = Send::post(
            "set status",
            format!("/api/tsk/tasks/{}/status", enc(&id)),
            body,
        );
        self.send(s.reload(&[Load::Tasks, Load::Task(id)]), out);
    }

    fn submit(&mut self, i: Input, out: &mut Vec<Cmd>) {
        let t = i.text.trim().to_string();
        let optional = matches!(i.purpose, Purpose::Filter | Purpose::Review(_, "APPROVE"));
        if t.is_empty() && !optional {
            self.notice = Some(("Nothing written yet".into(), false));
            return;
        }
        if i.purpose != Purpose::Filter {
            self.drafts.insert(i.draft_key(), i.text.clone());
        }
        let run_path = |id: &str, a: &str| format!("/api/runs/{}{a}", enc(id));
        let task_path = |id: &str, a: &str| format!("/api/tsk/tasks/{}{a}", enc(id));
        let send = match i.purpose.clone() {
            Purpose::Filter => {
                self.overlay = None;
                return;
            }
            Purpose::Reply(id) => {
                Send::post("reply", run_path(&id, "/reply"), json!({ "message": t }))
                    .reload(&[Load::Run(id)])
            }
            Purpose::Custom(id, key) => {
                let mut s = Send::post(
                    "answer",
                    run_path(&id, "/reply"),
                    json!({ "message": t, "custom_answer": true }),
                );
                s.guard = Some((id, key));
                s.then(Then::Answered)
            }
            Purpose::NewRun(p, e) => Send::post(
                "start run",
                "/api/runs".into(),
                json!({ "project_id": p, "engine": e, "prompt": t }),
            )
            .then(Then::OpenRun)
            .reload(&[Load::Runs]),
            Purpose::NewChat(e) => Send::post(
                "ask",
                "/api/frontdoor/chats".into(),
                json!({ "message": t, "engine": e }),
            )
            .then(Then::OpenChat),
            Purpose::ChatReply(id) => Send::post(
                "ask",
                format!("/api/frontdoor/chats/{}/messages", enc(&id)),
                json!({ "message": t }),
            )
            .reload(&[Load::Chats]),
            Purpose::NewNote => {
                Send::post("save note", "/api/quick-notes".into(), json!({ "body": t }))
                    .reload(&[Load::Notes])
            }
            Purpose::AppendNote(id) => Send::post(
                "append",
                format!("/api/quick-notes/{}/append", enc(&id)),
                json!({ "text": t }),
            )
            .reload(&[Load::Notes]),
            Purpose::NewTask => {
                Send::post("add task", "/api/tsk/tasks".into(), json!({ "title": t }))
                    .reload(&[Load::Tasks])
            }
            Purpose::TaskReply(id) => {
                Send::post("reply", task_path(&id, "/reply"), json!({ "text": t }))
                    .reload(&[Load::Task(id)])
            }
            Purpose::Block(id) => Send::post(
                "set status",
                task_path(&id, "/status"),
                json!({ "status": "blocked", "why": t }),
            )
            .reload(&[Load::Tasks, Load::Task(id)]),
            Purpose::Comment(id) => {
                let mut s = Send::post(
                    "comment",
                    id.path("/comments"),
                    json!({ "repo": id.repo, "body": t }),
                );
                s.draft = Some((i.draft_key(), String::new()));
                let text = format!("{}\n\n{t}", id.name());
                return self.confirm("Post this comment?", text, s.reload(&[Load::Pr(id)]));
            }
            Purpose::Review(id, event) => {
                let mut s = Send::post(
                    "review",
                    id.path("/review"),
                    json!({ "repo": id.repo, "event": event, "body": t }),
                );
                s.draft = Some((i.draft_key(), String::new()));
                let title = if event == "APPROVE" {
                    "Approve this pull request?"
                } else {
                    "Request changes?"
                };
                let pr = self
                    .pr
                    .as_ref()
                    .map(|p| p.detail.title.clone())
                    .unwrap_or_default();
                let text = format!("{}\n{pr}\n\n{t}", id.name());
                return self.confirm(title, text, s.reload(&[Load::Pr(id)]));
            }
        };
        self.overlay = None;
        self.send(
            Send {
                draft: Some((i.draft_key(), String::new())),
                ..send
            },
            out,
        );
    }

    // --- keys ---

    fn key(&mut self, k: KeyEvent, out: &mut Vec<Cmd>) {
        let ctrl = k.modifiers.contains(KeyModifiers::CONTROL);
        if ctrl && k.code == KeyCode::Char('c') {
            if self.overlay.is_none() {
                out.push(Cmd::Quit);
            } else {
                self.key(KeyEvent::from(KeyCode::Esc), out);
            }
            return;
        }
        // Keys read as letters whatever the keyboard sends for paging and arrows.
        match self.overlay.take() {
            None => self.key_main(k, ctrl, out),
            Some(Overlay::Help(s)) => match k.code {
                KeyCode::Char('j' | 'f' | ' ') | KeyCode::Down | KeyCode::PageDown => {
                    self.overlay = Some(Overlay::Help(s + 5))
                }
                KeyCode::Char('k' | 'b') | KeyCode::Up | KeyCode::PageUp => {
                    self.overlay = Some(Overlay::Help(s.saturating_sub(5)))
                }
                _ => {}
            },
            Some(Overlay::Confirm(mut c)) => match k.code {
                KeyCode::Char('y') => self.send(c.send, out),
                KeyCode::Char('n' | 'q') | KeyCode::Esc => {
                    self.notice = Some(("Cancelled".into(), false))
                }
                code => {
                    match code {
                        KeyCode::Char('j') | KeyCode::Down => c.scroll += 1,
                        KeyCode::Char('k') | KeyCode::Up => c.scroll = c.scroll.saturating_sub(1),
                        KeyCode::Char('f') | KeyCode::PageDown => c.scroll += 5,
                        KeyCode::Char('b') | KeyCode::PageUp => {
                            c.scroll = c.scroll.saturating_sub(5)
                        }
                        _ => {}
                    }
                    self.overlay = Some(Overlay::Confirm(c));
                }
            },
            Some(Overlay::Picker(p)) => self.key_picker(p, k, out),
            Some(Overlay::Answer(a)) => self.key_answer(a, k, out),
            Some(Overlay::Input(i)) => self.key_input(i, k, ctrl, out),
        }
    }

    fn key_main(&mut self, k: KeyEvent, ctrl: bool, out: &mut Vec<Cmd>) {
        let page = self.page_h.saturating_sub(2).max(1) as isize;
        match k.code {
            KeyCode::Char('d') if ctrl => self.step(page / 2),
            KeyCode::Char('u') if ctrl => self.step(-page / 2),
            _ if ctrl => {}
            KeyCode::Char('q') => out.push(Cmd::Quit),
            KeyCode::Char('?') => self.overlay = Some(Overlay::Help(0)),
            KeyCode::Char(c @ '1'..='6') => self.go(TABS[c as usize - '1' as usize].0, out),
            KeyCode::Tab | KeyCode::BackTab => {
                let cur = TABS.iter().position(|t| t.0 == self.view).unwrap_or(1);
                let by = if k.code == KeyCode::Tab {
                    1
                } else {
                    TABS.len() - 1
                };
                self.go(TABS[(cur + by) % TABS.len()].0, out);
            }
            KeyCode::Char('j') | KeyCode::Down => self.step(1),
            KeyCode::Char('k') | KeyCode::Up => self.step(-1),
            KeyCode::Char('f') | KeyCode::PageDown => self.step(page),
            KeyCode::Char('b') | KeyCode::PageUp => self.step(-page),
            KeyCode::Char('g') | KeyCode::Home => self.step(isize::MIN / 2),
            KeyCode::Char('G') | KeyCode::End => self.step(isize::MAX / 2),
            KeyCode::Left if self.view == View::Prs && self.detail => self.act('h', out),
            KeyCode::Right if self.view == View::Prs && self.detail => self.act('l', out),
            KeyCode::Enter if !self.detail => self.open(out),
            KeyCode::Enter if self.view == View::Inbox => self.open_link(out),
            KeyCode::Esc | KeyCode::Backspace => {
                if self.detail {
                    self.detail = false;
                } else if self.filter.remove(&self.view).is_none() && self.view == View::Terms {
                    self.go(View::Runs, out);
                }
            }
            KeyCode::Char('/') => {
                self.detail = false;
                self.compose("Filter", Purpose::Filter);
            }
            KeyCode::Char('R') => {
                let l = self.list_load();
                self.get(l, out);
                if let (View::Prs, Some(id)) = (self.view, self.pr_open.clone()) {
                    self.get(Load::Pr(id), out);
                }
                for l in [Load::Projects, Load::Agents] {
                    self.get(l, out);
                }
                self.notice = Some(("Refreshing…".into(), false));
            }
            KeyCode::Char(' ') => {
                let items = self
                    .actions()
                    .into_iter()
                    .map(|(c, l)| (format!("{c}  {l}"), Pick::Act(c)))
                    .collect();
                self.pick("Actions", items);
            }
            KeyCode::Char(c) if self.actions().iter().any(|a| a.0 == c) => self.act(c, out),
            _ => {}
        }
    }

    fn key_picker(&mut self, mut p: Picker, k: KeyEvent, out: &mut Vec<Cmd>) {
        let n = p.shown().len();
        let mut choose = None;
        match k.code {
            KeyCode::Esc => return,
            KeyCode::Enter => choose = Some(p.sel),
            KeyCode::Down | KeyCode::Tab => p.sel = (p.sel + 1).min(n.saturating_sub(1)),
            KeyCode::Up | KeyCode::BackTab => p.sel = p.sel.saturating_sub(1),
            KeyCode::Backspace => {
                p.query.pop();
                p.sel = 0;
            }
            KeyCode::Char(c) if p.typing() => {
                p.query.push(c);
                p.sel = 0;
            }
            KeyCode::Char('j') => p.sel = (p.sel + 1).min(n.saturating_sub(1)),
            KeyCode::Char('k') => p.sel = p.sel.saturating_sub(1),
            KeyCode::Char('q') => return,
            KeyCode::Char(c @ '1'..='9') => choose = Some(c as usize - '1' as usize),
            // The action's own letter works in the menu too.
            KeyCode::Char(c) => choose = p.items.iter().position(|i| i.1 == Pick::Act(c)),
            _ => {}
        }
        match choose.and_then(|i| p.shown().get(i).map(|x| x.1.clone())) {
            Some(x) => self.picked(x, out),
            None => self.overlay = Some(Overlay::Picker(p)),
        }
    }

    fn key_answer(&mut self, mut a: Answer, k: KeyEvent, out: &mut Vec<Cmd>) {
        let n = a.q.options.len();
        let toggle = |a: &mut Answer, i: usize| match a.picked.iter().position(|x| *x == i) {
            Some(at) => {
                a.picked.remove(at);
            }
            None => a.picked.push(i),
        };
        let mut go = false;
        match k.code {
            KeyCode::Esc | KeyCode::Char('q') => return,
            KeyCode::Char('j') | KeyCode::Down => a.sel = (a.sel + 1).min(n.saturating_sub(1)),
            KeyCode::Char('k') | KeyCode::Up => a.sel = a.sel.saturating_sub(1),
            KeyCode::Char('c') if a.custom_ok() => {
                let key = a.q.key();
                return self.compose("Your answer", Purpose::Custom(a.run, key));
            }
            KeyCode::Char(c @ '1'..='9') if (c as usize - '1' as usize) < n => {
                a.sel = c as usize - '1' as usize;
                if a.q.multi_select {
                    let i = a.sel;
                    toggle(&mut a, i);
                }
            }
            KeyCode::Char(' ') if a.q.multi_select && n > 0 => {
                let i = a.sel;
                toggle(&mut a, i);
            }
            KeyCode::Enter => go = true,
            _ => {}
        }
        if !go {
            self.overlay = Some(Overlay::Answer(a));
            return;
        }
        let mut picks = if a.q.multi_select {
            a.picked.clone()
        } else {
            vec![a.sel]
        };
        picks.sort_unstable();
        let labels: Vec<&str> = picks
            .iter()
            .filter_map(|i| a.q.options.get(*i))
            .map(|o| o.label.as_str())
            .collect();
        if labels.is_empty() {
            self.notice = Some((
                if n == 0 {
                    "Press c to write an answer"
                } else {
                    "Pick with Space first"
                }
                .into(),
                false,
            ));
            self.overlay = Some(Overlay::Answer(a));
            return;
        }
        let body = json!({ "message": labels.join(", "), "option_indices": picks });
        let mut s = Send::post("answer", format!("/api/runs/{}/reply", enc(&a.run)), body)
            .then(Then::Answered);
        s.reload = vec![Load::Run(a.run.clone())];
        s.guard = Some((a.run, a.q.key()));
        self.send(s, out);
    }

    fn key_input(&mut self, mut i: Input, k: KeyEvent, ctrl: bool, out: &mut Vec<Cmd>) {
        let alt = k.modifiers.contains(KeyModifiers::ALT);
        let filter = i.purpose == Purpose::Filter;
        match k.code {
            KeyCode::Esc => {
                if filter {
                    self.filter.remove(&self.view);
                } else if i.text.trim().is_empty() {
                    self.drafts.remove(&i.draft_key());
                } else {
                    self.drafts.insert(i.draft_key(), i.text);
                    self.notice = Some(("Draft kept".into(), false));
                }
                return;
            }
            KeyCode::Enter if alt && !filter => i.insert("\n"),
            KeyCode::Char('j') if ctrl && !filter => i.insert("\n"),
            KeyCode::Enter => {
                let keep = i.clone();
                self.submit(i, out);
                if self
                    .notice
                    .as_ref()
                    .is_some_and(|n| n.0.starts_with("Nothing written"))
                {
                    self.overlay = Some(Overlay::Input(keep));
                }
                return;
            }
            KeyCode::Char('a') if ctrl => i.cur = i.text[..i.cur].rfind('\n').map_or(0, |n| n + 1),
            KeyCode::Char('e') if ctrl => {
                i.cur = i.text[i.cur..]
                    .find('\n')
                    .map_or(i.text.len(), |n| i.cur + n)
            }
            KeyCode::Char('u') if ctrl => {
                i.text.drain(..i.cur);
                i.cur = 0;
            }
            KeyCode::Char('w') if ctrl => {
                let head = i.text[..i.cur].trim_end();
                let at = head.rfind(char::is_whitespace).map_or(0, |n| {
                    n + head[n..].chars().next().map_or(1, char::len_utf8)
                });
                i.text.drain(at..i.cur);
                i.cur = at;
            }
            KeyCode::Char(c) if !ctrl && !alt => i.insert(&c.to_string()),
            KeyCode::Backspace => {
                if let Some(c) = i.text[..i.cur].chars().next_back() {
                    i.cur -= c.len_utf8();
                    i.text.remove(i.cur);
                }
            }
            KeyCode::Delete if i.cur < i.text.len() => {
                i.text.remove(i.cur);
            }
            KeyCode::Left => {
                i.cur -= i.text[..i.cur]
                    .chars()
                    .next_back()
                    .map_or(0, char::len_utf8)
            }
            KeyCode::Right => i.cur += i.text[i.cur..].chars().next().map_or(0, char::len_utf8),
            KeyCode::Home => i.cur = 0,
            KeyCode::End => i.cur = i.text.len(),
            _ => {}
        }
        self.overlay = Some(Overlay::Input(i));
        self.sync_filter();
    }

    fn sync_filter(&mut self) {
        if let Some(Overlay::Input(i)) = &self.overlay
            && i.purpose == Purpose::Filter
        {
            self.filter.insert(self.view, text::line(&i.text));
        }
    }

    /// Inbox count and waiting runs, for the tab bar.
    pub fn badge(&self, v: View) -> usize {
        match v {
            View::Inbox => self.confirmations.len() + self.attention.len(),
            View::Runs => self.runs.iter().filter(|r| r.rank() == 0).count(),
            _ => 0,
        }
    }
}

impl Input {
    fn insert(&mut self, s: &str) {
        self.text.insert_str(self.cur, s);
        self.cur += s.len();
    }
    fn draft_key(&self) -> String {
        format!("{:?}", self.purpose)
    }
}
