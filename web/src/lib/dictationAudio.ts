import { api, withAuthQuery } from "../api";
import type { DictationMode } from "../types";

export interface DictationAudioCallbacks {
  onReady: (info: { mode: DictationMode; provider: string; model: string }) => void;
  onInterim: (text: string) => void;
  onFinal: (text: string) => void;
  onError: (message: string, retryWav?: ArrayBuffer) => void;
  onDone: () => void;
  onTranscribing?: () => void;
}

export interface ActiveAudioSession {
  stop: () => void;
  cancel: () => void;
}

const TARGET_SAMPLE_RATE = 16000;
const PCM_CHANNELS = 1;
// ~100 ms chunks at 16 kHz = 1600 samples = 3200 bytes
const CHUNK_SAMPLES = 1600;
export const MAX_BATCH_DURATION_SEC = 300;
const MAX_BATCH_PCM_BYTES = TARGET_SAMPLE_RATE * 2 * MAX_BATCH_DURATION_SEC;
export const BATCH_UPLOAD_TIMEOUT_MS = 65_000;

const WORKLET_CODE = `
class Pcm16WorkletProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.targetRate = (options.processorOptions && options.processorOptions.targetRate) || 16000;
    this.chunkSize = (options.processorOptions && options.processorOptions.chunkSize) || 1600;
    this.ratio = sampleRate / this.targetRate;
    this.buffer = new Int16Array(this.chunkSize);
    this.offset = 0;
    this.phase = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) return true;
    const ch = input[0];
    if (this.ratio <= 1.0001 && this.ratio >= 0.9999) {
      for (let i = 0; i < ch.length; i++) {
        const s = Math.max(-1, Math.min(1, ch[i]));
        this.buffer[this.offset++] = s < 0 ? s * 0x8000 : s * 0x7fff;
        if (this.offset >= this.chunkSize) {
          this.port.postMessage(this.buffer.buffer, [this.buffer.buffer]);
          this.buffer = new Int16Array(this.chunkSize);
          this.offset = 0;
        }
      }
    } else {
      // Linear-interpolated downsampling to 16 kHz
      while (this.phase < ch.length) {
        const idx = Math.floor(this.phase);
        const frac = this.phase - idx;
        const s0 = ch[idx] || 0;
        const s1 = idx + 1 < ch.length ? ch[idx + 1] : s0;
        const s = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac));
        this.buffer[this.offset++] = s < 0 ? s * 0x8000 : s * 0x7fff;
        if (this.offset >= this.chunkSize) {
          this.port.postMessage(this.buffer.buffer, [this.buffer.buffer]);
          this.buffer = new Int16Array(this.chunkSize);
          this.offset = 0;
        }
        this.phase += this.ratio;
      }
      this.phase -= ch.length;
    }
    return true;
  }
}
registerProcessor("pcm16-worklet-processor", Pcm16WorkletProcessor);
`;

function floatToPcm16Downsampled(input: Float32Array, inputRate: number): ArrayBuffer {
  if (Math.abs(inputRate - TARGET_SAMPLE_RATE) < 1) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out.buffer;
  }
  const ratio = inputRate / TARGET_SAMPLE_RATE;
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = input[idx] || 0;
    const s1 = idx + 1 < input.length ? input[idx + 1] : s0;
    const s = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out.buffer;
}

export function wrapPcm16AsWav(
  chunks: ArrayBuffer[],
  sampleRate = TARGET_SAMPLE_RATE,
  channels = PCM_CHANNELS
): ArrayBuffer {
  let dataSize = 0;
  for (const c of chunks) dataSize += c.byteLength;

  const bitsPerSample = 16;
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);

  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const out = new Uint8Array(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) {
      view.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM format = 1
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (const c of chunks) {
    out.set(new Uint8Array(c), offset);
    offset += c.byteLength;
  }
  return buffer;
}

async function acquireMicStream(): Promise<MediaStream> {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    throw new Error(
      "Microphone access requires localhost or Tailscale HTTPS (secure context)."
    );
  }

  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (err) {
    const msg =
      err instanceof DOMException && err.name === "NotAllowedError"
        ? "Microphone permission was denied. Allow microphone access in your browser."
        : err instanceof Error
          ? err.message
          : "Could not access microphone.";
    throw new Error(msg);
  }
}

interface MicCaptureHandle {
  stop: () => void;
}

async function startPcm16Capture(
  stream: MediaStream,
  onChunk: (pcm: ArrayBuffer) => void
): Promise<MicCaptureHandle> {
  let audioCtx: AudioContext | null = null;
  let sourceNode: MediaStreamAudioSourceNode | null = null;
  let processorNode: AudioNode | null = null;
  let workletBlobUrl: string | null = null;
  let active = true;

  const stop = () => {
    active = false;
    try {
      processorNode?.disconnect();
    } catch {
      // ignore
    }
    try {
      sourceNode?.disconnect();
    } catch {
      // ignore
    }
    processorNode = null;
    sourceNode = null;
    if (audioCtx) {
      audioCtx.close().catch(() => {});
      audioCtx = null;
    }
    if (workletBlobUrl) {
      URL.revokeObjectURL(workletBlobUrl);
      workletBlobUrl = null;
    }
    for (const track of stream.getTracks()) {
      track.stop();
    }
  };

  try {
    const AudioCtxCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    audioCtx = new AudioCtxCtor({ sampleRate: TARGET_SAMPLE_RATE });
    if (audioCtx.state === "suspended") {
      await audioCtx.resume();
    }
    sourceNode = audioCtx.createMediaStreamSource(stream);

    if (audioCtx.audioWorklet) {
      const blob = new Blob([WORKLET_CODE], { type: "application/javascript" });
      workletBlobUrl = URL.createObjectURL(blob);
      await audioCtx.audioWorklet.addModule(workletBlobUrl);
      const workletNode = new AudioWorkletNode(audioCtx, "pcm16-worklet-processor", {
        processorOptions: {
          targetRate: TARGET_SAMPLE_RATE,
          chunkSize: CHUNK_SAMPLES,
        },
      });
      workletNode.port.onmessage = (ev) => {
        if (!active) return;
        if (ev.data instanceof ArrayBuffer) {
          onChunk(ev.data);
        }
      };
      sourceNode.connect(workletNode);
      // Connect through a silent gain node so the audio graph pulls frames without echo
      const silentGain = audioCtx.createGain();
      silentGain.gain.value = 0;
      workletNode.connect(silentGain);
      silentGain.connect(audioCtx.destination);
      processorNode = workletNode;
    } else {
      // Fallback for older browsers without AudioWorklet
      const scriptNode = audioCtx.createScriptProcessor(4096, 1, 1);
      const rate = audioCtx.sampleRate;
      scriptNode.onaudioprocess = (ev) => {
        if (!active) return;
        const pcm = floatToPcm16Downsampled(ev.inputBuffer.getChannelData(0), rate);
        onChunk(pcm);
      };
      sourceNode.connect(scriptNode);
      const silentGain = audioCtx.createGain();
      silentGain.gain.value = 0;
      scriptNode.connect(silentGain);
      silentGain.connect(audioCtx.destination);
      processorNode = scriptNode;
    }

    return { stop };
  } catch (err) {
    stop();
    throw err;
  }
}

export async function uploadDictationWav(
  wav: ArrayBuffer,
  signal: AbortSignal,
  localSessionId?: string
): Promise<string> {
  const timeoutCtrl = new AbortController();
  let timedOut = false;
  const onParentAbort = () => timeoutCtrl.abort();
  if (signal.aborted) {
    timeoutCtrl.abort();
  } else {
    signal.addEventListener("abort", onParentAbort, { once: true });
  }
  const timer = window.setTimeout(() => {
    timedOut = true;
    timeoutCtrl.abort();
  }, BATCH_UPLOAD_TIMEOUT_MS);

  try {
    const res = await api.transcribeDictation(wav, timeoutCtrl.signal, localSessionId);
    return res.text ?? "";
  } catch (err) {
    if (timedOut) {
      throw new Error("Transcription timed out. Tap Retry to try uploading again.");
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener("abort", onParentAbort);
  }
}

export async function startDictationBatchSession(
  callbacks: DictationAudioCallbacks,
  /** Local provider: resolves to the warm-up session lease (or null) opened when recording started. */
  localSession?: Promise<string | null> | null
): Promise<ActiveAudioSession> {
  const stream = await acquireMicStream();

  const pcmChunks: ArrayBuffer[] = [];
  let totalBytes = 0;
  let finished = false;
  let stopped = false;
  let cancelled = false;
  let capTimer: number | null = null;
  let uploadAbort: AbortController | null = null;
  let micHandle: MicCaptureHandle | null = null;

  const clearCapTimer = () => {
    if (capTimer !== null) {
      window.clearTimeout(capTimer);
      capTimer = null;
    }
  };

  const stopMic = () => {
    clearCapTimer();
    if (micHandle) {
      micHandle.stop();
      micHandle = null;
    } else {
      for (const track of stream.getTracks()) {
        track.stop();
      }
    }
  };

  const doStop = () => {
    if (finished || stopped) return;
    stopped = true;
    stopMic();

    if (totalBytes === 0) {
      finished = true;
      callbacks.onDone();
      return;
    }

    const wav = wrapPcm16AsWav(pcmChunks, TARGET_SAMPLE_RATE, PCM_CHANNELS);
    pcmChunks.length = 0;

    callbacks.onTranscribing?.();

    const ctrl = new AbortController();
    uploadAbort = ctrl;
    void (localSession ?? Promise.resolve(null))
      .then((sid) => uploadDictationWav(wav, ctrl.signal, sid ?? undefined))
      .then((text) => {
        if (cancelled || finished) return;
        finished = true;
        if (text.trim()) {
          callbacks.onFinal(text);
        }
        callbacks.onDone();
      })
      .catch((err) => {
        if (cancelled || finished) return;
        finished = true;
        const msg =
          err instanceof Error ? err.message : "Failed to transcribe recorded audio.";
        callbacks.onError(msg, wav);
      });
  };

  try {
    micHandle = await startPcm16Capture(stream, (pcm) => {
      if (stopped || finished) return;
      const remaining = MAX_BATCH_PCM_BYTES - totalBytes;
      if (remaining <= 0) {
        doStop();
        return;
      }
      if (pcm.byteLength <= remaining) {
        pcmChunks.push(pcm);
        totalBytes += pcm.byteLength;
      } else {
        pcmChunks.push(pcm.slice(0, remaining));
        totalBytes += remaining;
      }
      if (totalBytes >= MAX_BATCH_PCM_BYTES) {
        doStop();
      }
    });
  } catch (err) {
    stopMic();
    throw err;
  }

  // Enforce 5-minute cap locally: auto-stop and transcribe so nothing is lost.
  capTimer = window.setTimeout(() => {
    doStop();
  }, MAX_BATCH_DURATION_SEC * 1000);

  callbacks.onReady({ mode: "batch", provider: "", model: "" });

  return {
    stop: () => doStop(),
    cancel: () => {
      if (finished) return;
      cancelled = true;
      finished = true;
      stopMic();
      uploadAbort?.abort();
      uploadAbort = null;
      pcmChunks.length = 0;
      callbacks.onDone();
    },
  };
}

export async function startDictationAudioSession(
  callbacks: DictationAudioCallbacks
): Promise<ActiveAudioSession> {
  const stream = await acquireMicStream();

  const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const wsUrl = withAuthQuery(`${wsProto}//${window.location.host}/ws/dictate`);
  const ws = new WebSocket(wsUrl);
  ws.binaryType = "arraybuffer";

  let micHandle: MicCaptureHandle | null = null;
  let finished = false;
  let stopTimer: number | null = null;

  const stopMicOnly = () => {
    if (micHandle) {
      micHandle.stop();
      micHandle = null;
    } else {
      for (const track of stream.getTracks()) {
        track.stop();
      }
    }
  };

  const finalize = () => {
    if (finished) return;
    finished = true;
    if (stopTimer !== null) {
      window.clearTimeout(stopTimer);
      stopTimer = null;
    }
    stopMicOnly();
    try {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
    } catch {
      // ignore
    }
    callbacks.onDone();
  };

  const startCapture = async () => {
    try {
      micHandle = await startPcm16Capture(stream, (pcm) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(pcm);
        }
      });
    } catch (err) {
      callbacks.onError(
        err instanceof Error ? err.message : "Failed to start audio capture"
      );
      finalize();
    }
  };

  ws.onmessage = (ev) => {
    if (typeof ev.data !== "string") return;
    try {
      const msg = JSON.parse(ev.data) as {
        type: string;
        mode?: DictationMode;
        provider?: string;
        model?: string;
        text?: string;
        message?: string;
      };
      switch (msg.type) {
        case "ready":
          callbacks.onReady({
            mode: msg.mode ?? "streaming",
            provider: msg.provider ?? "deepgram",
            model: msg.model ?? "nova-3",
          });
          void startCapture();
          break;
        case "interim":
          callbacks.onInterim(msg.text ?? "");
          break;
        case "final":
          if (msg.text) callbacks.onFinal(msg.text);
          break;
        case "error":
          callbacks.onError(msg.message ?? "Dictation error");
          finalize();
          break;
        case "done":
          finalize();
          break;
      }
    } catch {
      // ignore malformed messages
    }
  };

  ws.onerror = () => {
    if (!finished) {
      callbacks.onError("Dictation WebSocket connection failed.");
      finalize();
    }
  };

  ws.onclose = () => {
    finalize();
  };

  return {
    stop: () => {
      if (finished) return;
      stopMicOnly();
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: "stop" }));
        } catch {
          finalize();
          return;
        }
        // Safety timeout in case server/provider takes too long to send done
        stopTimer = window.setTimeout(() => finalize(), 25000);
      } else {
        finalize();
      }
    },
    cancel: () => {
      if (finished) return;
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: "cancel" }));
        } catch {
          // ignore
        }
      }
      finalize();
    },
  };
}
