use anyhow::{anyhow, Context};
use async_trait::async_trait;
use futures::{SinkExt, StreamExt};
use serde::Serialize;
use serde_json::Value;
use tokio::sync::mpsc;
use tokio_tungstenite::{
    connect_async,
    tungstenite::{client::IntoClientRequest, http::HeaderValue, Message as TungsteniteMsg},
};
use url::Url;

use std::sync::Arc;

use crate::{
    models::DictationSettings,
    services::local_stt::{
        audio::{pcm16_to_f32, wav_to_f32_16k},
        LocalStt, UnloadPolicy,
    },
};

/// 16 kHz, 16-bit mono PCM = 32,000 bytes/sec. 5 minutes = 9.6 MB.
pub const PCM_SAMPLE_RATE: u32 = 16_000;
pub const PCM_CHANNELS: u16 = 1;
pub const MAX_SESSION_DURATION_SECS: u64 = 300;
pub const MAX_BATCH_PCM_BYTES: usize = (PCM_SAMPLE_RATE as usize) * 2 * (MAX_SESSION_DURATION_SECS as usize);
/// Max accepted WAV upload size for POST /api/dictate/transcribe (5 min PCM + header headroom).
pub const MAX_BATCH_WAV_BYTES: usize = MAX_BATCH_PCM_BYTES + 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DictationMode {
    Streaming,
    Batch,
}

impl DictationMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            DictationMode::Streaming => "streaming",
            DictationMode::Batch => "batch",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum DictationEvent {
    Ready {
        mode: String,
        provider: String,
        model: String,
    },
    Interim {
        text: String,
    },
    Final {
        text: String,
    },
    Error {
        message: String,
    },
    Done,
}

#[async_trait]
pub trait DictationProvider: Send + Sync {
    fn id(&self) -> &'static str;

    fn supports_streaming(&self) -> bool {
        false
    }

    /// Resolve effective mode given user settings. Providers that do not support streaming
    /// always run in Batch mode regardless of the stored setting.
    fn effective_mode(&self, cfg: &DictationSettings) -> DictationMode {
        if self.supports_streaming() && cfg.mode != "batch" {
            DictationMode::Streaming
        } else {
            DictationMode::Batch
        }
    }

    /// Whether an empty API key is permitted (e.g. local OpenAI-compatible whisper server).
    fn allows_empty_api_key(&self, _cfg: &DictationSettings) -> bool {
        false
    }

    async fn run_streaming(
        &self,
        _cfg: &DictationSettings,
        _api_key: &str,
        _audio_rx: mpsc::Receiver<Vec<u8>>,
        _event_tx: mpsc::Sender<DictationEvent>,
    ) -> anyhow::Result<()> {
        Err(anyhow!("Provider '{}' does not support streaming", self.id()))
    }

    async fn transcribe_wav(
        &self,
        _wav_bytes: &[u8],
        _cfg: &DictationSettings,
        _api_key: &str,
    ) -> anyhow::Result<String> {
        Err(anyhow!(
            "Provider '{}' does not support batch transcription",
            self.id()
        ))
    }

    async fn transcribe_batch(
        &self,
        pcm16_16khz: &[u8],
        cfg: &DictationSettings,
        api_key: &str,
    ) -> anyhow::Result<String> {
        if pcm16_16khz.is_empty() {
            return Ok(String::new());
        }
        let wav_bytes = wrap_pcm16_as_wav(pcm16_16khz, PCM_SAMPLE_RATE, PCM_CHANNELS);
        self.transcribe_wav(&wav_bytes, cfg, api_key).await
    }

    async fn test_connection(&self, cfg: &DictationSettings, api_key: &str) -> anyhow::Result<String>;
}

pub fn get_provider(id: &str) -> Option<Box<dyn DictationProvider>> {
    match id {
        "deepgram" => Some(Box::new(DeepgramProvider)),
        "openai_compatible" => Some(Box::new(OpenAiCompatibleProvider)),
        _ => None,
    }
}

/// Like [`get_provider`], but also resolves the in-process `local` provider, which runs on the
/// given (selected) model. `session` is the lease from `POST /api/dictate/local/warm`, if the client opened one.
pub fn get_provider_for(
    id: &str,
    local: &Arc<LocalStt>,
    session: Option<String>,
) -> Option<Box<dyn DictationProvider>> {
    if id == "local" {
        return Some(Box::new(LocalProvider { stt: Arc::clone(local), session }));
    }
    get_provider(id)
}

/// Wrap raw 16-bit little-endian signed PCM bytes in a standard 44-byte RIFF/WAVE header.
pub fn wrap_pcm16_as_wav(pcm: &[u8], sample_rate: u32, channels: u16) -> Vec<u8> {
    let bits_per_sample: u16 = 16;
    let byte_rate: u32 = sample_rate * (channels as u32) * (bits_per_sample as u32 / 8);
    let block_align: u16 = channels * (bits_per_sample / 8);
    let data_size: u32 = pcm.len().min(u32::MAX as usize) as u32;
    let chunk_size: u32 = 36u32.saturating_add(data_size);

    let mut out = Vec::with_capacity(44 + pcm.len());
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&chunk_size.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes()); // PCM fmt chunk size
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM format = 1
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&bits_per_sample.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_size.to_le_bytes());
    out.extend_from_slice(pcm);
    out
}

pub fn is_local_base_url(base_url: &str) -> bool {
    let Ok(url) = Url::parse(base_url.trim()) else {
        return false;
    };
    matches!(
        url.host_str(),
        Some("127.0.0.1" | "localhost" | "::1" | "[::1]")
    )
}

// ---------------------------------------------------------------------------
// Deepgram (Streaming)
// ---------------------------------------------------------------------------

pub struct DeepgramProvider;

impl DeepgramProvider {
    pub fn build_listen_url(cfg: &DictationSettings) -> anyhow::Result<Url> {
        let base_raw = cfg.base_url.trim();
        let base_str = if base_raw.is_empty() {
            "wss://api.deepgram.com/v1/listen".to_string()
        } else {
            let trimmed = base_raw.trim_end_matches('/');
            let ws_base = if let Some(rest) = trimmed.strip_prefix("https://") {
                format!("wss://{rest}")
            } else if let Some(rest) = trimmed.strip_prefix("http://") {
                format!("ws://{rest}")
            } else {
                trimmed.to_string()
            };
            if ws_base.ends_with("/listen") {
                ws_base
            } else if ws_base.ends_with("/v1") {
                format!("{ws_base}/listen")
            } else {
                format!("{ws_base}/v1/listen")
            }
        };

        let mut url = Url::parse(&base_str)
            .with_context(|| format!("Invalid Deepgram base URL '{base_str}'"))?;

        let model = if cfg.model.trim().is_empty() {
            "nova-3"
        } else {
            cfg.model.trim()
        };

        {
            let mut pairs = url.query_pairs_mut();
            pairs.append_pair("model", model);
            pairs.append_pair("encoding", "linear16");
            pairs.append_pair("sample_rate", &PCM_SAMPLE_RATE.to_string());
            pairs.append_pair("channels", &PCM_CHANNELS.to_string());
            pairs.append_pair("interim_results", "true");
            pairs.append_pair(
                "smart_format",
                if cfg.smart_format { "true" } else { "false" },
            );
            if cfg.smart_format {
                pairs.append_pair("punctuate", "true");
            }
            pairs.append_pair("endpointing", "300");

            let lang = cfg.language.trim();
            if !lang.is_empty() {
                pairs.append_pair("language", lang);
            }

            for term in cfg.keyterms.iter().take(50) {
                let t = term.trim();
                if !t.is_empty() {
                    pairs.append_pair("keyterm", t);
                }
            }
        }
        Ok(url)
    }

    pub fn build_http_listen_url(cfg: &DictationSettings) -> anyhow::Result<Url> {
        let base_raw = cfg.base_url.trim();
        let base_str = if base_raw.is_empty() {
            "https://api.deepgram.com/v1/listen".to_string()
        } else {
            let trimmed = base_raw.trim_end_matches('/');
            let http_base = if let Some(rest) = trimmed.strip_prefix("wss://") {
                format!("https://{rest}")
            } else if let Some(rest) = trimmed.strip_prefix("ws://") {
                format!("http://{rest}")
            } else {
                trimmed.to_string()
            };
            if http_base.ends_with("/listen") {
                http_base
            } else if http_base.ends_with("/v1") {
                format!("{http_base}/listen")
            } else {
                format!("{http_base}/v1/listen")
            }
        };

        let mut url = Url::parse(&base_str)
            .with_context(|| format!("Invalid Deepgram base URL '{base_str}'"))?;

        let model = if cfg.model.trim().is_empty() {
            "nova-3"
        } else {
            cfg.model.trim()
        };

        {
            let mut pairs = url.query_pairs_mut();
            pairs.append_pair("model", model);
            pairs.append_pair(
                "smart_format",
                if cfg.smart_format { "true" } else { "false" },
            );
            if cfg.smart_format {
                pairs.append_pair("punctuate", "true");
            }

            let lang = cfg.language.trim();
            if !lang.is_empty() {
                pairs.append_pair("language", lang);
            }

            for term in cfg.keyterms.iter().take(50) {
                let t = term.trim();
                if !t.is_empty() {
                    pairs.append_pair("keyterm", t);
                }
            }
        }
        Ok(url)
    }

    fn extract_prerecorded_transcript(body: &str) -> String {
        let Ok(val) = serde_json::from_str::<Value>(body) else {
            return String::new();
        };
        val.get("results")
            .and_then(|r| r.get("channels"))
            .and_then(|c| c.as_array())
            .and_then(|arr| arr.first())
            .and_then(|ch| ch.get("alternatives"))
            .and_then(|a| a.as_array())
            .and_then(|arr| arr.first())
            .and_then(|alt| alt.get("transcript"))
            .and_then(|t| t.as_str())
            .unwrap_or("")
            .trim()
            .to_string()
    }

    fn build_request(url: &Url, api_key: &str) -> anyhow::Result<tokio_tungstenite::tungstenite::http::Request<()>> {
        let mut req = url
            .as_str()
            .into_client_request()
            .context("Failed to build Deepgram WebSocket request")?;
        let auth_val = HeaderValue::from_str(&format!("Token {}", api_key.trim()))
            .context("Invalid characters in Deepgram API key")?;
        req.headers_mut().insert("Authorization", auth_val);
        Ok(req)
    }
}

#[async_trait]
impl DictationProvider for DeepgramProvider {
    fn id(&self) -> &'static str {
        "deepgram"
    }

    fn supports_streaming(&self) -> bool {
        true
    }

    async fn run_streaming(
        &self,
        cfg: &DictationSettings,
        api_key: &str,
        mut audio_rx: mpsc::Receiver<Vec<u8>>,
        event_tx: mpsc::Sender<DictationEvent>,
    ) -> anyhow::Result<()> {
        let url = Self::build_listen_url(cfg)?;
        let req = Self::build_request(&url, api_key)?;

        let (ws_stream, _resp) = connect_async(req)
            .await
            .map_err(|e| anyhow!("Deepgram connection failed: {e}"))?;

        let (mut ws_sink, mut ws_source) = ws_stream.split();

        let send_task = tokio::spawn(async move {
            while let Some(chunk) = audio_rx.recv().await {
                if chunk.is_empty() {
                    continue;
                }
                if ws_sink.send(TungsteniteMsg::Binary(chunk.into())).await.is_err() {
                    break;
                }
            }
            // Flush any buffered audio and close gracefully so Deepgram emits final transcripts.
            let _ = ws_sink
                .send(TungsteniteMsg::Text(r#"{"type":"Finalize"}"#.into()))
                .await;
            let _ = ws_sink
                .send(TungsteniteMsg::Text(r#"{"type":"CloseStream"}"#.into()))
                .await;
            let _ = ws_sink.flush().await;
        });

        while let Some(msg_res) = ws_source.next().await {
            match msg_res {
                Ok(TungsteniteMsg::Text(txt)) => {
                    if let Ok(val) = serde_json::from_str::<Value>(&txt) {
                        if let Some(err_msg) = val
                            .get("err_msg")
                            .or_else(|| val.get("description"))
                            .and_then(|v| v.as_str())
                        {
                            if val.get("type").and_then(|v| v.as_str()) == Some("Error")
                                || val.get("err_msg").is_some()
                            {
                                let _ = event_tx
                                    .send(DictationEvent::Error {
                                        message: format!("Deepgram error: {err_msg}"),
                                    })
                                    .await;
                                break;
                            }
                        }

                        if val.get("type").and_then(|v| v.as_str()) == Some("Results") {
                            let transcript = val
                                .get("channel")
                                .and_then(|c| c.get("alternatives"))
                                .and_then(|a| a.as_array())
                                .and_then(|arr| arr.first())
                                .and_then(|alt| alt.get("transcript"))
                                .and_then(|t| t.as_str())
                                .unwrap_or("")
                                .trim();
                            let is_final = val
                                .get("is_final")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false);

                            if !transcript.is_empty() {
                                let ev = if is_final {
                                    DictationEvent::Final {
                                        text: transcript.to_string(),
                                    }
                                } else {
                                    DictationEvent::Interim {
                                        text: transcript.to_string(),
                                    }
                                };
                                if event_tx.send(ev).await.is_err() {
                                    break;
                                }
                            } else if is_final {
                                // Clear any lingering interim preview when Deepgram finalizes silence.
                                if event_tx
                                    .send(DictationEvent::Interim {
                                        text: String::new(),
                                    })
                                    .await
                                    .is_err()
                                {
                                    break;
                                }
                            }
                        }
                    }
                }
                Ok(TungsteniteMsg::Close(_)) => break,
                Ok(_) => {}
                Err(e) => {
                    let _ = event_tx
                        .send(DictationEvent::Error {
                            message: format!("Deepgram stream error: {e}"),
                        })
                        .await;
                    break;
                }
            }
        }

        send_task.abort();
        Ok(())
    }

    async fn transcribe_wav(
        &self,
        wav_bytes: &[u8],
        cfg: &DictationSettings,
        api_key: &str,
    ) -> anyhow::Result<String> {
        if wav_bytes.len() <= 44 {
            return Ok(String::new());
        }
        let url = Self::build_http_listen_url(cfg)?;
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(60))
            .build()?;

        let resp = client
            .post(url.clone())
            .header("Authorization", format!("Token {}", api_key.trim()))
            .header("Content-Type", "audio/wav")
            .body(wav_bytes.to_vec())
            .send()
            .await
            .with_context(|| format!("Deepgram transcription request to {} failed", url.origin().ascii_serialization()))?;

        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(anyhow!(
                "Deepgram returned {status}: {}",
                body.chars().take(300).collect::<String>()
            ));
        }

        Ok(Self::extract_prerecorded_transcript(&body))
    }

    async fn test_connection(&self, cfg: &DictationSettings, api_key: &str) -> anyhow::Result<String> {
        let url = Self::build_listen_url(cfg)?;
        let req = Self::build_request(&url, api_key)?;
        let (mut ws_stream, _resp) =
            tokio::time::timeout(std::time::Duration::from_secs(10), connect_async(req))
                .await
                .map_err(|_| anyhow!("Timed out connecting to Deepgram"))?
                .map_err(|e| anyhow!("Deepgram connection failed: {e}"))?;

        let _ = ws_stream
            .send(TungsteniteMsg::Text(r#"{"type":"CloseStream"}"#.into()))
            .await;
        let _ = ws_stream.close(None).await;

        let model = if cfg.model.trim().is_empty() {
            "nova-3"
        } else {
            cfg.model.trim()
        };
        let mode_label = match self.effective_mode(cfg) {
            DictationMode::Streaming => "streaming",
            DictationMode::Batch => "one request",
        };
        Ok(format!("Connected to Deepgram ({model} · {mode_label})"))
    }
}

// ---------------------------------------------------------------------------
// OpenAI-Compatible (Batch: OpenAI, Groq, local whisper.cpp / faster-whisper)
// ---------------------------------------------------------------------------

pub struct OpenAiCompatibleProvider;

impl OpenAiCompatibleProvider {
    pub fn resolved_base_url(cfg: &DictationSettings) -> String {
        let raw = cfg.base_url.trim().trim_end_matches('/');
        if raw.is_empty() {
            "https://api.openai.com/v1".to_string()
        } else {
            raw.to_string()
        }
    }
}

#[async_trait]
impl DictationProvider for OpenAiCompatibleProvider {
    fn id(&self) -> &'static str {
        "openai_compatible"
    }

    fn allows_empty_api_key(&self, cfg: &DictationSettings) -> bool {
        is_local_base_url(&Self::resolved_base_url(cfg))
    }

    async fn transcribe_wav(
        &self,
        wav_bytes: &[u8],
        cfg: &DictationSettings,
        api_key: &str,
    ) -> anyhow::Result<String> {
        if wav_bytes.len() <= 44 {
            return Ok(String::new());
        }
        let base = Self::resolved_base_url(cfg);
        let endpoint = format!("{base}/audio/transcriptions");
        let model = if cfg.model.trim().is_empty() {
            "whisper-1".to_string()
        } else {
            cfg.model.trim().to_string()
        };

        let file_part = reqwest::multipart::Part::bytes(wav_bytes.to_vec())
            .file_name("audio.wav")
            .mime_str("audio/wav")
            .context("Failed to build WAV multipart part")?;

        let mut form = reqwest::multipart::Form::new()
            .part("file", file_part)
            .text("model", model)
            .text("response_format", "json");

        let lang = cfg.language.trim();
        if !lang.is_empty() && lang != "multi" {
            form = form.text("language", lang.to_string());
        }

        let prompt: String = cfg
            .keyterms
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(", ");
        if !prompt.is_empty() {
            form = form.text("prompt", prompt);
        }

        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(60))
            .build()?;

        let mut req = client.post(&endpoint).multipart(form);
        if !api_key.trim().is_empty() {
            req = req.bearer_auth(api_key.trim());
        }

        let resp = req
            .send()
            .await
            .with_context(|| format!("Transcription request to {endpoint} failed"))?;

        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(anyhow!(
                "Transcription provider returned {status}: {}",
                body.chars().take(300).collect::<String>()
            ));
        }

        if let Ok(val) = serde_json::from_str::<Value>(&body) {
            if let Some(text) = val.get("text").and_then(|v| v.as_str()) {
                return Ok(text.trim().to_string());
            }
        }
        Ok(body.trim().to_string())
    }

    async fn test_connection(&self, cfg: &DictationSettings, api_key: &str) -> anyhow::Result<String> {
        let base = Self::resolved_base_url(cfg);
        let endpoint = format!("{base}/models");
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()?;
        let mut req = client.get(&endpoint);
        if !api_key.trim().is_empty() {
            req = req.bearer_auth(api_key.trim());
        }
        let resp = req
            .send()
            .await
            .with_context(|| format!("Failed to reach {endpoint}"))?;
        let status = resp.status();
        if !status.is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(anyhow!(
                "Endpoint returned {status}: {}",
                body.chars().take(200).collect::<String>()
            ));
        }
        Ok(format!("Connected to {base}"))
    }
}

// ---------------------------------------------------------------------------
// Local (in-process; live text when the selected model streams, otherwise Batch)
// ---------------------------------------------------------------------------

/// Clients show interim text on one line and cut off its end, so send only the latest words.
const PREVIEW_CHARS: usize = 48;

fn preview_tail(text: &str) -> String {
    let count = text.chars().count();
    if count <= PREVIEW_CHARS {
        return text.to_string();
    }
    let tail: String = text.chars().skip(count - PREVIEW_CHARS).collect();
    // Start at a whole word.
    let tail = tail.split_once(' ').map_or(tail.as_str(), |(_, rest)| rest);
    format!("…{tail}")
}

pub struct LocalProvider {
    stt: Arc<LocalStt>,
    session: Option<String>,
}

impl LocalProvider {
    pub fn unload_policy(cfg: &DictationSettings) -> UnloadPolicy {
        UnloadPolicy::from_secs(cfg.local_unload_timeout_secs)
    }
}

#[async_trait]
impl DictationProvider for LocalProvider {
    fn id(&self) -> &'static str {
        "local"
    }

    fn supports_streaming(&self) -> bool {
        self.stt.streams()
    }

    fn allows_empty_api_key(&self, _cfg: &DictationSettings) -> bool {
        true
    }

    /// Interim events preview the latest words; the single final event carries the whole text, from
    /// the more accurate second pass over the full recording.
    async fn run_streaming(
        &self,
        cfg: &DictationSettings,
        _api_key: &str,
        audio_rx: mpsc::Receiver<Vec<u8>>,
        event_tx: mpsc::Sender<DictationEvent>,
    ) -> anyhow::Result<()> {
        let interim_tx = event_tx.clone();
        let text = self
            .stt
            .stream(
                audio_rx,
                cfg.keyterms.clone(),
                self.session.as_deref(),
                Self::unload_policy(cfg),
                move |text| {
                    let _ = interim_tx.blocking_send(DictationEvent::Interim { text: preview_tail(&text) });
                },
            )
            .await?;
        let text = crate::services::keyterm_fix::apply(&text, &cfg.keyterms);
        if !text.is_empty() {
            let _ = event_tx.send(DictationEvent::Final { text }).await;
        }
        Ok(())
    }

    async fn transcribe_wav(
        &self,
        wav_bytes: &[u8],
        cfg: &DictationSettings,
        _api_key: &str,
    ) -> anyhow::Result<String> {
        self.stt.ensure_usable()?;
        let samples = wav_to_f32_16k(wav_bytes)
            .map_err(|e| crate::services::local_stt::LocalSttError::BadAudio(e.to_string()))?;
        let text = self
            .stt
            .transcribe(
                samples,
                cfg.keyterms.clone(),
                self.session.as_deref(),
                Self::unload_policy(cfg),
            )
            .await?;
        Ok(crate::services::keyterm_fix::apply(&text, &cfg.keyterms))
    }

    async fn transcribe_batch(
        &self,
        pcm16_16khz: &[u8],
        cfg: &DictationSettings,
        _api_key: &str,
    ) -> anyhow::Result<String> {
        let text = self
            .stt
            .transcribe(
                pcm16_to_f32(pcm16_16khz),
                cfg.keyterms.clone(),
                self.session.as_deref(),
                Self::unload_policy(cfg),
            )
            .await?;
        Ok(crate::services::keyterm_fix::apply(&text, &cfg.keyterms))
    }

    /// Reports readiness only; never loads the model.
    async fn test_connection(&self, _cfg: &DictationSettings, _api_key: &str) -> anyhow::Result<String> {
        let status = self.stt.status();
        if !status.compiled_in {
            return Err(crate::services::local_stt::LocalSttError::NotCompiled.into());
        }
        match status.state {
            "not_downloaded" | "downloading" => {
                Err(crate::services::local_stt::LocalSttError::NotDownloaded.into())
            }
            _ => Ok(format!("{} is installed and ready", status.model_label)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_deepgram_nova3_url_with_keyterms() {
        let cfg = DictationSettings {
            provider: "deepgram".to_string(),
            mode: "streaming".to_string(),
            model: "nova-3".to_string(),
            base_url: String::new(),
            language: "multi".to_string(),
            smart_format: true,
            keyterms: vec!["Workbench".to_string(), "Frontdoor".to_string()],
            ..Default::default()
        };
        let url = DeepgramProvider::build_listen_url(&cfg).unwrap();
        let s = url.as_str();
        assert!(s.starts_with("wss://api.deepgram.com/v1/listen?"));
        assert!(s.contains("model=nova-3"));
        assert!(s.contains("encoding=linear16"));
        assert!(s.contains("sample_rate=16000"));
        assert!(s.contains("language=multi"));
        assert!(s.contains("smart_format=true"));
        assert!(s.contains("keyterm=Workbench"));
        assert!(s.contains("keyterm=Frontdoor"));
    }

    #[test]
    fn builds_deepgram_http_batch_url_from_wss_base() {
        let cfg = DictationSettings {
            provider: "deepgram".to_string(),
            mode: "batch".to_string(),
            model: "nova-3".to_string(),
            base_url: "wss://dg.example.com/v1/listen".to_string(),
            language: "en".to_string(),
            smart_format: true,
            keyterms: vec!["Workbench".to_string()],
            ..Default::default()
        };
        let url = DeepgramProvider::build_http_listen_url(&cfg).unwrap();
        let s = url.as_str();
        assert!(s.starts_with("https://dg.example.com/v1/listen?"));
        assert!(s.contains("model=nova-3"));
        assert!(s.contains("smart_format=true"));
        assert!(s.contains("punctuate=true"));
        assert!(s.contains("language=en"));
        assert!(s.contains("keyterm=Workbench"));
        assert!(!s.contains("interim_results="));
    }

    #[test]
    fn resolves_effective_mode_per_provider() {
        let dg = DeepgramProvider;
        let oai = OpenAiCompatibleProvider;

        let mut cfg = DictationSettings::default();
        assert_eq!(dg.effective_mode(&cfg), DictationMode::Streaming);
        assert_eq!(oai.effective_mode(&cfg), DictationMode::Batch);

        cfg.mode = "batch".to_string();
        assert_eq!(dg.effective_mode(&cfg), DictationMode::Batch);
        assert_eq!(oai.effective_mode(&cfg), DictationMode::Batch);
    }

    #[test]
    fn local_provider_is_batch_only_and_keyless() {
        let tmp = tempfile::tempdir().unwrap();
        let stt = Arc::new(LocalStt::new(tmp.path().to_path_buf()));
        let p = get_provider_for("local", &stt, None).unwrap();
        let cfg = DictationSettings { provider: "local".into(), ..Default::default() };
        assert_eq!(p.id(), "local");
        assert!(!p.supports_streaming());
        assert!(p.allows_empty_api_key(&cfg));
        assert_eq!(p.effective_mode(&cfg), DictationMode::Batch);
        assert!(get_provider("local").is_none(), "local needs the shared engine");
        assert!(get_provider_for("deepgram", &stt, None).is_some());
    }

    #[test]
    fn tinyasr_streams_and_honours_the_mode_setting() {
        let tmp = tempfile::tempdir().unwrap();
        let models = crate::services::local_stt::LocalModels::new(tmp.path().to_path_buf());
        let p = get_provider_for("local", models.selected("tinyasr-en"), None).unwrap();
        let mut cfg = DictationSettings { provider: "local".into(), ..Default::default() };
        assert_eq!(p.effective_mode(&cfg), DictationMode::Streaming);
        cfg.mode = "batch".into();
        assert_eq!(p.effective_mode(&cfg), DictationMode::Batch);
    }

    #[test]
    fn preview_keeps_the_latest_whole_words() {
        assert_eq!(preview_tail("short text"), "short text");
        let long = "the first words are gone ".repeat(4) + "and the newest words stay visible";
        let p = preview_tail(&long);
        assert!(p.starts_with('…') && p.ends_with("and the newest words stay visible"), "{p}");
        assert!(p.chars().count() <= PREVIEW_CHARS + 1);
        assert!(long.contains(&format!(" {}", p.trim_start_matches('…'))), "starts at a word: {p}");
    }

    #[tokio::test]
    async fn local_provider_without_model_gives_clear_error() {
        let tmp = tempfile::tempdir().unwrap();
        let stt = Arc::new(LocalStt::new(tmp.path().to_path_buf()));
        let p = get_provider_for("local", &stt, None).unwrap();
        let cfg = DictationSettings { provider: "local".into(), ..Default::default() };
        let err = p.transcribe_batch(&[0u8; 640], &cfg, "").await.unwrap_err();
        let msg = err.to_string();
        assert!(
            msg.contains("download it in Settings or switch to Deepgram")
                || msg.contains("not compiled"),
            "{msg}"
        );
    }

    #[test]
    fn dictation_settings_serialize_unload_timeout() {
        let d = DictationSettings::default();
        assert_eq!(d.local_unload_timeout_secs, Some(0), "default is unload immediately");
        let v = serde_json::to_value(&d).unwrap();
        assert_eq!(v["local_unload_timeout_secs"], 0);

        // Older stored settings without the field fall back to the default.
        let legacy: DictationSettings =
            serde_json::from_str(r#"{"provider":"deepgram","model":"nova-3"}"#).unwrap();
        assert_eq!(legacy.local_unload_timeout_secs, Some(0));

        let never: DictationSettings =
            serde_json::from_str(r#"{"local_unload_timeout_secs":-1}"#).unwrap();
        assert_eq!(LocalProvider::unload_policy(&never), UnloadPolicy::Never);
        let null: DictationSettings =
            serde_json::from_str(r#"{"local_unload_timeout_secs":null}"#).unwrap();
        assert_eq!(null.local_unload_timeout_secs, None);
        assert_eq!(LocalProvider::unload_policy(&null), UnloadPolicy::Never);
        let five: DictationSettings =
            serde_json::from_str(r#"{"local_unload_timeout_secs":300}"#).unwrap();
        assert_eq!(
            LocalProvider::unload_policy(&five),
            UnloadPolicy::After(std::time::Duration::from_secs(300))
        );
        let round = serde_json::to_string(&never).unwrap();
        assert!(round.contains("\"local_unload_timeout_secs\":-1"));
    }

    #[test]
    fn extracts_deepgram_prerecorded_transcript() {
        let body = r#"{"results":{"channels":[{"alternatives":[{"transcript":"  hello world  "}]}]}}"#;
        assert_eq!(DeepgramProvider::extract_prerecorded_transcript(body), "hello world");
        assert_eq!(DeepgramProvider::extract_prerecorded_transcript("{}"), "");
    }

    #[test]
    fn wraps_pcm16_as_valid_wav_header() {
        let pcm = vec![0u8; 3200];
        let wav = wrap_pcm16_as_wav(&pcm, 16_000, 1);
        assert_eq!(wav.len(), 44 + 3200);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(&wav[12..16], b"fmt ");
        assert_eq!(&wav[36..40], b"data");
        assert_eq!(u32::from_le_bytes(wav[40..44].try_into().unwrap()), 3200);
        assert_eq!(u32::from_le_bytes(wav[24..28].try_into().unwrap()), 16_000);
    }

    #[test]
    fn detects_local_base_urls() {
        assert!(is_local_base_url("http://127.0.0.1:8080/v1"));
        assert!(is_local_base_url("http://localhost:8000/v1"));
        assert!(!is_local_base_url("https://api.openai.com/v1"));
    }
}
