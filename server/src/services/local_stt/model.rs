//! Model manifest, on-disk layout and the verified download for the local STT model.

use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

use anyhow::{anyhow, Context};
use futures::StreamExt;
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

/// Which inference engine runs a model. A new engine needs a variant here and a loader.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EngineKind {
    ParakeetTdtV3Int8,
    TinyAsr,
}

#[derive(Debug)]
pub struct ModelFile {
    pub name: &'static str,
    pub url: &'static str,
    pub sha256: &'static str,
    pub size: u64,
}

#[derive(Debug)]
pub struct ModelSpec {
    /// Stable id surfaced in the API.
    pub id: &'static str,
    pub label: &'static str,
    /// Directory under `<workbench dir>/models/`.
    pub dir_name: &'static str,
    pub engine: EngineKind,
    pub files: &'static [ModelFile],
}

impl ModelSpec {
    /// Whether the engine produces live text while the user speaks.
    pub fn streams(&self) -> bool {
        matches!(self.engine, EngineKind::TinyAsr)
    }

    pub fn total_bytes(&self) -> u64 {
        self.files.iter().map(|f| f.size).sum()
    }

    pub fn dir(&self, models_dir: &Path) -> PathBuf {
        models_dir.join(self.dir_name)
    }

    fn tmp_dir(&self, models_dir: &Path) -> PathBuf {
        models_dir.join(format!(".{}.part", self.dir_name))
    }

    /// Cheap readiness check: every file present with the expected size. The full SHA-256 is
    /// verified at download time, before the atomic rename that publishes the directory.
    pub fn is_present(&self, models_dir: &Path) -> bool {
        let dir = self.dir(models_dir);
        self.files.iter().all(|f| {
            std::fs::metadata(dir.join(f.name))
                .map(|m| m.is_file() && m.len() == f.size)
                .unwrap_or(false)
        })
    }
}

/// NVIDIA Parakeet TDT 0.6B v3, int8 ONNX export (the files `transcribe-rs` loads), pinned to
/// a Hugging Face commit so the pinned hashes stay valid.
pub static PARAKEET_TDT_V3_INT8: ModelSpec = ModelSpec {
    id: "parakeet-tdt-0.6b-v3-int8",
    label: "Parakeet TDT 0.6B v3 (int8)",
    dir_name: "parakeet-tdt-0.6b-v3-int8",
    engine: EngineKind::ParakeetTdtV3Int8,
    files: &[
        ModelFile {
            name: "encoder-model.int8.onnx",
            url: "https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/14bad591109f9512ad41f964d38c55b3c5d4a67e/encoder-model.int8.onnx",
            sha256: "9aae7296cc0207f48dab8f983a8a359ec21cf7bdc224d0e70af1a817681cc441",
            size: 636_386_400,
        },
        ModelFile {
            name: "decoder_joint-model.int8.onnx",
            url: "https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/14bad591109f9512ad41f964d38c55b3c5d4a67e/decoder_joint-model.int8.onnx",
            sha256: "4a4a463225c6fb65618ce2d26b4a38e825a372a170b7dcbc1cd23a3e6d6dc5b0",
            size: 23_543_873,
        },
        ModelFile {
            name: "nemo128.onnx",
            url: "https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/14bad591109f9512ad41f964d38c55b3c5d4a67e/nemo128.onnx",
            sha256: "52a876971ab68a567d3654ae5790234601146ca2808381204e00fdc5b99a3c07",
            size: 138_778,
        },
        ModelFile {
            name: "vocab.txt",
            url: "https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/14bad591109f9512ad41f964d38c55b3c5d4a67e/vocab.txt",
            sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d",
            size: 93_939,
        },
    ],
};

/// TinyASR's English pack (it also holds Russian and Ukrainian) and the Silero voice detector it
/// needs, both gzipped as published. Pinned to the same commit as the `tinyasr` crate.
pub static TINYASR_EN: ModelSpec = ModelSpec {
    id: "tinyasr-en",
    label: "TinyASR English (int4)",
    dir_name: "tinyasr-en",
    engine: EngineKind::TinyAsr,
    files: &[
        ModelFile {
            name: "en-ru-uk.tzf.gz",
            url: "https://raw.githubusercontent.com/dkaraush/tinyasr/82df8aaa266baacd80f54f80459028dd24e55b31/models/en-ru-uk.tzf.gz",
            sha256: "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53",
            size: 33_400_935,
        },
        ModelFile {
            name: "silero_vad.onnx.gz",
            url: "https://raw.githubusercontent.com/dkaraush/tinyasr/82df8aaa266baacd80f54f80459028dd24e55b31/models/silero_vad.onnx.gz",
            sha256: "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13",
            size: 1_936_861,
        },
    ],
};

/// Every local model the user can pick; the first is the default.
pub static LOCAL_MODELS: [&ModelSpec; 2] = [&PARAKEET_TDT_V3_INT8, &TINYASR_EN];

#[cfg(test)]
fn sha256_hex(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Download every file of `spec` into a temp dir, verify size and SHA-256, then atomically
/// rename the temp dir to the final location. `on_progress` receives total bytes written so far.
pub async fn download_model(
    spec: &'static ModelSpec,
    models_dir: &Path,
    on_progress: Arc<dyn Fn(u64) + Send + Sync>,
) -> anyhow::Result<()> {
    tokio::fs::create_dir_all(models_dir)
        .await
        .with_context(|| format!("Failed to create {}", models_dir.display()))?;
    let tmp = spec.tmp_dir(models_dir);
    let _ = tokio::fs::remove_dir_all(&tmp).await;
    tokio::fs::create_dir_all(&tmp).await?;

    let result = download_files(spec, &tmp, on_progress).await;
    if let Err(e) = result {
        let _ = tokio::fs::remove_dir_all(&tmp).await;
        return Err(e);
    }

    let final_dir = spec.dir(models_dir);
    let _ = tokio::fs::remove_dir_all(&final_dir).await;
    tokio::fs::rename(&tmp, &final_dir)
        .await
        .with_context(|| format!("Failed to move model into {}", final_dir.display()))?;
    Ok(())
}

async fn download_files(
    spec: &'static ModelSpec,
    tmp: &Path,
    on_progress: Arc<dyn Fn(u64) + Send + Sync>,
) -> anyhow::Result<()> {
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(30))
        .user_agent("workbench-server")
        .build()?;
    let mut done: u64 = 0;
    for file in spec.files {
        let resp = client
            .get(file.url)
            .send()
            .await
            .with_context(|| format!("Failed to request {}", file.name))?;
        if !resp.status().is_success() {
            return Err(anyhow!("Downloading {} failed: HTTP {}", file.name, resp.status()));
        }
        let path = tmp.join(file.name);
        let mut out = tokio::fs::File::create(&path).await?;
        let mut hasher = Sha256::new();
        let mut written: u64 = 0;
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.with_context(|| format!("Download of {} interrupted", file.name))?;
            hasher.update(&chunk);
            out.write_all(&chunk).await?;
            written += chunk.len() as u64;
            on_progress(done + written);
        }
        out.flush().await?;
        drop(out);
        if written != file.size {
            return Err(anyhow!(
                "{} has unexpected size {} (expected {})",
                file.name,
                written,
                file.size
            ));
        }
        let got = hex(&hasher.finalize());
        if got != file.sha256 {
            return Err(anyhow!(
                "SHA-256 mismatch for {} (expected {}, got {})",
                file.name,
                file.sha256,
                got
            ));
        }
        done += written;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pinned_manifest_is_well_formed() {
        for f in LOCAL_MODELS.iter().flat_map(|m| m.files) {
            assert_eq!(f.sha256.len(), 64, "{}", f.name);
            assert!(f.sha256.chars().all(|c| c.is_ascii_hexdigit()));
            assert!(f.url.starts_with("https://") && f.url.ends_with(f.name));
        }
    }

    #[test]
    fn sha256_hex_matches_known_vector() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn is_present_requires_all_files_with_exact_size() {
        static FILES: [ModelFile; 1] =
            [ModelFile { name: "a.bin", url: "https://x/a.bin", sha256: "", size: 3 }];
        static SPEC: ModelSpec = ModelSpec {
            id: "t",
            label: "t",
            dir_name: "t",
            engine: EngineKind::ParakeetTdtV3Int8,
            files: &FILES,
        };
        let tmp = tempfile::tempdir().unwrap();
        assert!(!SPEC.is_present(tmp.path()));
        std::fs::create_dir_all(SPEC.dir(tmp.path())).unwrap();
        std::fs::write(SPEC.dir(tmp.path()).join("a.bin"), b"ab").unwrap();
        assert!(!SPEC.is_present(tmp.path()));
        std::fs::write(SPEC.dir(tmp.path()).join("a.bin"), b"abc").unwrap();
        assert!(SPEC.is_present(tmp.path()));
    }
}
