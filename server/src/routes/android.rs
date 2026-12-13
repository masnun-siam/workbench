//! Self-hosted Android OTA update endpoints. Files live in `~/.workbench/android/`.

use std::path::PathBuf;

use axum::{
    body::Body,
    http::{header, HeaderValue, StatusCode},
    response::Response,
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::io::AsyncReadExt;

use crate::error::{AppError, AppResult};

fn android_dir() -> AppResult<PathBuf> {
    let home = dirs::home_dir()
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("Could not determine home directory")))?;
    Ok(home.join(".workbench").join("android"))
}

async fn read_json(name: &str) -> AppResult<Option<Value>> {
    let path = android_dir()?.join(name);
    match tokio::fs::read(&path).await {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|e| AppError::Internal(anyhow::anyhow!("invalid {}: {e}", path.display()))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(AppError::Internal(anyhow::anyhow!("read {}: {e}", path.display()))),
    }
}

pub async fn latest() -> AppResult<Json<Value>> {
    read_json("latest.json")
        .await?
        .map(Json)
        .ok_or_else(|| AppError::NotFound("no Android build published".into()))
}

pub async fn apk() -> AppResult<Response> {
    let path = android_dir()?.join("latest.apk");
    let file = match tokio::fs::File::open(&path).await {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err(AppError::NotFound("no Android APK published".into()))
        }
        Err(e) => return Err(AppError::Internal(anyhow::anyhow!("open apk: {e}"))),
    };
    let len = file
        .metadata()
        .await
        .map_err(|e| AppError::Internal(anyhow::anyhow!("stat apk: {e}")))?
        .len();
    let stream = futures::stream::unfold(file, |mut f| async move {
        let mut buf = vec![0u8; 64 * 1024];
        match f.read(&mut buf).await {
            Ok(0) => None,
            Ok(n) => {
                buf.truncate(n);
                Some((Ok::<_, std::io::Error>(axum::body::Bytes::from(buf)), f))
            }
            Err(e) => Some((Err(e), f)),
        }
    });
    let mut resp = Response::new(Body::from_stream(stream));
    *resp.status_mut() = StatusCode::OK;
    let h = resp.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/vnd.android.package-archive"),
    );
    h.insert(header::CONTENT_LENGTH, HeaderValue::from(len));
    Ok(resp)
}

#[derive(Debug, Deserialize, serde::Serialize)]
pub struct DeviceReport {
    pub version_code: i64,
    pub version_name: String,
    pub checked_at: String,
}

pub async fn report(Json(body): Json<DeviceReport>) -> AppResult<StatusCode> {
    let dir = android_dir()?;
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| AppError::Internal(anyhow::anyhow!("create dir: {e}")))?;
    let tmp = dir.join("device.json.tmp");
    let bytes = serde_json::to_vec_pretty(&body).map_err(|e| AppError::Internal(e.into()))?;
    tokio::fs::write(&tmp, bytes)
        .await
        .map_err(|e| AppError::Internal(anyhow::anyhow!("write device.json: {e}")))?;
    tokio::fs::rename(&tmp, dir.join("device.json"))
        .await
        .map_err(|e| AppError::Internal(anyhow::anyhow!("rename device.json: {e}")))?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn status() -> AppResult<Json<Value>> {
    let published = read_json("latest.json").await?;
    let device = read_json("device.json").await?;
    Ok(Json(json!({ "published": published, "device": device })))
}
