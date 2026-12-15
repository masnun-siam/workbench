//! Parakeet TDT v3 engine backed by `transcribe-rs` (ONNX Runtime).

use std::path::Path;

use anyhow::anyhow;
use transcribe_rs::onnx::{
    parakeet::{ParakeetModel, ParakeetParams},
    Quantization,
};

use super::{model::{EngineKind, ModelSpec}, EngineLoader, SttEngine};

pub struct ParakeetLoader;

struct ParakeetEngine(ParakeetModel);

impl SttEngine for ParakeetEngine {
    fn transcribe(&mut self, samples: &[f32]) -> anyhow::Result<String> {
        let out = self
            .0
            .transcribe_with(samples, &ParakeetParams::default())
            .map_err(|e| anyhow!("Parakeet transcription failed: {e}"))?;
        Ok(out.text.trim().to_string())
    }
}

impl EngineLoader for ParakeetLoader {
    fn compiled_in(&self) -> bool {
        true
    }

    fn load(&self, spec: &ModelSpec, dir: &Path) -> anyhow::Result<Box<dyn SttEngine>> {
        match spec.engine {
            EngineKind::ParakeetTdtV3Int8 => {
                let model = ParakeetModel::load(dir, &Quantization::Int8)
                    .map_err(|e| anyhow!("Failed to load Parakeet model: {e}"))?;
                Ok(Box::new(ParakeetEngine(model)))
            }
        }
    }
}
