use std::{
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc, Arc, Mutex,
    },
    time::Duration,
};

use super::{
    model::{EngineKind, ModelFile, ModelSpec},
    EngineLoader, LocalModels, LocalSttError, LocalStt, StreamingEngine, SttEngine, UnloadPolicy, DEFAULT_LEASE_TTL,
};

static FILES: [ModelFile; 1] =
    [ModelFile { name: "a.bin", url: "https://example.invalid/a.bin", sha256: "", size: 3 }];
static SPEC: ModelSpec = ModelSpec {
    id: "fake-model",
    label: "Fake",
    dir_name: "fake-model",
    engine: EngineKind::ParakeetTdtV3Int8,
    files: &FILES,
};

#[derive(Default)]
struct FakeLoader {
    loads: AtomicUsize,
    live_engines: Arc<AtomicUsize>,
    gate: Mutex<Option<mpsc::Receiver<()>>>,
    fail_next: AtomicBool,
    not_compiled: AtomicBool,
    max_concurrent: Arc<AtomicUsize>,
    running: Arc<AtomicUsize>,
}

struct FakeEngine {
    live: Arc<AtomicUsize>,
    running: Arc<AtomicUsize>,
    max: Arc<AtomicUsize>,
}

impl Drop for FakeEngine {
    fn drop(&mut self) {
        self.live.fetch_sub(1, Ordering::SeqCst);
    }
}

impl SttEngine for FakeEngine {
    fn transcribe(&mut self, samples: &[f32], _hints: &[String]) -> anyhow::Result<String> {
        let now = self.running.fetch_add(1, Ordering::SeqCst) + 1;
        self.max.fetch_max(now, Ordering::SeqCst);
        std::thread::sleep(Duration::from_millis(20));
        self.running.fetch_sub(1, Ordering::SeqCst);
        Ok(format!("heard {} samples", samples.len()))
    }

    fn streaming(&self) -> Option<Arc<dyn StreamingEngine>> {
        Some(Arc::new(FakeLive))
    }
}

struct FakeLive;

impl StreamingEngine for FakeLive {
    fn run(
        &self,
        mut audio: tokio::sync::mpsc::Receiver<Vec<u8>>,
        hints: &[String],
        on_interim: &mut dyn FnMut(String),
    ) -> anyhow::Result<String> {
        let mut bytes = 0;
        while let Some(chunk) = audio.blocking_recv() {
            bytes += chunk.len();
            on_interim(format!("{bytes}"));
        }
        Ok(format!("final {bytes} {}", hints.join(",")))
    }
}

impl EngineLoader for FakeLoader {
    fn compiled_in(&self) -> bool {
        !self.not_compiled.load(Ordering::SeqCst)
    }
    fn load(&self, _spec: &ModelSpec, _dir: &std::path::Path) -> anyhow::Result<Box<dyn SttEngine>> {
        self.loads.fetch_add(1, Ordering::SeqCst);
        if let Some(rx) = self.gate.lock().unwrap().as_ref() {
            let _ = rx.recv();
        }
        if self.fail_next.swap(false, Ordering::SeqCst) {
            anyhow::bail!("boom");
        }
        self.live_engines.fetch_add(1, Ordering::SeqCst);
        Ok(Box::new(FakeEngine {
            live: Arc::clone(&self.live_engines),
            running: Arc::clone(&self.running),
            max: Arc::clone(&self.max_concurrent),
        }))
    }
}

struct Fixture {
    stt: LocalStt,
    loader: Arc<FakeLoader>,
    _tmp: tempfile::TempDir,
}

fn fixture_with(downloaded: bool, lease_ttl: Duration) -> Fixture {
    let tmp = tempfile::tempdir().unwrap();
    if downloaded {
        std::fs::create_dir_all(SPEC.dir(tmp.path())).unwrap();
        std::fs::write(SPEC.dir(tmp.path()).join("a.bin"), b"abc").unwrap();
    }
    let loader = Arc::new(FakeLoader::default());
    let stt = LocalStt::with_loader(tmp.path().to_path_buf(), &SPEC, loader.clone(), lease_ttl);
    Fixture { stt, loader, _tmp: tmp }
}

fn fixture() -> Fixture {
    fixture_with(true, DEFAULT_LEASE_TTL)
}

async fn wait_state(stt: &LocalStt, want: &str) {
    for _ in 0..200 {
        if stt.status().state == want {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("status never became {want}, is {}", stt.status().state);
}

/// The engine is freed on the blocking pool right after the slot is cleared.
async fn wait_engines_freed(loader: &FakeLoader) {
    for _ in 0..200 {
        if loader.live_engines.load(Ordering::SeqCst) == 0 {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("engine was never dropped");
}

const IMMEDIATE: UnloadPolicy = UnloadPolicy::Immediately;

#[tokio::test]
async fn warm_starts_loading_and_transcribe_awaits_the_inflight_load() {
    let f = fixture();
    let (gate_tx, gate_rx) = mpsc::channel();
    *f.loader.gate.lock().unwrap() = Some(gate_rx);

    let session = f.stt.begin_session(IMMEDIATE).unwrap();
    wait_state(&f.stt, "loading").await;
    assert_eq!(f.stt.status().state, "loading");

    let stt = f.stt.clone();
    let sid = session.clone();
    let task = tokio::spawn(async move { stt.transcribe(vec![0.0; 160], Vec::new(), Some(&sid), IMMEDIATE).await });
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(!task.is_finished(), "transcribe must wait for the load");

    gate_tx.send(()).unwrap();
    assert_eq!(task.await.unwrap().unwrap(), "heard 160 samples");
    assert_eq!(f.loader.loads.load(Ordering::SeqCst), 1, "one load for warm + transcribe");
    // Session lease was consumed by the transcription and policy is immediate.
    wait_state(&f.stt, "ready").await;
    wait_engines_freed(&f.loader).await;
}

#[tokio::test]
async fn transcribe_without_warm_loads_on_demand_then_unloads_immediately() {
    let f = fixture();
    let out = f.stt.transcribe(vec![0.1; 10], Vec::new(), None, IMMEDIATE).await.unwrap();
    assert_eq!(out, "heard 10 samples");
    assert_eq!(f.stt.status().state, "ready");
}

#[tokio::test]
async fn unload_waits_for_all_active_sessions() {
    let f = fixture();
    let a = f.stt.begin_session(IMMEDIATE).unwrap();
    let b = f.stt.begin_session(IMMEDIATE).unwrap();
    wait_state(&f.stt, "loaded").await;
    assert_eq!(f.loader.loads.load(Ordering::SeqCst), 1, "sessions share one engine");

    f.stt.release_session(&a, IMMEDIATE);
    assert_eq!(f.stt.status().state, "loaded", "still referenced by session b");

    // Releasing an id twice must not double-decrement.
    f.stt.release_session(&a, IMMEDIATE);
    assert_eq!(f.stt.status().state, "loaded");

    f.stt.release_session(&b, IMMEDIATE);
    assert_eq!(f.stt.status().state, "ready");
    wait_engines_freed(&f.loader).await;
}

#[tokio::test]
async fn never_policy_keeps_model_loaded() {
    let f = fixture();
    f.stt.transcribe(vec![0.0; 8], Vec::new(), None, UnloadPolicy::Never).await.unwrap();
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(f.stt.status().state, "loaded");
    f.stt.transcribe(vec![0.0; 8], Vec::new(), None, UnloadPolicy::Never).await.unwrap();
    assert_eq!(f.loader.loads.load(Ordering::SeqCst), 1, "second use reuses the loaded engine");
}

#[tokio::test]
async fn timed_policy_unloads_after_idle_and_use_resets_the_timer() {
    let f = fixture();
    let policy = UnloadPolicy::After(Duration::from_millis(300));
    f.stt.transcribe(vec![0.0; 8], Vec::new(), None, policy).await.unwrap();
    assert_eq!(f.stt.status().state, "loaded");

    tokio::time::sleep(Duration::from_millis(200)).await;
    f.stt.transcribe(vec![0.0; 8], Vec::new(), None, policy).await.unwrap(); // resets the timer
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(f.stt.status().state, "loaded", "timer restarted by the second use");
    assert_eq!(f.loader.loads.load(Ordering::SeqCst), 1);

    wait_state(&f.stt, "ready").await;
    wait_engines_freed(&f.loader).await;
}

#[tokio::test]
async fn timed_policy_does_not_unload_while_a_session_is_open() {
    let f = fixture();
    let policy = UnloadPolicy::After(Duration::from_millis(100));
    let s = f.stt.begin_session(policy).unwrap();
    wait_state(&f.stt, "loaded").await;
    tokio::time::sleep(Duration::from_millis(250)).await;
    assert_eq!(f.stt.status().state, "loaded");
    f.stt.release_session(&s, policy);
    wait_state(&f.stt, "ready").await;
}

#[tokio::test]
async fn abandoned_warm_unloads_once_load_completes() {
    let f = fixture();
    let (gate_tx, gate_rx) = mpsc::channel();
    *f.loader.gate.lock().unwrap() = Some(gate_rx);
    let s = f.stt.begin_session(IMMEDIATE).unwrap();
    wait_state(&f.stt, "loading").await;
    f.stt.release_session(&s, IMMEDIATE); // recording cancelled mid-load
    gate_tx.send(()).unwrap();
    wait_state(&f.stt, "ready").await;
    wait_engines_freed(&f.loader).await;
}

#[tokio::test]
async fn leaked_session_lease_expires() {
    let f = fixture_with(true, Duration::from_millis(100));
    let _s = f.stt.begin_session(IMMEDIATE).unwrap();
    wait_state(&f.stt, "loaded").await;
    wait_state(&f.stt, "ready").await;
}

#[tokio::test]
async fn inference_runs_one_at_a_time() {
    let f = fixture();
    let _s = f.stt.begin_session(UnloadPolicy::Never).unwrap();
    let mut tasks = Vec::new();
    for _ in 0..4 {
        let stt = f.stt.clone();
        tasks.push(tokio::spawn(async move {
            stt.transcribe(vec![0.0; 4], Vec::new(), None, UnloadPolicy::Never).await
        }));
    }
    for t in tasks {
        t.await.unwrap().unwrap();
    }
    assert_eq!(f.loader.max_concurrent.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn load_failure_is_reported_and_retried_on_next_use() {
    let f = fixture();
    f.loader.fail_next.store(true, Ordering::SeqCst);
    let err = f.stt.transcribe(vec![0.0; 4], Vec::new(), None, IMMEDIATE).await.unwrap_err();
    assert!(err.to_string().contains("boom"), "{err}");
    assert_eq!(f.stt.status().state, "ready");
    assert_eq!(f.stt.transcribe(vec![0.0; 4], Vec::new(), None, IMMEDIATE).await.unwrap(), "heard 4 samples");
}

#[tokio::test]
async fn missing_model_and_missing_feature_give_clear_errors() {
    let f = fixture_with(false, DEFAULT_LEASE_TTL);
    assert_eq!(f.stt.status().state, "not_downloaded");
    let err = f.stt.begin_session(IMMEDIATE).unwrap_err();
    assert!(matches!(err, LocalSttError::NotDownloaded));
    assert!(err.to_string().contains("download it in Settings or switch to Deepgram"));
    let err = f.stt.transcribe(vec![0.0; 4], Vec::new(), None, IMMEDIATE).await.unwrap_err();
    assert!(err.downcast_ref::<LocalSttError>().is_some());
    assert_eq!(f.loader.loads.load(Ordering::SeqCst), 0, "never silently loads without a model");

    let g = fixture();
    g.loader.not_compiled.store(true, Ordering::SeqCst);
    assert_eq!(g.stt.status().state, "not_compiled");
    assert!(!g.stt.status().compiled_in);
    assert!(matches!(g.stt.begin_session(IMMEDIATE), Err(LocalSttError::NotCompiled)));
    assert!(g.stt.start_download().is_err());
}

#[tokio::test]
async fn delete_is_refused_while_in_use_and_removes_files_otherwise() {
    let f = fixture();
    let s = f.stt.begin_session(IMMEDIATE).unwrap();
    assert!(matches!(f.stt.delete_model(), Err(LocalSttError::Busy(_))));
    f.stt.release_session(&s, IMMEDIATE);
    wait_state(&f.stt, "ready").await;
    f.stt.delete_model().unwrap();
    assert_eq!(f.stt.status().state, "not_downloaded");
}

#[tokio::test]
async fn stream_reports_interims_then_final_and_releases_the_session() {
    let f = fixture();
    let s = f.stt.begin_session(IMMEDIATE).unwrap();
    let (tx, rx) = tokio::sync::mpsc::channel(4);
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&seen);
    let stt = f.stt.clone();
    let sid = s.clone();
    let task = tokio::spawn(async move {
        stt.stream(rx, vec!["Workbench".into()], Some(&sid), IMMEDIATE, move |t| sink.lock().unwrap().push(t)).await
    });
    tx.send(vec![0; 4]).await.unwrap();
    tx.send(vec![0; 6]).await.unwrap();
    wait_state(&f.stt, "loaded").await;
    drop(tx);
    assert_eq!(task.await.unwrap().unwrap(), "final 10 Workbench");
    assert_eq!(*seen.lock().unwrap(), ["4", "10"]);
    wait_state(&f.stt, "ready").await;
    wait_engines_freed(&f.loader).await;
}

#[tokio::test]
async fn switching_models_frees_only_idle_engines() {
    let f = fixture();
    let s = f.stt.begin_session(UnloadPolicy::Never).unwrap();
    wait_state(&f.stt, "loaded").await;
    f.stt.unload_if_idle();
    assert_eq!(f.stt.status().state, "loaded", "in use");
    f.stt.release_session(&s, UnloadPolicy::Never);
    f.stt.unload_if_idle();
    assert_eq!(f.stt.status().state, "ready");
}

#[test]
fn model_selection_falls_back_to_the_default() {
    let tmp = tempfile::tempdir().unwrap();
    let models = LocalModels::new(tmp.path().to_path_buf());
    assert_eq!(models.selected("").model_id(), "parakeet-tdt-0.6b-v3-int8");
    assert_eq!(models.selected("gone").model_id(), "parakeet-tdt-0.6b-v3-int8");
    assert_eq!(models.selected("tinyasr-en").model_id(), "tinyasr-en");
    assert!(models.find("gone").is_none());
    let streaming: Vec<bool> = models.statuses().iter().map(|s| s.streaming).collect();
    assert_eq!(streaming, [false, true]);
}

#[test]
fn unload_policy_from_settings_value() {
    assert_eq!(UnloadPolicy::from_secs(None), UnloadPolicy::Never);
    assert_eq!(UnloadPolicy::from_secs(Some(-1)), UnloadPolicy::Never);
    assert_eq!(UnloadPolicy::from_secs(Some(0)), UnloadPolicy::Immediately);
    assert_eq!(UnloadPolicy::from_secs(Some(300)), UnloadPolicy::After(Duration::from_secs(300)));
}

#[cfg(not(feature = "local-stt"))]
#[test]
fn without_the_feature_status_reports_not_compiled() {
    let tmp = tempfile::tempdir().unwrap();
    let stt = LocalStt::new(tmp.path().to_path_buf());
    let status = stt.status();
    assert_eq!(status.state, "not_compiled");
    assert!(!status.compiled_in);
    assert!(!stt.is_usable());
}
