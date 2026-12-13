use axum::{
    body::Bytes,
    extract::{Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::IntoResponse,
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    error::AppResult,
    models::QuickNote,
    services::quick_notes::{
        self, AppendQuickNoteInput, BulkQuickNotesInput, CreateQuickNoteInput, ExportObsidianResult,
        ListQuickNotesQuery, MergeQuickNotesInput, QuickNotesMeta, RecordPromotionInput,
        ToggleCheckboxInput, UpdateQuickNoteInput, UploadedAssetResponse,
    },
    state::AppState,
};

#[derive(Debug, Default, Deserialize)]
pub struct UploadAssetQuery {
    pub note_id: Option<String>,
    pub filename: Option<String>,
}

pub async fn list_quick_notes(
    State(state): State<AppState>,
    Query(query): Query<ListQuickNotesQuery>,
) -> AppResult<Json<Vec<QuickNote>>> {
    Ok(Json(quick_notes::list_notes(&state, query).await?))
}

pub async fn get_quick_notes_meta(
    State(state): State<AppState>,
) -> AppResult<Json<QuickNotesMeta>> {
    Ok(Json(quick_notes::get_meta(&state).await?))
}

pub async fn get_quick_note(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<QuickNote>> {
    Ok(Json(quick_notes::get_note(&state, &id).await?))
}

pub async fn create_quick_note(
    State(state): State<AppState>,
    Json(input): Json<CreateQuickNoteInput>,
) -> AppResult<Json<QuickNote>> {
    Ok(Json(quick_notes::create_note(&state, input).await?))
}

pub async fn update_quick_note(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(input): Json<UpdateQuickNoteInput>,
) -> AppResult<Json<QuickNote>> {
    Ok(Json(quick_notes::update_note(&state, &id, input).await?))
}

pub async fn append_quick_note(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(input): Json<AppendQuickNoteInput>,
) -> AppResult<Json<QuickNote>> {
    Ok(Json(quick_notes::append_note(&state, &id, input).await?))
}

pub async fn toggle_quick_note_checkbox(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(input): Json<ToggleCheckboxInput>,
) -> AppResult<Json<QuickNote>> {
    Ok(Json(
        quick_notes::toggle_checkbox(&state, &id, input.index).await?,
    ))
}

pub async fn trash_quick_note(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<QuickNote>> {
    Ok(Json(quick_notes::trash_note(&state, &id).await?))
}

pub async fn restore_quick_note(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<QuickNote>> {
    Ok(Json(quick_notes::restore_note(&state, &id).await?))
}

#[derive(Debug, Default, Deserialize)]
pub struct PurgeQuery {
    /// Delete only if the note is blank and never updated (else 409).
    pub if_blank: Option<bool>,
}

pub async fn purge_quick_note(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<PurgeQuery>,
) -> AppResult<Json<Value>> {
    if q.if_blank.unwrap_or(false) {
        quick_notes::purge_note_if_blank(&state, &id).await?;
    } else {
        quick_notes::purge_note(&state, &id).await?;
    }
    Ok(Json(json!({ "ok": true, "id": id })))
}

pub async fn empty_quick_notes_trash(State(state): State<AppState>) -> AppResult<Json<Value>> {
    let purged = quick_notes::empty_trash(&state).await?;
    Ok(Json(json!({ "ok": true, "purged": purged })))
}

pub async fn bulk_quick_notes(
    State(state): State<AppState>,
    Json(input): Json<BulkQuickNotesInput>,
) -> AppResult<Json<Value>> {
    let affected = quick_notes::bulk_action(&state, input).await?;
    Ok(Json(json!({ "ok": true, "affected": affected })))
}

pub async fn merge_quick_notes(
    State(state): State<AppState>,
    Json(input): Json<MergeQuickNotesInput>,
) -> AppResult<Json<QuickNote>> {
    Ok(Json(quick_notes::merge_notes(&state, input).await?))
}

pub async fn export_quick_note_obsidian(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<Json<ExportObsidianResult>> {
    Ok(Json(quick_notes::export_to_obsidian(&state, &id).await?))
}

pub async fn record_quick_note_promotion(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(input): Json<RecordPromotionInput>,
) -> AppResult<Json<QuickNote>> {
    Ok(Json(quick_notes::add_promotion(&state, &id, input).await?))
}

pub async fn upload_quick_note_asset(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<UploadAssetQuery>,
    bytes: Bytes,
) -> AppResult<Json<UploadedAssetResponse>> {
    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream");
    let header_name = headers
        .get("x-filename")
        .and_then(|v| v.to_str().ok());
    let filename = query.filename.as_deref().or(header_name);
    let uploaded = quick_notes::upload_asset(
        &state,
        content_type,
        filename,
        query.note_id.as_deref(),
        &bytes,
    )
    .await?;
    Ok(Json(uploaded))
}

pub async fn get_quick_note_asset(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> AppResult<impl IntoResponse> {
    let (rec, bytes) = quick_notes::get_asset_file(&state, &id).await?;
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, rec.content_type),
            (
                header::CACHE_CONTROL,
                "private, max-age=31536000, immutable".to_string(),
            ),
        ],
        bytes,
    ))
}
