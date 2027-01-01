//! Parakeet TDT v3 engine backed by `transcribe-rs` (ONNX Runtime).
//!
//! Cold loads are dominated by ONNX Runtime reading the 650 MB int8 encoder into the heap and
//! then running graph optimization over it (~1.1 GB peak, which is what hurts on a memory-tight
//! machine). So after the download we run the optimizer once and save the result with its
//! weights as an external-data file in `<model dir>/optimized/`. ONNX Runtime memory-maps
//! external weights, so later loads skip the optimization pass and peak at about half the
//! memory. The raw files stay untouched as the source of truth and as a fallback.

use std::path::{Path, PathBuf};

use anyhow::{anyhow, Context};
use ort::session::{builder::GraphOptimizationLevel, Session};
use transcribe_rs::onnx::{
    parakeet::{ParakeetModel, ParakeetParams},
    Quantization,
};

use super::{model::{EngineKind, ModelSpec}, EngineLoader, SttEngine};

pub struct ParakeetLoader;

struct ParakeetEngine(ParakeetModel);

/// Graphs `transcribe-rs` loads for an int8 Parakeet model.
const GRAPHS: [&str; 3] = ["encoder-model.int8.onnx", "decoder_joint-model.int8.onnx", "nemo128.onnx"];
const VOCAB: &str = "vocab.txt";
const OPTIMIZED_DIR: &str = "optimized";
/// Every weight tensor above this size goes to the external-data file (mmap-able).
const EXTERNAL_MIN_BYTES: &str = "1024";

impl SttEngine for ParakeetEngine {
    fn transcribe(&mut self, samples: &[f32], _hints: &[String]) -> anyhow::Result<String> {
        let out = self
            .0
            .transcribe_with(samples, &ParakeetParams::default())
            .map_err(|e| anyhow!("Parakeet transcription failed: {e}"))?;
        Ok(out.text.trim().to_string())
    }
}

fn optimized_dir(dir: &Path) -> PathBuf {
    dir.join(OPTIMIZED_DIR)
}

/// True when a complete pre-optimized copy exists (it is published by an atomic rename, so
/// presence of the directory means it is whole; the file checks guard against manual tampering).
fn is_prepared(dir: &Path) -> bool {
    let opt = optimized_dir(dir);
    opt.join(VOCAB).is_file()
        && GRAPHS.iter().all(|g| {
            opt.join(g).is_file() && opt.join(format!("{g}.data")).is_file()
        })
}

/// Run ONNX Runtime's full graph optimization once per graph and save the result, with weights
/// in a sibling `.data` file, under `<dir>/optimized`. Idempotent.
pub(super) fn prepare_model(dir: &Path) -> anyhow::Result<()> {
    if is_prepared(dir) {
        return Ok(());
    }
    let started = std::time::Instant::now();
    let tmp = dir.join(format!("{OPTIMIZED_DIR}.tmp"));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp)?;
    let result = (|| -> anyhow::Result<()> {
        for g in GRAPHS {
            let session = optimize_graph(&dir.join(g), &tmp.join(g), &format!("{g}.data"))
                .map_err(|e| anyhow!("Failed to optimize {g}: {e}"))?;
            drop(session);
            if !tmp.join(g).is_file() || !tmp.join(format!("{g}.data")).is_file() {
                return Err(anyhow!("ONNX Runtime did not write the optimized {g}"));
            }
        }
        std::fs::copy(dir.join(VOCAB), tmp.join(VOCAB))?;
        Ok(())
    })();
    if let Err(e) = result {
        let _ = std::fs::remove_dir_all(&tmp);
        return Err(e);
    }
    let dest = optimized_dir(dir);
    let _ = std::fs::remove_dir_all(&dest);
    std::fs::rename(&tmp, &dest).context("Failed to publish the optimized model")?;
    tracing::info!(elapsed_ms = started.elapsed().as_millis() as u64, "local STT model pre-optimized");
    Ok(())
}

/// Same level `transcribe-rs` hardcodes, so the saved graph is exactly what it would build.
fn optimize_graph(src: &Path, out: &Path, data_file: &str) -> ort::Result<Session> {
    Session::builder()?
        .with_optimization_level(GraphOptimizationLevel::Level3)?
        .with_optimized_model_path(out)?
        .with_config_entry("session.optimized_model_external_initializers_file_name", data_file)?
        .with_config_entry(
            "session.optimized_model_external_initializers_min_size_in_bytes",
            EXTERNAL_MIN_BYTES,
        )?
        .commit_from_file(src)
}

fn load_model(dir: &Path) -> anyhow::Result<ParakeetModel> {
    ParakeetModel::load(dir, &Quantization::Int8).map_err(|e| anyhow!("Failed to load Parakeet model: {e}"))
}

impl EngineLoader for ParakeetLoader {
    fn compiled_in(&self) -> bool {
        true
    }

    fn prepare(&self, spec: &ModelSpec, dir: &Path) -> anyhow::Result<()> {
        match spec.engine {
            EngineKind::ParakeetTdtV3Int8 => prepare_model(dir),
            other => Err(anyhow!("Not a Parakeet model: {other:?}")),
        }
    }

    fn load(&self, spec: &ModelSpec, dir: &Path) -> anyhow::Result<Box<dyn SttEngine>> {
        match spec.engine {
            EngineKind::ParakeetTdtV3Int8 => {
                // Models downloaded before preparation existed (or a deleted cache) are
                // prepared here once; any failure falls back to the raw files.
                if let Err(e) = prepare_model(dir) {
                    tracing::warn!(error = %format!("{e:#}"), "pre-optimizing model failed; loading the raw files");
                }
                let model = if is_prepared(dir) {
                    match load_model(&optimized_dir(dir)) {
                        Ok(m) => m,
                        Err(e) => {
                            tracing::warn!(error = %format!("{e:#}"), "optimized model failed to load; using the raw files");
                            load_model(dir)?
                        }
                    }
                } else {
                    load_model(dir)?
                };
                Ok(Box::new(ParakeetEngine(model)))
            }
            other => Err(anyhow!("Not a Parakeet model: {other:?}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn is_prepared_needs_every_graph_data_file_and_vocab() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        assert!(!is_prepared(dir));
        let opt = optimized_dir(dir);
        std::fs::create_dir_all(&opt).unwrap();
        std::fs::write(opt.join(VOCAB), b"x").unwrap();
        for g in GRAPHS {
            std::fs::write(opt.join(g), b"x").unwrap();
        }
        assert!(!is_prepared(dir), "missing .data files");
        for g in GRAPHS {
            std::fs::write(opt.join(format!("{g}.data")), b"x").unwrap();
        }
        assert!(is_prepared(dir));
        std::fs::remove_file(opt.join(VOCAB)).unwrap();
        assert!(!is_prepared(dir));
    }

    #[test]
    fn prepare_of_missing_model_fails_and_leaves_no_partial_output() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(prepare_model(tmp.path()).is_err());
        assert!(!tmp.path().join(format!("{OPTIMIZED_DIR}.tmp")).exists());
        assert!(!optimized_dir(tmp.path()).exists());
    }
}
