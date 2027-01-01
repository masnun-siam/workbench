//! HTTP and SSE client of the Workbench daemon.
use std::time::Duration;

use futures::StreamExt;
use reqwest::{Client, Method};
use serde_json::Value;

#[derive(Debug, Clone, PartialEq)]
pub enum ApiError {
    /// Never reached the daemon.
    Offline,
    /// Sent, but no answer: the action may have happened.
    NoAnswer,
    Status(u16, String),
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Offline => write!(f, "Workbench is not reachable"),
            Self::NoAnswer => write!(f, "no answer; it may still have gone through"),
            Self::Status(401, _) => write!(f, "the auth token was refused"),
            Self::Status(_, m) => write!(f, "{m}"),
        }
    }
}

#[derive(Clone)]
pub struct Api {
    http: Client,
    base: String,
    token: Option<String>,
}

/// Percent-encodes one path segment or query value.
pub fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

impl Api {
    pub fn new(base: &str, token: Option<String>) -> anyhow::Result<Self> {
        let http = Client::builder()
            .connect_timeout(Duration::from_secs(4))
            // The token goes only where the user pointed us.
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        Ok(Self {
            http,
            base: base.trim_end_matches('/').to_string(),
            token,
        })
    }

    fn req(&self, method: Method, path: &str) -> reqwest::RequestBuilder {
        let r = self.http.request(method, format!("{}{path}", self.base));
        match &self.token {
            Some(t) => r.bearer_auth(t),
            None => r,
        }
    }

    /// One attempt; the caller decides whether trying again is safe.
    pub async fn call(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<Value, ApiError> {
        let mut r = self.req(method, path).timeout(Duration::from_secs(120));
        if let Some(b) = body {
            r = r.json(&b);
        }
        let fail = |e: reqwest::Error| {
            if e.is_connect() {
                ApiError::Offline
            } else {
                ApiError::NoAnswer
            }
        };
        let resp = r.send().await.map_err(fail)?;
        let status = resp.status();
        let bytes = resp.bytes().await.map_err(fail)?;
        let val: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        if status.is_success() {
            return Ok(val);
        }
        let msg = val
            .get("error")
            .and_then(Value::as_str)
            .filter(|m| !m.is_empty());
        Err(ApiError::Status(
            status.as_u16(),
            msg.map_or_else(|| format!("HTTP {status}"), str::to_string),
        ))
    }

    pub async fn get(&self, path: &str) -> Result<Value, ApiError> {
        self.call(Method::GET, path, None).await
    }

    /// Follows an SSE endpoint for ever, reconnecting with backoff. `on` gets `Some(data)` per
    /// event and `None` when the connection drops; it returns false to stop.
    pub async fn stream(&self, path: &str, mut on: impl FnMut(Option<Value>) -> bool) {
        let mut wait = 1;
        loop {
            if let Ok(resp) = self
                .req(Method::GET, path)
                .send()
                .await
                .and_then(|r| r.error_for_status())
            {
                let mut body = resp.bytes_stream();
                let mut sse = Sse::default();
                // The daemon sends a keep-alive at least every 25 s: silence means a dead link.
                while let Ok(Some(Ok(chunk))) =
                    tokio::time::timeout(Duration::from_secs(60), body.next()).await
                {
                    wait = 1;
                    for data in sse.feed(&chunk) {
                        if let Ok(v) = serde_json::from_str(&data)
                            && !on(Some(v))
                        {
                            return;
                        }
                    }
                }
            }
            if !on(None) {
                return;
            }
            tokio::time::sleep(Duration::from_secs(wait)).await;
            wait = (wait * 2).min(15);
        }
    }
}

/// Incremental SSE parser: bytes in, `data` payloads out.
#[derive(Default)]
pub struct Sse {
    buf: Vec<u8>,
    data: Vec<String>,
}

impl Sse {
    pub fn feed(&mut self, chunk: &[u8]) -> Vec<String> {
        let mut out = vec![];
        self.buf.extend_from_slice(chunk);
        let mut start = 0;
        while let Some(n) = self.buf[start..].iter().position(|b| *b == b'\n') {
            let l = String::from_utf8_lossy(&self.buf[start..start + n]);
            let l = l.trim_end_matches('\r');
            if l.is_empty() {
                if !self.data.is_empty() {
                    out.push(std::mem::take(&mut self.data).join("\n"));
                }
            } else if let Some(d) = l.strip_prefix("data:") {
                self.data.push(d.strip_prefix(' ').unwrap_or(d).to_string());
            }
            start += n + 1;
        }
        self.buf.drain(..start);
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sse_survives_any_chunking() {
        let raw =
            "data: {\"a\":\"é\"}\n\n: keep-alive\n\ndata: x\r\ndata: y\r\n\r\ndata: cut".as_bytes();
        for size in 1..raw.len() {
            let mut p = Sse::default();
            let got: Vec<String> = raw.chunks(size).flat_map(|c| p.feed(c)).collect();
            assert_eq!(got, ["{\"a\":\"é\"}", "x\ny"], "chunk size {size}");
        }
    }

    #[test]
    fn encodes_segments() {
        assert_eq!(enc("box/t7 é"), "box%2Ft7%20%C3%A9");
    }
}
