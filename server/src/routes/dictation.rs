use axum::{
    body::Bytes,
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Query, State,
    },
    http::HeaderMap,
    response::Response,
    Json,
};
use futures::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::sync::mpsc;

use crate::{
    config::mask_api_key,
    db,
    error::{AppError, AppResult},
    models::DictationSettings,
    services::{
        dictation::{
            get_provider_for, DictationEvent, DictationMode, LocalProvider, MAX_BATCH_PCM_BYTES,
            MAX_BATCH_WAV_BYTES, MAX_SESSION_DURATION_SECS,
        },
        local_stt::{LocalModelStatus, LocalStt, LocalSttError},
    },
    state::AppState,
};

#[derive(Debug, Serialize)]
pub struct ProviderKeyStatus {
    pub configured: bool,
    pub source: &'static str,
    pub hint: String,
}

#[derive(Debug, Serialize)]
pub struct DictationStatusResponse {
    pub configured: bool,
    pub provider: String,
    pub model: String,
    pub mode: String,
    pub base_url: String,
    pub language: String,
    pub smart_format: bool,
    pub keyterms: Vec<String>,
    pub keys: serde_json::Map<String, Value>,
    /// State of the selected in-process local model (download / load lifecycle).
    pub local: LocalModelStatus,
    /// The same for every local model the user can pick.
    pub local_models: Vec<LocalModelStatus>,
}

/// Header carrying the lease id returned by `POST /api/dictate/local/warm`.
const SESSION_HEADER: &str = "x-dictation-session";

#[derive(Debug, Serialize)]
pub struct WarmLocalResponse {
    /// Lease to pass as `X-Dictation-Session` when uploading the audio (or to release on cancel).
    /// `null` when the active provider is not `local`.
    pub session_id: Option<String>,
    pub local: LocalModelStatus,
}

#[derive(Debug, Deserialize)]
pub struct ReleaseLocalReq {
    pub session_id: String,
}

fn local_err(e: LocalSttError) -> AppError {
    match e {
        LocalSttError::Busy(m) => AppError::Conflict(m),
        other => AppError::BadRequest(other.to_string()),
    }
}

/// Provider errors that carry a user-facing local-model message become 400s with that message.
fn provider_err(e: anyhow::Error) -> AppError {
    match e.downcast_ref::<LocalSttError>() {
        Some(le) => AppError::BadRequest(le.to_string()),
        None => AppError::Internal(e),
    }
}

#[derive(Debug, Deserialize)]
pub struct UpdateDictationSecretReq {
    pub provider: String,
    /// `None` or empty string removes the stored key from config.toml.
    pub api_key: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct TestDictationReq {
    pub provider: Option<String>,
    pub mode: Option<String>,
    pub model: Option<String>,
    pub base_url: Option<String>,
    pub language: Option<String>,
    pub smart_format: Option<bool>,
    pub keyterms: Option<Vec<String>>,
    /// Optional unsaved API key to test before saving.
    pub api_key: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct TranscribeResponse {
    pub text: String,
    pub provider: String,
    pub model: String,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum WsClientControl {
    Stop,
    Cancel,
}

async fn build_status(state: &AppState) -> AppResult<DictationStatusResponse> {
    let settings = db::get_settings(&state.pool).await?;
    let d = settings.dictation;
    let local = state.local_stt.selected(&d.local_model);

    let mut keys = serde_json::Map::new();
    for prov_id in ["deepgram", "openai_compatible"] {
        let (key_opt, source) = state.config.resolve_dictation_api_key(prov_id);
        let status = ProviderKeyStatus {
            configured: key_opt.is_some(),
            source,
            hint: key_opt.as_deref().map(mask_api_key).unwrap_or_default(),
        };
        keys.insert(prov_id.to_string(), serde_json::to_value(status)?);
    }

    let provider_impl = get_provider_for(&d.provider, local, None);
    let mode = provider_impl
        .as_ref()
        .map(|p| p.effective_mode(&d).as_str().to_string())
        .unwrap_or_else(|| "streaming".to_string());
    let (active_key, _) = state.config.resolve_dictation_api_key(&d.provider);
    // The local provider needs no key but is only usable once its model is on disk.
    let configured = if d.provider == "local" {
        local.is_usable()
    } else {
        active_key.is_some()
            || provider_impl
                .as_ref()
                .map(|p| p.allows_empty_api_key(&d))
                .unwrap_or(false)
    };
    let model = if d.provider == "local" {
        local.model_id().to_string()
    } else {
        d.model
    };

    Ok(DictationStatusResponse {
        configured,
        provider: d.provider,
        model,
        mode,
        base_url: d.base_url,
        language: d.language,
        smart_format: d.smart_format,
        keyterms: d.keyterms,
        keys,
        local: local.status(),
        local_models: state.local_stt.statuses(),
    })
}

pub async fn get_status(State(state): State<AppState>) -> AppResult<Json<DictationStatusResponse>> {
    Ok(Json(build_status(&state).await?))
}

pub async fn update_secret(
    State(state): State<AppState>,
    Json(req): Json<UpdateDictationSecretReq>,
) -> AppResult<Json<DictationStatusResponse>> {
    if !matches!(req.provider.as_str(), "deepgram" | "openai_compatible") {
        return Err(AppError::BadRequest(format!(
            "Unknown dictation provider '{}'",
            req.provider
        )));
    }
    state
        .config
        .write_dictation_api_key(&req.provider, req.api_key.as_deref())
        .map_err(AppError::Internal)?;
    Ok(Json(build_status(&state).await?))
}

pub async fn test_connection(
    State(state): State<AppState>,
    payload: Option<Json<TestDictationReq>>,
) -> AppResult<Json<Value>> {
    let settings = db::get_settings(&state.pool).await?;
    let req = payload.map(|Json(p)| p).unwrap_or_default();

    let cfg = DictationSettings {
        provider: req.provider.unwrap_or(settings.dictation.provider),
        mode: req.mode.unwrap_or(settings.dictation.mode),
        model: req.model.unwrap_or(settings.dictation.model),
        base_url: req.base_url.unwrap_or(settings.dictation.base_url),
        language: req.language.unwrap_or(settings.dictation.language),
        smart_format: req.smart_format.unwrap_or(settings.dictation.smart_format),
        keyterms: req.keyterms.unwrap_or(settings.dictation.keyterms),
        local_unload_timeout_secs: settings.dictation.local_unload_timeout_secs,
        local_model: settings.dictation.local_model,
    };

    let Some(provider) = get_provider_for(&cfg.provider, state.local_stt.selected(&cfg.local_model), None) else {
        return Ok(Json(json!({
            "ok": false,
            "error": format!("Unknown dictation provider '{}'", cfg.provider),
        })));
    };

    let api_key = req
        .api_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| state.config.resolve_dictation_api_key(&cfg.provider).0)
        .unwrap_or_default();

    if api_key.is_empty() && !provider.allows_empty_api_key(&cfg) {
        return Ok(Json(json!({
            "ok": false,
            "error": format!("No API key configured for '{}'", cfg.provider),
        })));
    }

    match provider.test_connection(&cfg, &api_key).await {
        Ok(msg) => Ok(Json(json!({ "ok": true, "message": msg }))),
        Err(e) => Ok(Json(json!({ "ok": false, "error": e.to_string() }))),
    }
}

pub async fn transcribe(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> AppResult<Json<TranscribeResponse>> {
    if body.len() > MAX_BATCH_WAV_BYTES {
        return Err(AppError::BadRequest(format!(
            "Audio payload exceeds maximum size of {} bytes (5 minutes).",
            MAX_BATCH_WAV_BYTES
        )));
    }

    let settings = db::get_settings(&state.pool).await?;
    let d = settings.dictation;
    let local = state.local_stt.selected(&d.local_model);

    let session = headers
        .get(SESSION_HEADER)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let Some(provider) = get_provider_for(&d.provider, local, session.clone()) else {
        return Err(AppError::BadRequest(format!(
            "Unknown dictation provider '{}'",
            d.provider
        )));
    };

    let (api_key_opt, _) = state.config.resolve_dictation_api_key(&d.provider);
    let api_key = api_key_opt.unwrap_or_default();
    if api_key.is_empty() && !provider.allows_empty_api_key(&d) {
        return Err(AppError::BadRequest(
            "Dictation API key is not configured. Open Settings to add one.".to_string(),
        ));
    }

    let model = if d.provider == "local" {
        local.model_id().to_string()
    } else {
        d.model.clone()
    };

    // Empty or header-only WAV: return empty transcript without calling upstream provider.
    if body.len() <= 44 {
        if let (true, Some(s)) = (d.provider == "local", session.as_deref()) {
            state.local_stt.release_session(s, LocalProvider::unload_policy(&d));
        }
        return Ok(Json(TranscribeResponse {
            text: String::new(),
            provider: d.provider,
            model,
        }));
    }

    let text = provider
        .transcribe_wav(&body, &d, &api_key)
        .await
        .map_err(provider_err)?;

    Ok(Json(TranscribeResponse {
        text,
        provider: d.provider,
        model,
    }))
}

pub async fn warm_local(State(state): State<AppState>) -> AppResult<Json<WarmLocalResponse>> {
    let d = db::get_settings(&state.pool).await?.dictation;
    let local = state.local_stt.selected(&d.local_model);
    if d.provider != "local" {
        return Ok(Json(WarmLocalResponse { session_id: None, local: local.status() }));
    }
    let id = local
        .begin_session(LocalProvider::unload_policy(&d))
        .map_err(local_err)?;
    Ok(Json(WarmLocalResponse { session_id: Some(id), local: local.status() }))
}

pub async fn release_local(
    State(state): State<AppState>,
    Json(req): Json<ReleaseLocalReq>,
) -> AppResult<Json<LocalModelStatus>> {
    let d = db::get_settings(&state.pool).await?.dictation;
    state
        .local_stt
        .release_session(&req.session_id, LocalProvider::unload_policy(&d));
    Ok(Json(state.local_stt.selected(&d.local_model).status()))
}

/// `?model=<id>` names a local model; without it the one selected in the settings is used.
#[derive(Debug, Deserialize)]
pub struct LocalModelQuery {
    pub model: Option<String>,
}

async fn named_model(state: &AppState, q: LocalModelQuery) -> AppResult<Arc<LocalStt>> {
    match q.model {
        Some(id) => state
            .local_stt
            .find(&id)
            .cloned()
            .ok_or_else(|| AppError::BadRequest(format!("Unknown local model '{id}'"))),
        None => {
            let d = db::get_settings(&state.pool).await?.dictation;
            Ok(Arc::clone(state.local_stt.selected(&d.local_model)))
        }
    }
}

pub async fn local_model_status(
    State(state): State<AppState>,
    Query(q): Query<LocalModelQuery>,
) -> AppResult<Json<LocalModelStatus>> {
    Ok(Json(named_model(&state, q).await?.status()))
}

pub async fn local_model_download(
    State(state): State<AppState>,
    Query(q): Query<LocalModelQuery>,
) -> AppResult<Json<LocalModelStatus>> {
    let model = named_model(&state, q).await?;
    model.start_download().map_err(local_err)?;
    Ok(Json(model.status()))
}

pub async fn local_model_delete(
    State(state): State<AppState>,
    Query(q): Query<LocalModelQuery>,
) -> AppResult<Json<LocalModelStatus>> {
    let model = named_model(&state, q).await?;
    model.delete_model().map_err(local_err)?;
    Ok(Json(model.status()))
}

pub async fn ws_dictate(ws: WebSocketUpgrade, State(state): State<AppState>) -> Response {
    ws.on_upgrade(move |socket| handle_dictate_socket(socket, state))
}

async fn send_event(
    sink: &mut futures::stream::SplitSink<WebSocket, Message>,
    event: &DictationEvent,
) -> bool {
    let Ok(txt) = serde_json::to_string(event) else {
        return false;
    };
    sink.send(Message::Text(txt.into())).await.is_ok()
}

/// Releases a websocket's local-model lease however the handler exits (idempotent).
struct LeaseGuard {
    state: AppState,
    id: String,
    policy: crate::services::local_stt::UnloadPolicy,
}

impl Drop for LeaseGuard {
    fn drop(&mut self) {
        self.state.local_stt.release_session(&self.id, self.policy);
    }
}

async fn handle_dictate_socket(socket: WebSocket, state: AppState) {
    let (mut ws_tx, mut ws_rx) = socket.split();

    let settings = match db::get_settings(&state.pool).await {
        Ok(s) => s,
        Err(e) => {
            let _ = send_event(
                &mut ws_tx,
                &DictationEvent::Error {
                    message: format!("Failed to load settings: {e}"),
                },
            )
            .await;
            return;
        }
    };

    let d = settings.dictation;
    let local = Arc::clone(state.local_stt.selected(&d.local_model));
    // The websocket is the session for the local provider: warm the model on connect and hold
    // the lease until this handler ends.
    let ws_lease = if d.provider == "local" {
        match local.begin_session(LocalProvider::unload_policy(&d)) {
            Ok(id) => Some(id),
            Err(e) => {
                let _ = send_event(&mut ws_tx, &DictationEvent::Error { message: e.to_string() }).await;
                return;
            }
        }
    } else {
        None
    };
    let _lease_guard = ws_lease.clone().map(|id| LeaseGuard {
        state: state.clone(),
        id,
        policy: LocalProvider::unload_policy(&d),
    });

    let Some(provider) = get_provider_for(&d.provider, &local, ws_lease) else {
        let _ = send_event(
            &mut ws_tx,
            &DictationEvent::Error {
                message: format!("Unknown dictation provider '{}'", d.provider),
            },
        )
        .await;
        return;
    };

    let (api_key_opt, _) = state.config.resolve_dictation_api_key(&d.provider);
    let api_key = api_key_opt.unwrap_or_default();
    if api_key.is_empty() && !provider.allows_empty_api_key(&d) {
        let _ = send_event(
            &mut ws_tx,
            &DictationEvent::Error {
                message: "Dictation API key is not configured. Open Settings to add one."
                    .to_string(),
            },
        )
        .await;
        return;
    }

    let mode = provider.effective_mode(&d);
    if !send_event(
        &mut ws_tx,
        &DictationEvent::Ready {
            mode: mode.as_str().to_string(),
            provider: d.provider.clone(),
            model: if d.provider == "local" { local.model_id().to_string() } else { d.model.clone() },
        },
    )
    .await
    {
        return;
    }

    match mode {
        DictationMode::Streaming => {
            let (audio_tx, audio_rx) = mpsc::channel::<Vec<u8>>(64);
            let (event_tx, mut event_rx) = mpsc::channel::<DictationEvent>(64);

            let cfg_clone = d.clone();
            let api_key_clone = api_key.clone();
            let provider_task = tokio::spawn(async move {
                if let Err(e) = provider
                    .run_streaming(&cfg_clone, &api_key_clone, audio_rx, event_tx.clone())
                    .await
                {
                    let _ = event_tx
                        .send(DictationEvent::Error {
                            message: e.to_string(),
                        })
                        .await;
                }
                let _ = event_tx.send(DictationEvent::Done).await;
            });

            let deadline =
                tokio::time::Instant::now() + std::time::Duration::from_secs(MAX_SESSION_DURATION_SECS);
            let mut audio_tx_opt = Some(audio_tx);
            let mut cancelled = false;

            loop {
                tokio::select! {
                    _ = tokio::time::sleep_until(deadline), if audio_tx_opt.is_some() => {
                        audio_tx_opt = None;
                    }
                    ev = event_rx.recv() => {
                        match ev {
                            Some(event) => {
                                let is_done = matches!(event, DictationEvent::Done);
                                if !send_event(&mut ws_tx, &event).await || is_done {
                                    break;
                                }
                            }
                            None => break,
                        }
                    }
                    msg = ws_rx.next(), if audio_tx_opt.is_some() => {
                        match msg {
                            Some(Ok(Message::Binary(data))) => {
                                if let Some(ref tx) = audio_tx_opt {
                                    if tx.send(data.to_vec()).await.is_err() {
                                        audio_tx_opt = None;
                                    }
                                }
                            }
                            Some(Ok(Message::Text(txt))) => {
                                if let Ok(ctrl) = serde_json::from_str::<WsClientControl>(&txt) {
                                    match ctrl {
                                        WsClientControl::Stop => {
                                            audio_tx_opt = None;
                                        }
                                        WsClientControl::Cancel => {
                                            cancelled = true;
                                            drop(audio_tx_opt.take());
                                            break;
                                        }
                                    }
                                }
                            }
                            Some(Ok(Message::Close(_))) | None => {
                                audio_tx_opt = None;
                            }
                            Some(Err(_)) => {
                                cancelled = true;
                                drop(audio_tx_opt.take());
                                break;
                            }
                            _ => {}
                        }
                    }
                }
            }

            if cancelled {
                provider_task.abort();
            } else {
                let _ = provider_task.await;
            }
        }
        DictationMode::Batch => {
            let mut pcm_buf: Vec<u8> = Vec::with_capacity(64 * 1024);
            let mut cancelled = false;
            let deadline =
                tokio::time::Instant::now() + std::time::Duration::from_secs(MAX_SESSION_DURATION_SECS);

            loop {
                tokio::select! {
                    _ = tokio::time::sleep_until(deadline) => {
                        break;
                    }
                    msg = ws_rx.next() => {
                        match msg {
                            Some(Ok(Message::Binary(data))) => {
                                let remaining = MAX_BATCH_PCM_BYTES.saturating_sub(pcm_buf.len());
                                if remaining == 0 {
                                    break;
                                }
                                let take = data.len().min(remaining);
                                pcm_buf.extend_from_slice(&data[..take]);
                                if pcm_buf.len() >= MAX_BATCH_PCM_BYTES {
                                    break;
                                }
                            }
                            Some(Ok(Message::Text(txt))) => {
                                if let Ok(ctrl) = serde_json::from_str::<WsClientControl>(&txt) {
                                    match ctrl {
                                        WsClientControl::Stop => break,
                                        WsClientControl::Cancel => {
                                            cancelled = true;
                                            break;
                                        }
                                    }
                                }
                            }
                            Some(Ok(Message::Close(_))) | None => break,
                            Some(Err(_)) => {
                                cancelled = true;
                                break;
                            }
                            _ => {}
                        }
                    }
                }
            }

            if !cancelled && !pcm_buf.is_empty() {
                match provider.transcribe_batch(&pcm_buf, &d, &api_key).await {
                    Ok(text) => {
                        if !text.is_empty() {
                            let _ = send_event(&mut ws_tx, &DictationEvent::Final { text }).await;
                        }
                    }
                    Err(e) => {
                        let _ = send_event(
                            &mut ws_tx,
                            &DictationEvent::Error {
                                message: e.to_string(),
                            },
                        )
                        .await;
                    }
                }
            }
            let _ = send_event(&mut ws_tx, &DictationEvent::Done).await;
        }
    }
}
