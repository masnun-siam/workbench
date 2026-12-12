use std::{convert::Infallible, time::Duration};

use axum::{
    extract::{Query, State},
    response::sse::{Event, KeepAlive, Sse},
    Json,
};
use futures::stream::Stream;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    error::AppResult,
    services::attention::{self, AttentionStreamEvent},
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct ListAttentionQuery {
    #[serde(default)]
    pub include_snoozed: bool,
}

#[derive(Debug, Deserialize)]
pub struct DismissInput {
    pub key: String,
}

#[derive(Debug, Deserialize)]
pub struct SnoozeInput {
    pub key: String,
    #[serde(default = "default_snooze_minutes")]
    pub minutes: i64,
}

fn default_snooze_minutes() -> i64 {
    60
}

pub async fn get_attention(
    State(state): State<AppState>,
    Query(q): Query<ListAttentionQuery>,
) -> AppResult<Json<Value>> {
    let mut snap = state.attention.current_snapshot();
    if q.include_snoozed {
        snap.items = state.attention.list_with_snoozed(&state.pool).await?;
    }
    Ok(Json(serde_json::to_value(snap)?))
}

pub async fn refresh_attention(State(state): State<AppState>) -> AppResult<Json<Value>> {
    let snap = state.attention.refresh(&state.pool, true).await?;
    Ok(Json(serde_json::to_value(snap)?))
}

pub async fn dismiss_attention(
    State(state): State<AppState>,
    Json(input): Json<DismissInput>,
) -> AppResult<Json<Value>> {
    attention::dismiss_item(&state.pool, &input.key).await?;
    let snap = state.attention.refresh(&state.pool, false).await?;
    Ok(Json(json!({ "ok": true, "snapshot": snap })))
}

pub async fn snooze_attention(
    State(state): State<AppState>,
    Json(input): Json<SnoozeInput>,
) -> AppResult<Json<Value>> {
    let until = attention::snooze_item(&state.pool, &input.key, input.minutes).await?;
    let snap = state.attention.refresh(&state.pool, false).await?;
    Ok(Json(json!({ "ok": true, "snoozed_until": until, "snapshot": snap })))
}

pub async fn restore_attention(
    State(state): State<AppState>,
    Json(input): Json<DismissInput>,
) -> AppResult<Json<Value>> {
    attention::restore_item(&state.pool, &input.key).await?;
    let snap = state.attention.refresh(&state.pool, false).await?;
    Ok(Json(json!({ "ok": true, "snapshot": snap })))
}

pub async fn stream_attention(
    State(state): State<AppState>,
) -> AppResult<Sse<impl Stream<Item = Result<Event, Infallible>>>> {
    let mut rx = state.attention.subscribe();
    let initial = state.attention.current_snapshot();

    let stream = async_stream::stream! {
        let init_ev = AttentionStreamEvent::Snapshot { snapshot: initial };
        if let Ok(data) = serde_json::to_string(&init_ev) {
            yield Ok(Event::default().data(data));
        }

        loop {
            match rx.recv().await {
                Ok(ev) => {
                    if let Ok(data) = serde_json::to_string(&ev) {
                        yield Ok(Event::default().data(data));
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                    let snap = state.attention.current_snapshot();
                    let ev = AttentionStreamEvent::Snapshot { snapshot: snap };
                    if let Ok(data) = serde_json::to_string(&ev) {
                        yield Ok(Event::default().data(data));
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    };

    Ok(Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(25))))
}
