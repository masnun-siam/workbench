//! `wb`: a terminal UI for Workbench that stays usable over mosh. See `docs/tui.md`.
mod api;
mod app;
mod external;
mod model;
#[cfg(test)]
mod tests;
mod text;
mod transcript;
mod ui;

use std::{path::PathBuf, time::Duration};

use anyhow::Context;
use clap::Parser;
use crossterm::event::{Event, EventStream, KeyEventKind};
use futures::StreamExt;
use ratatui::DefaultTerminal;
use tokio::{
    signal::unix::{SignalKind, signal},
    sync::mpsc::{UnboundedSender, unbounded_channel},
    task::AbortHandle,
    time::{Instant, MissedTickBehavior, interval, sleep_until},
};

use crate::{
    api::{Api, ApiError, enc},
    app::{App, Cmd, Msg},
    model::Run,
};

/// Data arriving faster than this is drawn together. Keys are drawn at once.
const FRAME: Duration = Duration::from_millis(100);

#[derive(Parser)]
#[command(version, about = "Terminal UI for Workbench")]
struct Args {
    /// Where the daemon listens [default: http://127.0.0.1:$WORKBENCH_PORT, port 4173]
    #[arg(long, env = "WORKBENCH_URL")]
    url: Option<String>,
    #[arg(long, env = "WORKBENCH_PORT", default_value_t = 4173, hide = true)]
    port: u16,
    /// The daemon's config file, read for its auth token [default: ~/.workbench/config.toml]
    #[arg(long, env = "WORKBENCH_CONFIG_PATH")]
    config: Option<PathBuf>,
}

/// `WORKBENCH_AUTH_TOKEN`, else `auth_token` of the config file. There is no flag for it: argv
/// is visible to every user of the machine.
fn token(config: Option<PathBuf>) -> anyhow::Result<Option<String>> {
    if let Ok(t) = std::env::var("WORKBENCH_AUTH_TOKEN")
        && !t.trim().is_empty()
    {
        return Ok(Some(t.trim().to_string()));
    }
    let explicit = config.is_some();
    let Some(path) = config.or_else(|| dirs::home_dir().map(|h| h.join(".workbench/config.toml")))
    else {
        return Ok(None);
    };
    if !explicit && !path.exists() {
        return Ok(None);
    }
    let raw = std::fs::read_to_string(&path)
        .with_context(|| format!("cannot read {}", path.display()))?;
    // The error must not quote the file: it holds secrets.
    let cfg: toml::Table = raw
        .parse()
        .map_err(|_| anyhow::anyhow!("{} is not valid TOML", path.display()))?;
    Ok(cfg
        .get("auth_token")
        .and_then(|t| t.as_str())
        .map(str::to_string)
        .filter(|t| !t.is_empty()))
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let args = Args::parse();
    let url = args
        .url
        .unwrap_or_else(|| format!("http://127.0.0.1:{}", args.port));
    let api = Api::new(&url, token(args.config)?)?;
    anyhow::ensure!(
        std::io::IsTerminal::is_terminal(&std::io::stdout()),
        "wb needs a terminal"
    );
    // Also installs a panic hook that restores the terminal.
    let mut term = ratatui::init();
    external::enter();
    let res = run(&mut term, api).await;
    external::leave();
    // After a hangup there is no terminal left to restore.
    let _ = ratatui::try_restore();
    res
}

/// Starts a command's work in the background; its outcome comes back as a `Msg`.
fn spawn(cmd: Cmd, api: &Api, tx: &UnboundedSender<Msg>, follow: &mut Option<AbortHandle>) {
    let (api, tx) = (api.clone(), tx.clone());
    match cmd {
        Cmd::Get(load) => {
            tokio::spawn(async move {
                let res = api.get(&load.path()).await;
                let _ = tx.send(Msg::Got(load, res));
            });
        }
        Cmd::Send(send) => {
            tokio::spawn(async move {
                let res = match still_open(&api, &send).await {
                    Ok(()) => {
                        api.call(send.method.clone(), &send.path, send.body.clone())
                            .await
                    }
                    Err(e) => Err(e),
                };
                let _ = tx.send(Msg::Sent(send, res));
            });
        }
        Cmd::Follow(id) => {
            if let Some(h) = follow.take() {
                h.abort();
            }
            *follow = id.map(|id| {
                let task = async move {
                    let path = format!("/api/runs/{}/stream", enc(&id));
                    api.stream(&path, |v| match v {
                        Some(v) => tx.send(Msg::Stream(id.clone(), v)).is_ok(),
                        None => !tx.is_closed(),
                    })
                    .await;
                };
                tokio::spawn(task).abort_handle()
            });
        }
        Cmd::Attach(_) | Cmd::Edit(_) | Cmd::Quit => unreachable!("handled by the event loop"),
    }
}

/// An answer is typed into the agent's picker, so the question must still be the one shown.
async fn still_open(api: &Api, send: &app::Send) -> Result<(), ApiError> {
    let Some((run, key)) = &send.guard else {
        return Ok(());
    };
    let v = api.get(&format!("/api/runs/{}", enc(run))).await?;
    let now = serde_json::from_value::<Run>(v)
        .ok()
        .and_then(|r| r.question());
    if now.is_some_and(|q| q.key() == *key) {
        return Ok(());
    }
    Err(ApiError::Status(
        409,
        "that question is no longer open; nothing was sent".into(),
    ))
}

async fn run(term: &mut DefaultTerminal, api: Api) -> anyhow::Result<()> {
    let (tx, mut rx) = unbounded_channel();
    let mut app = App::new();
    let mut follow = None;
    let mut keys = EventStream::new();
    let mut hup = signal(SignalKind::hangup())?;
    let mut stop = signal(SignalKind::terminate())?;
    let mut poll = interval(Duration::from_secs(5));
    let mut minute = interval(Duration::from_secs(60));
    poll.set_missed_tick_behavior(MissedTickBehavior::Delay);
    minute.set_missed_tick_behavior(MissedTickBehavior::Delay);

    let mut cmds = app.start();
    let mut last = Instant::now() - FRAME;
    let mut dirty = true;
    loop {
        for cmd in std::mem::take(&mut cmds) {
            let back = match cmd {
                Cmd::Quit => return Ok(()),
                Cmd::Attach(_) | Cmd::Edit(_) => {
                    // Only one reader may own the keyboard.
                    drop(keys);
                    external::leave();
                    let _ = ratatui::try_restore();
                    let work = async {
                        match cmd {
                            Cmd::Attach(id) => external::attach(&id).await,
                            Cmd::Edit(note) => external::edit(&api, &note).await,
                            _ => Ok(None),
                        }
                    };
                    let res = tokio::select! {
                        r = work => r,
                        _ = hup.recv() => return Ok(()),
                        _ = stop.recv() => return Ok(()),
                    };
                    *term = ratatui::init();
                    external::enter();
                    term.clear()?;
                    keys = EventStream::new();
                    res.unwrap_or_else(|e| Some((format!("{e:#}"), true)))
                }
                _ => {
                    spawn(cmd, &api, &tx, &mut follow);
                    continue;
                }
            };
            let (more, _) = app.update(Msg::Back(back));
            more.into_iter()
                .for_each(|c| spawn(c, &api, &tx, &mut follow));
            dirty = true;
        }
        if dirty && last.elapsed() >= FRAME {
            term.draw(|f| ui::draw(f, &mut app))?;
            (last, dirty) = (Instant::now(), false);
        }
        let msg = tokio::select! {
            ev = keys.next() => match ev {
                Some(Ok(Event::Key(k))) if k.kind != KeyEventKind::Release => Msg::Key(k),
                Some(Ok(Event::Paste(t))) => Msg::Paste(t),
                Some(Ok(Event::Resize(..))) => Msg::Resize,
                Some(Ok(_)) => continue,
                // The terminal is gone.
                Some(Err(_)) | None => return Ok(()),
            },
            Some(m) = rx.recv() => m,
            _ = poll.tick() => Msg::Poll,
            _ = minute.tick() => Msg::Minute,
            _ = sleep_until(last + FRAME), if dirty => continue,
            _ = hup.recv() => return Ok(()),
            _ = stop.recv() => return Ok(()),
        };
        let typed = matches!(msg, Msg::Key(_) | Msg::Paste(_));
        let (more, changed) = app.update(msg);
        cmds = more;
        dirty |= changed;
        if typed {
            term.draw(|f| ui::draw(f, &mut app))?;
            (last, dirty) = (Instant::now(), false);
        }
    }
}
