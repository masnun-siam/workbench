use std::io::{Read, Write};

use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path, State,
    },
    response::Response,
    Json,
};
use futures::{SinkExt, StreamExt};
use portable_pty::PtySize;
use serde::Deserialize;
use serde_json::Value;

use crate::{
    error::{AppError, AppResult},
    services::pty::PtySessionInfo,
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct CreatePtyReq {
    pub cwd: Option<String>,
    pub command: Option<String>, // "shell" or an agent adapter id
    pub name: Option<String>,
    pub cols: Option<u16>,
    pub rows: Option<u16>,
}

#[derive(Debug, Deserialize)]
pub struct SendPtyReq {
    pub text: String,
    pub force: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type")]
enum WsClientMsg {
    #[serde(rename = "input")]
    Input { data: String },
    #[serde(rename = "resize")]
    Resize { cols: u16, rows: u16 },
}

pub async fn list_pty_sessions(
    State(state): State<AppState>,
) -> AppResult<Json<Vec<PtySessionInfo>>> {
    let mut list = state.pty.list_sessions().await;
    // `hc ls --json` omits labels, so tag run terminals from the runs table.
    // Only live (interactive) runs: hc may reuse an ended run's address.
    let owners: Vec<(String, String)> = sqlx::query_as(
        "SELECT pty_session_id, id FROM runs WHERE status = 'interactive' AND pty_session_id IS NOT NULL",
    )
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();
    // Coordinator and proxy panes get a role badge.
    let helpers: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT id, COALESCE(pty_session_id, ''), mode FROM runs WHERE mode IN ('coordinator', 'proxy') AND status = 'interactive'",
    )
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();
    for s in list.iter_mut().filter(|s| s.run_id.is_none()) {
        if let Some((_, run_id)) = owners.iter().find(|(sid, _)| *sid == s.id) {
            s.run_id = Some(run_id.clone());
        }
    }
    for s in list.iter_mut() {
        s.role = helpers
            .iter()
            .find(|(id, pty, _)| s.run_id.as_deref() == Some(id.as_str()) || (!pty.is_empty() && *pty == s.id))
            .map(|(_, _, mode)| mode.clone());
    }
    Ok(Json(list))
}

pub async fn create_pty_session(
    State(state): State<AppState>,
    Json(req): Json<CreatePtyReq>,
) -> AppResult<Json<PtySessionInfo>> {
    let cwd = req.cwd.filter(|s| !s.trim().is_empty()).unwrap_or_else(|| {
        dirs::home_dir()
            .unwrap_or_else(|| std::path::PathBuf::from("/"))
            .to_string_lossy()
            .to_string()
    });
    if !std::path::Path::new(&cwd).is_dir() {
        return Err(AppError::BadRequest(format!("Directory does not exist: {cwd}")));
    }
    let command = req.command.unwrap_or_else(|| "shell".to_string());
    let disabled = crate::db::get_settings(&state.pool).await.map(|s| s.disabled_agents).unwrap_or_default();
    if command != "shell" && crate::services::adapters::require_enabled(&command, &disabled).is_err() {
        let ids: Vec<String> = crate::services::adapters::infos(&disabled).into_iter().map(|a| a.id).collect();
        return Err(AppError::BadRequest(format!(
            "Invalid PTY command '{command}': must be 'shell' or one of {}",
            ids.join(", ")
        )));
    }
    let info = state
        .pty
        .create_session(
            &cwd,
            &command,
            req.name.as_deref(),
            req.cols.unwrap_or(120),
            req.rows.unwrap_or(32),
        )
        .await
        .map_err(|e| AppError::BadGateway(e.to_string()))?;
    Ok(Json(info))
}

pub async fn delete_pty_session(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    // Closing an attached proxy's pane is a disconnect: the coordinator is told first.
    if let Some(proxy_id) = crate::services::coordinator_proxy::attached_by_pty(&state, &id).await {
        crate::services::coordinator_proxy::detach(&state, &proxy_id, "terminal_closed").await?;
        return Ok(Json(serde_json::json!({ "killed": true, "detached_proxy": proxy_id })));
    }
    if let Some(proxy_id) = crate::services::run_proxy::attached_by_pty(&state, &id).await {
        crate::services::run_proxy::detach(&state, &proxy_id, "detached", "terminal_closed").await?;
        return Ok(Json(serde_json::json!({ "killed": true, "detached_proxy": proxy_id })));
    }
    let killed = state
        .pty
        .kill_session(&id)
        .await
        .map_err(|e| AppError::BadGateway(e.to_string()))?;
    Ok(Json(serde_json::json!({ "killed": killed })))
}

pub async fn send_pty_text(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<SendPtyReq>,
) -> AppResult<Json<Value>> {
    if req.text.trim().is_empty() {
        return Err(AppError::BadRequest("Text cannot be empty".to_string()));
    }
    let _ = sqlx::query("UPDATE runs SET idle_nudges = 0 WHERE pty_session_id = ? AND idle_nudges > 0")
        .bind(&id)
        .execute(&state.pool)
        .await;
    let res = state
        .pty
        .send_text(&id, &req.text, req.force.unwrap_or(false))
        .await
        .map_err(|e| {
            let msg = e.to_string();
            if msg.to_lowercase().contains("not found") {
                AppError::NotFound(msg)
            } else {
                AppError::BadGateway(msg)
            }
        })?;
    Ok(Json(res))
}

pub async fn interrupt_pty(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<Value>> {
    let res = state
        .pty
        .interrupt(&id)
        .await
        .map_err(|e| {
            let msg = e.to_string();
            if msg.to_lowercase().contains("not found") {
                AppError::NotFound(msg)
            } else {
                AppError::BadGateway(msg)
            }
        })?;
    Ok(Json(res))
}

pub async fn ws_pty(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Response> {
    if state.pty.is_local_session(&id) {
        if state.pty.subscribe_local(&id).is_none() {
            return Err(AppError::NotFound("PTY session not found".to_string()));
        }
        return Ok(ws.on_upgrade(move |socket| handle_local_pty_socket(socket, state, id)));
    }

    if crate::services::pty::PtyManager::hc_bin().is_none() {
        return Err(AppError::NotFound("PTY session not found".to_string()));
    }

    Ok(ws.on_upgrade(move |socket| handle_hc_attach_socket(socket, state, id)))
}

async fn handle_hc_attach_socket(socket: WebSocket, state: AppState, address: String) {
    let handle = match state.pty.spawn_hc_attach(&address, 120, 32) {
        Ok(h) => h,
        Err(err) => {
            let (mut s, _) = socket.split();
            let _ = s
                .send(Message::Text(format!("\r\n[hc attach failed: {err}]\r\n").into()))
                .await;
            return;
        }
    };

    let (mut sender, mut receiver) = socket.split();
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Vec<u8>>(128);

    let mut reader = handle.reader;
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if tx.blocking_send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
            }
        }
    });

    let send_task = tokio::spawn(async move {
        while let Some(chunk) = rx.recv().await {
            if sender.send(Message::Binary(chunk.into())).await.is_err() {
                break;
            }
        }
    });

    let mut writer = handle.writer;
    let master = handle.master;
    let mut attach_child = handle.child;

    while let Some(Ok(msg)) = receiver.next().await {
        match msg {
            Message::Text(text) => {
                if let Ok(parsed) = serde_json::from_str::<WsClientMsg>(&text) {
                    match parsed {
                        WsClientMsg::Input { data } => {
                            let _ = writer.write_all(data.as_bytes());
                            let _ = writer.flush();
                        }
                        WsClientMsg::Resize { cols, rows } => {
                            let _ = master.resize(PtySize {
                                rows: rows.max(5),
                                cols: cols.max(10),
                                pixel_width: 0,
                                pixel_height: 0,
                            });
                        }
                    }
                } else {
                    let _ = writer.write_all(text.as_bytes());
                    let _ = writer.flush();
                }
            }
            Message::Binary(bytes) => {
                let _ = writer.write_all(&bytes);
                let _ = writer.flush();
            }
            Message::Close(_) => break,
            _ => {}
        }
    }

    send_task.abort();
    // Detach safely: killing the `hc attach` client leaves the `herdr-core` terminal running!
    let _ = attach_child.kill();
}

async fn handle_local_pty_socket(socket: WebSocket, state: AppState, id: String) {
    let Some((snapshot, mut rx)) = state.pty.subscribe_local(&id) else {
        return;
    };

    let (mut sender, mut receiver) = socket.split();

    if !snapshot.is_empty() {
        let _ = sender.send(Message::Binary(snapshot.into())).await;
    }

    let send_task = tokio::spawn(async move {
        loop {
            match rx.recv().await {
                Ok(chunk) => {
                    if sender.send(Message::Binary(chunk.into())).await.is_err() {
                        break;
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    });

    while let Some(Ok(msg)) = receiver.next().await {
        match msg {
            Message::Text(text) => {
                if let Ok(parsed) = serde_json::from_str::<WsClientMsg>(&text) {
                    match parsed {
                        WsClientMsg::Input { data } => {
                            let _ = state.pty.write_local_input(&id, data.as_bytes());
                        }
                        WsClientMsg::Resize { cols, rows } => {
                            let _ = state.pty.resize_local(&id, cols, rows);
                        }
                    }
                } else {
                    let _ = state.pty.write_local_input(&id, text.as_bytes());
                }
            }
            Message::Binary(bytes) => {
                let _ = state.pty.write_local_input(&id, &bytes);
            }
            Message::Close(_) => break,
            _ => {}
        }
    }

    send_task.abort();
}
