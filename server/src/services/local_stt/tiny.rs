//! TinyASR (Telegram) engine: small int4 Zipformer models with live streaming text, pure Rust.
//!
//! While the user speaks, the streaming session produces interim text. When the audio ends, the
//! whole recording is decoded again with full context; that more accurate text is the result.

use std::{io::Read, path::Path, sync::Arc};

use anyhow::{anyhow, Context};
use tinyasr::{Event, Files, Models, Options, Session, Transcription, Word, DEFAULT_BEAM};
use tokio::sync::mpsc;

use super::{audio::pcm16_to_f32, model::ModelSpec, EngineLoader, StreamingEngine, SttEngine};

/// The pack also has Russian and Ukrainian; a session recognizes exactly one language.
const LANG: &str = "en";
pub(super) const MODEL_FILE: &str = "en-ru-uk.tzf.gz";
pub(super) const VAD_FILE: &str = "silero_vad.onnx.gz";

pub struct TinyLoader;

struct TinyModel(Models);

struct TinyEngine(Arc<TinyModel>);

fn read_gz(path: &Path) -> anyhow::Result<Vec<u8>> {
    let file = std::fs::File::open(path).with_context(|| format!("Failed to open {}", path.display()))?;
    let mut out = Vec::new();
    flate2::read::GzDecoder::new(std::io::BufReader::new(file))
        .read_to_end(&mut out)
        .with_context(|| format!("Failed to unpack {}", path.display()))?;
    Ok(out)
}

fn join_words<'a>(words: impl IntoIterator<Item = &'a Word>) -> String {
    let mut out = String::new();
    for w in words {
        let text = w.text.trim();
        if text.is_empty() {
            continue;
        }
        if !out.is_empty() && !w.join {
            out.push(' ');
        }
        out.push_str(text);
    }
    out
}

fn phrases(hints: &[String]) -> Vec<&str> {
    hints.iter().map(|h| h.trim()).filter(|h| !h.is_empty()).collect()
}

impl TinyModel {
    /// Full-context pass over a finished recording.
    fn decode(&self, samples: &[f32], hints: &[String]) -> anyhow::Result<String> {
        let mut t = Transcription::new(&self.0, LANG, DEFAULT_BEAM).map_err(|e| anyhow!("TinyASR: {e}"))?;
        t.set_context_phrases(&phrases(hints), 0.0);
        t.push(samples);
        t.finish();
        let words: Vec<Word> = t.flatten().collect();
        Ok(join_words(&words))
    }
}

impl SttEngine for TinyEngine {
    fn transcribe(&mut self, samples: &[f32], hints: &[String]) -> anyhow::Result<String> {
        self.0.decode(samples, hints)
    }

    fn streaming(&self) -> Option<Arc<dyn StreamingEngine>> {
        Some(self.0.clone())
    }
}

impl StreamingEngine for TinyModel {
    fn run(
        &self,
        mut audio: mpsc::Receiver<Vec<u8>>,
        hints: &[String],
        on_interim: &mut dyn FnMut(String),
    ) -> anyhow::Result<String> {
        let mut session =
            Session::new(&self.0, LANG, Options::default()).map_err(|e| anyhow!("TinyASR: {e}"))?;
        session.set_context_phrases(&phrases(hints), 0.0);

        let mut recording: Vec<f32> = Vec::new();
        let mut bytes: Vec<u8> = Vec::new();
        let mut committed: Vec<Word> = Vec::new();
        let mut shown = String::new();
        while let Some(chunk) = audio.blocking_recv() {
            bytes.extend_from_slice(&chunk);
            // Catch up in one step if decoding fell behind the microphone.
            while let Ok(more) = audio.try_recv() {
                bytes.extend_from_slice(&more);
            }
            // A chunk may end in the middle of a sample: keep the odd byte for the next one.
            let even = bytes.len() & !1;
            let samples = pcm16_to_f32(&bytes[..even]);
            bytes.drain(..even);
            recording.extend_from_slice(&samples);

            let mut pending: Vec<Word> = Vec::new();
            let mut changed = false;
            for event in session.push(&samples) {
                match event {
                    Event::Commit(words) => {
                        committed.extend(words);
                        pending.clear();
                        changed = true;
                    }
                    Event::Replace(words) => {
                        committed = words;
                        pending.clear();
                        changed = true;
                    }
                    Event::Partial { open, tail } => {
                        pending = open;
                        pending.extend(tail);
                        changed = true;
                    }
                    Event::Eou { .. } => {}
                }
            }
            if changed {
                let text = join_words(committed.iter().chain(&pending));
                if text != shown {
                    shown = text;
                    on_interim(shown.clone());
                }
            }
        }
        drop(session);

        let text = self.decode(&recording, hints)?;
        // Never lose words the user already saw on screen.
        Ok(if text.is_empty() { shown } else { text })
    }
}

impl EngineLoader for TinyLoader {
    fn compiled_in(&self) -> bool {
        true
    }

    fn load(&self, _spec: &ModelSpec, dir: &Path) -> anyhow::Result<Box<dyn SttEngine>> {
        let asr = read_gz(&dir.join(MODEL_FILE))?;
        let vad = read_gz(&dir.join(VAD_FILE))?;
        let mut models = Models::load(Files { asr: &asr, vad: &vad })
            .map_err(|e| anyhow!("Failed to load the TinyASR model: {e}"))?;
        models.set_threads(std::thread::available_parallelism().map_or(1, |n| n.get().min(4)));
        Ok(Box::new(TinyEngine(Arc::new(TinyModel(models)))))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn word(text: &str, join: bool) -> Word {
        Word { text: text.into(), start: 0.0, end: 0.0, join }
    }

    #[test]
    fn joins_words_with_spaces_unless_marked() {
        let words = [word("Hello", false), word("", false), word("work", false), word("bench.", true)];
        assert_eq!(join_words(&words), "Hello workbench.");
        assert_eq!(join_words(&[]), "");
    }

    #[test]
    fn load_of_missing_files_fails_clearly() {
        let tmp = tempfile::tempdir().unwrap();
        let err = TinyLoader.load(&super::super::model::TINYASR_EN, tmp.path()).err().unwrap();
        assert!(err.to_string().contains(MODEL_FILE), "{err}");
    }
}
