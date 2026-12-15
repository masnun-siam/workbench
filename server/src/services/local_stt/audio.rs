//! Audio helpers for the local engine: PCM16 and WAV bytes to 16 kHz mono f32 samples.

use anyhow::{anyhow, bail};

pub const ENGINE_SAMPLE_RATE: u32 = 16_000;

/// 16-bit little-endian mono PCM to normalised f32.
pub fn pcm16_to_f32(pcm: &[u8]) -> Vec<f32> {
    pcm.chunks_exact(2)
        .map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0)
        .collect()
}

/// Parse a RIFF/WAVE PCM16 file into 16 kHz mono f32 samples (downmixing and linearly
/// resampling when the file is not already 16 kHz mono).
pub fn wav_to_f32_16k(wav: &[u8]) -> anyhow::Result<Vec<f32>> {
    if wav.len() < 12 || &wav[0..4] != b"RIFF" || &wav[8..12] != b"WAVE" {
        bail!("Audio is not a RIFF/WAVE file");
    }
    let mut pos = 12;
    let mut fmt: Option<(u16, u16, u32, u16)> = None;
    let mut data: Option<&[u8]> = None;
    while pos + 8 <= wav.len() {
        let id = &wav[pos..pos + 4];
        let size = u32::from_le_bytes([wav[pos + 4], wav[pos + 5], wav[pos + 6], wav[pos + 7]]) as usize;
        let body_start = pos + 8;
        // Streaming writers may leave the data size as 0 or u32::MAX: clamp to what is there.
        let body_end = body_start.saturating_add(size).min(wav.len());
        let body = &wav[body_start..body_end];
        if id == b"fmt " && body.len() >= 16 {
            fmt = Some((
                u16::from_le_bytes([body[0], body[1]]),
                u16::from_le_bytes([body[2], body[3]]),
                u32::from_le_bytes([body[4], body[5], body[6], body[7]]),
                u16::from_le_bytes([body[14], body[15]]),
            ));
        } else if id == b"data" {
            data = Some(if size == 0 || size == u32::MAX as usize {
                &wav[body_start..]
            } else {
                body
            });
            break;
        }
        pos = body_start.saturating_add(size).saturating_add(size & 1);
    }
    let (format, channels, rate, bits) = fmt.ok_or_else(|| anyhow!("WAV has no fmt chunk"))?;
    let data = data.ok_or_else(|| anyhow!("WAV has no data chunk"))?;
    if format != 1 || bits != 16 {
        bail!("Only 16-bit PCM WAV is supported (got format {format}, {bits} bits)");
    }
    if channels == 0 || rate == 0 {
        bail!("Invalid WAV header");
    }
    let interleaved = pcm16_to_f32(data);
    let ch = channels as usize;
    let mono: Vec<f32> = if ch == 1 {
        interleaved
    } else {
        interleaved
            .chunks_exact(ch)
            .map(|f| f.iter().sum::<f32>() / ch as f32)
            .collect()
    };
    Ok(resample_linear(&mono, rate, ENGINE_SAMPLE_RATE))
}

fn resample_linear(input: &[f32], from: u32, to: u32) -> Vec<f32> {
    if from == to || input.is_empty() {
        return input.to_vec();
    }
    let ratio = from as f64 / to as f64;
    let out_len = ((input.len() as f64) / ratio).floor() as usize;
    (0..out_len)
        .map(|i| {
            let src = i as f64 * ratio;
            let idx = src.floor() as usize;
            let frac = (src - idx as f64) as f32;
            let a = input[idx];
            let b = *input.get(idx + 1).unwrap_or(&a);
            a + (b - a) * frac
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::dictation::wrap_pcm16_as_wav;

    #[test]
    fn pcm16_converts_to_normalised_floats() {
        let pcm = [0x00, 0x00, 0x00, 0x40, 0x00, 0x80];
        assert_eq!(pcm16_to_f32(&pcm), vec![0.0, 0.5, -1.0]);
    }

    #[test]
    fn parses_16k_mono_wav() {
        let pcm: Vec<u8> = (0..100i16).flat_map(|s| s.to_le_bytes()).collect();
        let wav = wrap_pcm16_as_wav(&pcm, 16_000, 1);
        assert_eq!(wav_to_f32_16k(&wav).unwrap().len(), 100);
    }

    #[test]
    fn downmixes_and_resamples_to_16k_mono() {
        let pcm: Vec<u8> = (0..4800i16).flat_map(|s| s.to_le_bytes()).collect(); // 2400 stereo frames @ 48k
        let wav = wrap_pcm16_as_wav(&pcm, 48_000, 2);
        assert_eq!(wav_to_f32_16k(&wav).unwrap().len(), 800);
    }

    #[test]
    fn rejects_non_wav_input() {
        assert!(wav_to_f32_16k(b"not a wav file at all").is_err());
    }
}
