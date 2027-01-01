//! Local, in-process speech-to-text for dictation.
//!
//! [`LocalModels`] in `AppState` holds one [`LocalStt`] per selectable model. Its engine is loaded when a dictation session starts
//! ([`LocalStt::begin_session`], called by the client in parallel with recording), awaited by the
//! transcription if the load is still in flight, ref-counted by active sessions and in-flight
//! transcriptions, and unloaded once nothing is using it and the configured idle timeout elapses.
//! Inference runs one at a time on the blocking pool.

pub mod audio;
pub mod model;
#[cfg(feature = "local-stt")]
mod parakeet;
#[cfg(feature = "local-stt")]
mod tiny;

use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{Arc, Mutex as StdMutex, MutexGuard},
    time::Duration,
};

use serde::Serialize;
use tokio::sync::{mpsc, watch};

use self::model::{ModelSpec, LOCAL_MODELS};
#[cfg(feature = "local-stt")]
use self::model::EngineKind;

/// A leased session that never reaches `transcribe`/`release` (client crashed, tab closed) is
/// reclaimed after this long: the 5-minute recording cap plus headroom for upload + inference.
pub const DEFAULT_LEASE_TTL: Duration = Duration::from_secs(6 * 60);

#[derive(Debug, thiserror::Error)]
pub enum LocalSttError {
    #[error("Local dictation is not compiled into this Workbench build (enable the `local-stt` cargo feature) — switch to Deepgram or rebuild with it")]
    NotCompiled,
    #[error("Local model not downloaded — download it in Settings or switch to Deepgram")]
    NotDownloaded,
    #[error("{0}")]
    Busy(String),
    #[error("Unsupported audio: {0}")]
    BadAudio(String),
}

/// A loaded speech model. Implementations are driven from the blocking pool, one at a time.
pub trait SttEngine: Send {
    /// `hints` are the user's keyterms; engines that cannot be biased ignore them.
    fn transcribe(&mut self, samples: &[f32], hints: &[String]) -> anyhow::Result<String>;

    /// The live-text side of the engine, if it has one.
    fn streaming(&self) -> Option<Arc<dyn StreamingEngine>> {
        None
    }
}

/// Live transcription. Shared and read-only, so several recordings can run at once.
pub trait StreamingEngine: Send + Sync {
    /// Blocking: consume 16 kHz mono PCM16 until the channel closes, reporting the whole text so
    /// far through `on_interim`, and return the final text.
    fn run(
        &self,
        audio: mpsc::Receiver<Vec<u8>>,
        hints: &[String],
        on_interim: &mut dyn FnMut(String),
    ) -> anyhow::Result<String>;
}

/// Builds an engine from the model files on disk. A seam so lifecycle tests can use a fake.
pub trait EngineLoader: Send + Sync {
    fn compiled_in(&self) -> bool;
    fn load(&self, spec: &ModelSpec, dir: &Path) -> anyhow::Result<Box<dyn SttEngine>>;
    /// One-time work after a verified download that makes later loads cheaper. Blocking; a
    /// failure is non-fatal because `load` redoes it (or falls back to the raw files).
    fn prepare(&self, _spec: &ModelSpec, _dir: &Path) -> anyhow::Result<()> {
        Ok(())
    }
}

/// Used when the `local-stt` feature is off.
#[cfg_attr(feature = "local-stt", allow(dead_code))]
struct NullLoader;

impl EngineLoader for NullLoader {
    fn compiled_in(&self) -> bool {
        false
    }
    fn load(&self, _spec: &ModelSpec, _dir: &Path) -> anyhow::Result<Box<dyn SttEngine>> {
        Err(LocalSttError::NotCompiled.into())
    }
}

#[cfg_attr(not(feature = "local-stt"), allow(unused_variables))]
fn default_loader(spec: &ModelSpec) -> Arc<dyn EngineLoader> {
    #[cfg(feature = "local-stt")]
    {
        match spec.engine {
            EngineKind::ParakeetTdtV3Int8 => Arc::new(parakeet::ParakeetLoader),
            EngineKind::TinyAsr => Arc::new(tiny::TinyLoader),
        }
    }
    #[cfg(not(feature = "local-stt"))]
    {
        Arc::new(NullLoader)
    }
}

/// What to do with the loaded engine once no session or transcription is using it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnloadPolicy {
    Never,
    Immediately,
    After(Duration),
}

impl UnloadPolicy {
    /// `None` or a negative value means never; `0` immediately; otherwise seconds.
    pub fn from_secs(secs: Option<i64>) -> Self {
        match secs {
            None => UnloadPolicy::Never,
            Some(s) if s < 0 => UnloadPolicy::Never,
            Some(0) => UnloadPolicy::Immediately,
            Some(s) => UnloadPolicy::After(Duration::from_secs(s as u64)),
        }
    }
}

#[derive(Clone)]
enum LoadPhase {
    Pending,
    Done,
    Failed(String),
}

type SharedEngine = Arc<StdMutex<Box<dyn SttEngine>>>;

enum Slot {
    Unloaded,
    Loading(watch::Receiver<LoadPhase>),
    Loaded(SharedEngine),
}

#[derive(Default)]
struct DownloadState {
    active: bool,
    downloaded: u64,
    error: Option<String>,
}

struct State {
    slot: Slot,
    load_gen: u64,
    /// Open session leases plus in-flight transcriptions.
    active: usize,
    leases: HashSet<String>,
    /// Bumped on every use; an idle-unload timer only fires if its generation is still current.
    timer_gen: u64,
    policy: UnloadPolicy,
    download: DownloadState,
}

struct Inner {
    loader: Arc<dyn EngineLoader>,
    spec: &'static ModelSpec,
    models_dir: PathBuf,
    lease_ttl: Duration,
    state: StdMutex<State>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LocalModelStatus {
    /// `not_compiled | not_downloaded | downloading | ready | loading | loaded`
    pub state: &'static str,
    pub compiled_in: bool,
    pub model_id: &'static str,
    pub model_label: &'static str,
    /// Shows live text while the user speaks.
    pub streaming: bool,
    pub size_bytes: u64,
    /// 0..=1 while downloading.
    pub progress: Option<f64>,
    pub downloaded_bytes: u64,
    pub error: Option<String>,
}

#[derive(Clone)]
pub struct LocalStt {
    inner: Arc<Inner>,
}

/// Drops the in-flight transcription (and its session lease) from the ref-count on every exit path.
struct UseGuard {
    inner: Arc<Inner>,
    session: Option<String>,
    policy: UnloadPolicy,
}

impl Drop for UseGuard {
    fn drop(&mut self) {
        self.inner
            .release(self.session.as_deref(), true, Some(self.policy));
    }
}

/// Drop a taken-out engine off the lock and off the async worker (freeing hundreds of MB can stall).
fn discard(slot: Option<Slot>) {
    let Some(slot) = slot else { return };
    if tokio::runtime::Handle::try_current().is_ok() {
        tokio::task::spawn_blocking(move || drop(slot));
    } else {
        drop(slot);
    }
}

impl Inner {
    fn st(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn precheck(&self) -> Result<(), LocalSttError> {
        if !self.loader.compiled_in() {
            return Err(LocalSttError::NotCompiled);
        }
        if !self.spec.is_present(&self.models_dir) {
            return Err(LocalSttError::NotDownloaded);
        }
        Ok(())
    }

    /// Start loading if nothing is loaded or loading. Caller holds the state lock.
    fn ensure_loading(self: &Arc<Self>, st: &mut State) {
        if !matches!(st.slot, Slot::Unloaded) {
            return;
        }
        st.load_gen += 1;
        let gen = st.load_gen;
        let (tx, rx) = watch::channel(LoadPhase::Pending);
        st.slot = Slot::Loading(rx);

        let inner = Arc::clone(self);
        tokio::spawn(async move {
            let loader = Arc::clone(&inner.loader);
            let spec = inner.spec;
            let dir = spec.dir(&inner.models_dir);
            let started = std::time::Instant::now();
            let res = tokio::task::spawn_blocking(move || loader.load(spec, &dir)).await;
            let res = match res {
                Ok(r) => r.map_err(|e| format!("{e:#}")),
                Err(e) => Err(format!("Local model load task failed: {e}")),
            };
            let mut dropped = None;
            {
                let mut st = inner.st();
                if st.load_gen != gen || !matches!(st.slot, Slot::Loading(_)) {
                    return;
                }
                match res {
                    Ok(engine) => {
                        tracing::info!(elapsed_ms = started.elapsed().as_millis() as u64, "local STT model loaded");
                        st.slot = Slot::Loaded(Arc::new(StdMutex::new(engine)));
                        // Warmed but already abandoned: apply the idle policy right away.
                        dropped = inner.evaluate_idle(&mut st);
                        tx.send_replace(LoadPhase::Done);
                    }
                    Err(msg) => {
                        tracing::warn!(error = %msg, "local STT model failed to load");
                        st.slot = Slot::Unloaded;
                        tx.send_replace(LoadPhase::Failed(msg));
                    }
                }
            }
            discard(dropped);
        });
    }

    /// Apply the unload policy if nothing is using a loaded engine. Returns an engine to drop
    /// outside the lock. Caller holds the state lock.
    fn evaluate_idle(self: &Arc<Self>, st: &mut State) -> Option<Slot> {
        if st.active > 0 || !matches!(st.slot, Slot::Loaded(_)) {
            return None;
        }
        match st.policy {
            UnloadPolicy::Never => None,
            UnloadPolicy::Immediately => {
                st.timer_gen += 1;
                Some(std::mem::replace(&mut st.slot, Slot::Unloaded))
            }
            UnloadPolicy::After(delay) => {
                st.timer_gen += 1;
                let gen = st.timer_gen;
                let inner = Arc::clone(self);
                tokio::spawn(async move {
                    tokio::time::sleep(delay).await;
                    let dropped = {
                        let mut st = inner.st();
                        if st.timer_gen == gen && st.active == 0 && matches!(st.slot, Slot::Loaded(_)) {
                            Some(std::mem::replace(&mut st.slot, Slot::Unloaded))
                        } else {
                            None
                        }
                    };
                    discard(dropped);
                });
                None
            }
        }
    }

    fn release(self: &Arc<Self>, lease: Option<&str>, inflight: bool, policy: Option<UnloadPolicy>) {
        let dropped = {
            let mut st = self.st();
            if let Some(p) = policy {
                st.policy = p;
            }
            if let Some(id) = lease {
                if st.leases.remove(id) {
                    st.active = st.active.saturating_sub(1);
                }
            }
            if inflight {
                st.active = st.active.saturating_sub(1);
            }
            self.evaluate_idle(&mut st)
        };
        discard(dropped);
    }
}

/// Every selectable local model. Each loads on demand, so only the one in use takes memory.
pub struct LocalModels(Vec<Arc<LocalStt>>);

impl LocalModels {
    pub fn new(models_dir: PathBuf) -> Self {
        Self(
            LOCAL_MODELS
                .iter()
                .map(|&spec| {
                    Arc::new(LocalStt::with_loader(
                        models_dir.clone(),
                        spec,
                        default_loader(spec),
                        DEFAULT_LEASE_TTL,
                    ))
                })
                .collect(),
        )
    }

    /// The model with this id.
    pub fn find(&self, id: &str) -> Option<&Arc<LocalStt>> {
        self.0.iter().find(|m| m.model_id() == id)
    }

    /// The model the settings select; an empty or unknown id means the default.
    pub fn selected(&self, id: &str) -> &Arc<LocalStt> {
        self.find(id).unwrap_or(&self.0[0])
    }

    pub fn statuses(&self) -> Vec<LocalModelStatus> {
        self.0.iter().map(|m| m.status()).collect()
    }

    /// Release a lease whichever model holds it (the selection may have changed meanwhile).
    pub fn release_session(&self, session: &str, policy: UnloadPolicy) {
        for m in self.0.iter().filter(|m| m.holds(session)) {
            m.release_session(session, policy);
        }
    }

    /// Free idle engines other than the selected one, e.g. after the user picks another model.
    pub fn unload_unselected(&self, id: &str) {
        let keep = self.selected(id).model_id();
        for m in self.0.iter().filter(|m| m.model_id() != keep) {
            m.unload_if_idle();
        }
    }
}

impl LocalStt {
    #[cfg(test)]
    pub fn new(models_dir: PathBuf) -> Self {
        let spec = LOCAL_MODELS[0];
        Self::with_loader(models_dir, spec, default_loader(spec), DEFAULT_LEASE_TTL)
    }

    pub fn with_loader(
        models_dir: PathBuf,
        spec: &'static ModelSpec,
        loader: Arc<dyn EngineLoader>,
        lease_ttl: Duration,
    ) -> Self {
        Self {
            inner: Arc::new(Inner {
                loader,
                spec,
                models_dir,
                lease_ttl,
                state: StdMutex::new(State {
                    slot: Slot::Unloaded,
                    load_gen: 0,
                    active: 0,
                    leases: HashSet::new(),
                    timer_gen: 0,
                    policy: UnloadPolicy::Immediately,
                    download: DownloadState::default(),
                }),
            }),
        }
    }

    pub fn model_id(&self) -> &'static str {
        self.inner.spec.id
    }

    pub fn streams(&self) -> bool {
        self.inner.spec.streams()
    }

    fn holds(&self, session: &str) -> bool {
        self.inner.st().leases.contains(session)
    }

    /// Drop a loaded engine nobody is using. One still in use, or still loading, is later freed
    /// by its own unload policy.
    fn unload_if_idle(&self) {
        let dropped = {
            let mut st = self.inner.st();
            if st.active > 0 || !matches!(st.slot, Slot::Loaded(_)) {
                return;
            }
            st.timer_gen += 1;
            std::mem::replace(&mut st.slot, Slot::Unloaded)
        };
        discard(Some(dropped));
    }

    /// Model files are on disk and the engine is compiled in.
    pub fn is_usable(&self) -> bool {
        self.inner.precheck().is_ok()
    }

    /// Like [`is_usable`](Self::is_usable) but with the user-facing reason.
    pub fn ensure_usable(&self) -> Result<(), LocalSttError> {
        self.inner.precheck()
    }

    pub fn status(&self) -> LocalModelStatus {
        let inner = &self.inner;
        let spec = inner.spec;
        let compiled_in = inner.loader.compiled_in();
        let present = spec.is_present(&inner.models_dir);
        let st = inner.st();
        let total = spec.total_bytes();
        let state = if !compiled_in {
            "not_compiled"
        } else if st.download.active {
            "downloading"
        } else if !present {
            "not_downloaded"
        } else {
            match st.slot {
                Slot::Loaded(_) => "loaded",
                Slot::Loading(_) => "loading",
                Slot::Unloaded => "ready",
            }
        };
        LocalModelStatus {
            state,
            compiled_in,
            model_id: spec.id,
            model_label: spec.label,
            streaming: spec.streams(),
            size_bytes: total,
            progress: (state == "downloading" && total > 0)
                .then(|| (st.download.downloaded as f64 / total as f64).clamp(0.0, 1.0)),
            downloaded_bytes: if state == "downloading" { st.download.downloaded } else { 0 },
            error: st.download.error.clone(),
        }
    }

    /// Open a dictation session: start loading the model in the background and hold it loaded
    /// until [`release_session`](Self::release_session), a transcription that names the session,
    /// or the lease TTL. Returns the session id.
    pub fn begin_session(&self, policy: UnloadPolicy) -> Result<String, LocalSttError> {
        let inner = &self.inner;
        inner.precheck()?;
        let id = uuid::Uuid::new_v4().to_string();
        {
            let mut st = inner.st();
            st.policy = policy;
            st.timer_gen += 1;
            st.active += 1;
            st.leases.insert(id.clone());
            inner.ensure_loading(&mut st);
        }
        let weak_inner = Arc::clone(inner);
        let lease = id.clone();
        let ttl = inner.lease_ttl;
        tokio::spawn(async move {
            tokio::time::sleep(ttl).await;
            weak_inner.release(Some(&lease), false, None);
        });
        Ok(id)
    }

    /// Release a session lease (recording cancelled). Unknown or already-released ids are a no-op.
    pub fn release_session(&self, session: &str, policy: UnloadPolicy) {
        self.inner.release(Some(session), false, Some(policy));
    }

    /// Transcribe 16 kHz mono samples, awaiting an in-flight load if needed.
    pub async fn transcribe(
        &self,
        samples: Vec<f32>,
        hints: Vec<String>,
        session: Option<&str>,
        policy: UnloadPolicy,
    ) -> anyhow::Result<String> {
        self.inner.precheck()?;
        if samples.is_empty() {
            return Ok(String::new());
        }
        let (_guard, engine) = self.acquire(session, policy).await?;
        let text = tokio::task::spawn_blocking(move || {
            let mut eng = engine.lock().unwrap_or_else(|p| p.into_inner());
            eng.transcribe(&samples, &hints)
        })
        .await
        .map_err(|e| anyhow::anyhow!("Local transcription task failed: {e}"))??;
        Ok(text)
    }

    /// Transcribe live: PCM16 chunks in until the channel closes, the text so far out through
    /// `on_interim` (called from a blocking thread), the final text as the result.
    pub async fn stream(
        &self,
        audio: mpsc::Receiver<Vec<u8>>,
        hints: Vec<String>,
        session: Option<&str>,
        policy: UnloadPolicy,
        mut on_interim: impl FnMut(String) + Send + 'static,
    ) -> anyhow::Result<String> {
        self.inner.precheck()?;
        let (_guard, engine) = self.acquire(session, policy).await?;
        let live = engine
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .streaming()
            .ok_or_else(|| anyhow::anyhow!("This local model does not support live text"))?;
        tokio::task::spawn_blocking(move || live.run(audio, &hints, &mut on_interim))
            .await
            .map_err(|e| anyhow::anyhow!("Local transcription task failed: {e}"))?
    }

    /// Count a use of the engine, loading it or awaiting an in-flight load. The guard ends the
    /// use (and the session lease) when dropped.
    async fn acquire(
        &self,
        session: Option<&str>,
        policy: UnloadPolicy,
    ) -> anyhow::Result<(UseGuard, SharedEngine)> {
        let inner = &self.inner;
        let mut wait: Option<watch::Receiver<LoadPhase>> = None;
        let mut ready: Option<SharedEngine> = None;
        {
            let mut st = inner.st();
            st.policy = policy;
            st.timer_gen += 1;
            st.active += 1;
            inner.ensure_loading(&mut st);
            match &st.slot {
                Slot::Loaded(e) => ready = Some(Arc::clone(e)),
                Slot::Loading(rx) => wait = Some(rx.clone()),
                Slot::Unloaded => {}
            }
        }
        // From here every exit path releases the in-flight count (and the session lease).
        let guard = UseGuard {
            inner: Arc::clone(inner),
            session: session.map(str::to_string),
            policy,
        };

        let engine = match (ready, wait) {
            (Some(e), _) => e,
            (None, Some(mut rx)) => {
                let phase = rx
                    .wait_for(|p| !matches!(p, LoadPhase::Pending))
                    .await
                    .map(|p| p.clone())
                    .map_err(|_| anyhow::anyhow!("Local model load was interrupted"))?;
                if let LoadPhase::Failed(msg) = phase {
                    return Err(anyhow::anyhow!("Local model failed to load: {msg}"));
                }
                match &inner.st().slot {
                    Slot::Loaded(e) => Arc::clone(e),
                    _ => return Err(anyhow::anyhow!("Local model is not loaded")),
                }
            }
            (None, None) => return Err(anyhow::anyhow!("Local model is not loaded")),
        };

        Ok((guard, engine))
    }

    /// Kick off the verified model download in the background.
    pub fn start_download(&self) -> Result<(), LocalSttError> {
        let inner = &self.inner;
        if !inner.loader.compiled_in() {
            return Err(LocalSttError::NotCompiled);
        }
        if inner.spec.is_present(&inner.models_dir) {
            return Err(LocalSttError::Busy("Model is already downloaded".into()));
        }
        {
            let mut st = inner.st();
            if st.download.active {
                return Err(LocalSttError::Busy("Download already in progress".into()));
            }
            st.download = DownloadState { active: true, downloaded: 0, error: None };
        }
        let inner = Arc::clone(inner);
        tokio::spawn(async move {
            let progress_inner = Arc::clone(&inner);
            let on_progress: Arc<dyn Fn(u64) + Send + Sync> = Arc::new(move |n| {
                progress_inner.st().download.downloaded = n;
            });
            let res = model::download_model(inner.spec, &inner.models_dir, on_progress).await;
            if res.is_ok() {
                // Still "downloading" while the graphs are pre-optimized (a few seconds, once).
                let loader = Arc::clone(&inner.loader);
                let spec = inner.spec;
                let dir = spec.dir(&inner.models_dir);
                match tokio::task::spawn_blocking(move || loader.prepare(spec, &dir)).await {
                    Ok(Ok(())) => {}
                    Ok(Err(e)) => tracing::warn!(error = %format!("{e:#}"), "local STT model preparation failed; will retry on first load"),
                    Err(e) => tracing::warn!(error = %e, "local STT model preparation task failed"),
                }
            }
            let mut st = inner.st();
            st.download.active = false;
            match res {
                Ok(()) => tracing::info!(model = inner.spec.id, "local STT model downloaded"),
                Err(e) => {
                    tracing::warn!(error = %format!("{e:#}"), "local STT model download failed");
                    st.download.error = Some(format!("{e:#}"));
                }
            }
        });
        Ok(())
    }

    /// Delete the model files. Refused while downloading or while a session is using the model.
    pub fn delete_model(&self) -> Result<(), LocalSttError> {
        let inner = &self.inner;
        let dropped = {
            let mut st = inner.st();
            if st.download.active {
                return Err(LocalSttError::Busy("Download in progress".into()));
            }
            if st.active > 0 || matches!(st.slot, Slot::Loading(_)) {
                return Err(LocalSttError::Busy(
                    "Model is in use by a dictation session; try again in a moment".into(),
                ));
            }
            st.download.error = None;
            st.timer_gen += 1;
            Some(std::mem::replace(&mut st.slot, Slot::Unloaded))
        };
        discard(dropped);
        let dir = inner.spec.dir(&inner.models_dir);
        if dir.exists() {
            std::fs::remove_dir_all(&dir)
                .map_err(|e| LocalSttError::Busy(format!("Failed to delete model: {e}")))?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
