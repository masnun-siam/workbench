package com.workbench.mobile.audio

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import com.workbench.mobile.api.WorkbenchApi
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString.Companion.toByteString
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicBoolean

enum class DictationPhase {
    IDLE,
    CONNECTING,
    RECORDING,
    TRANSCRIBING
}

data class DictationUiState(
    val activeId: String? = null,
    val phase: DictationPhase = DictationPhase.IDLE,
    val mode: String = "streaming",
    val interimText: String = "",
    val elapsedSec: Int = 0,
    val error: String? = null,
    val errorTargetId: String? = null,
    val retryableTargetId: String? = null
)

object DictationManager {
    private const val SAMPLE_RATE = 16_000
    private const val CHANNELS = 1
    // ~100 ms chunks at 16 kHz mono 16-bit PCM = 3200 bytes
    private const val CHUNK_BYTES = 3_200
    private const val MAX_DURATION_SEC = 300
    private const val MAX_BATCH_PCM_BYTES = SAMPLE_RATE * 2 * MAX_DURATION_SEC

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val json = Json { ignoreUnknownKeys = true }

    private val _state = MutableStateFlow(DictationUiState())
    val state: StateFlow<DictationUiState> = _state.asStateFlow()

    private data class FailedBatchAudio(
        val targetId: String,
        val wav: ByteArray,
        val api: WorkbenchApi,
        val onFinal: (String) -> Unit
    )

    private var activeWs: WebSocket? = null
    private var activeApi: WorkbenchApi? = null
    private var batchPcmBuffer: ByteArrayOutputStream? = null
    private var startJob: Job? = null
    private var recordJob: Job? = null
    private var timerJob: Job? = null
    private var uploadJob: Job? = null
    private var errorClearJob: Job? = null
    private var onFinalCallback: ((String) -> Unit)? = null
    private var cachedMode: String? = null
    private var failedAudio: FailedBatchAudio? = null
    private val recordingFlag = AtomicBoolean(false)

    fun setCachedMode(mode: String) {
        if (mode == "streaming" || mode == "batch") {
            cachedMode = mode
        }
    }

    fun showNotice(targetId: String, message: String, durationMs: Long = 6000L) {
        errorClearJob?.cancel()
        _state.value = _state.value.copy(error = message, errorTargetId = targetId)
        if (durationMs > 0) {
            errorClearJob = scope.launch {
                delay(durationMs)
                val cur = _state.value
                if (cur.errorTargetId == targetId && cur.error == message) {
                    _state.value = cur.copy(error = null, errorTargetId = null)
                }
            }
        }
    }

    fun clearError(targetId: String? = null) {
        val cur = _state.value
        if (targetId == null || cur.errorTargetId == targetId) {
            errorClearJob?.cancel()
            failedAudio = null
            _state.value = cur.copy(error = null, errorTargetId = null, retryableTargetId = null)
        }
    }

    fun start(id: String, api: WorkbenchApi, onFinal: (String) -> Unit) {
        val cur = _state.value
        if (cur.activeId != null && cur.activeId != id) {
            stop()
        } else if (cur.activeId == id && cur.phase != DictationPhase.IDLE) {
            stop(id)
            return
        }

        cleanupLocalAudio()
        startJob?.cancel()
        uploadJob?.cancel()
        activeWs?.close(1000, "replaced")
        activeWs = null
        batchPcmBuffer = null
        failedAudio = null

        activeApi = api
        onFinalCallback = onFinal
        val initialMode = cachedMode ?: "streaming"
        _state.value = DictationUiState(
            activeId = id,
            phase = DictationPhase.CONNECTING,
            mode = initialMode,
            interimText = "",
            elapsedSec = 0,
            error = null,
            errorTargetId = null,
            retryableTargetId = null
        )

        startJob = scope.launch {
            val resolvedMode = cachedMode ?: run {
                val status = runCatching { api.getDictationStatus() }.getOrNull()
                if (_state.value.activeId != id) return@launch
                if (status != null) {
                    cachedMode = status.mode
                    if (!status.configured) {
                        finishSession(
                            id,
                            errorMsg = "Dictation API key is not configured. Open Settings to add one."
                        )
                        return@launch
                    }
                    status.mode
                } else {
                    "streaming"
                }
            }

            if (_state.value.activeId != id) return@launch

            if (resolvedMode == "batch") {
                startBatchSession(id)
            } else {
                startStreamingSession(id, api)
            }
        }
    }

    private fun startBatchSession(id: String) {
        val buf = ByteArrayOutputStream(64 * 1024)
        batchPcmBuffer = buf
        _state.value = _state.value.copy(
            phase = DictationPhase.RECORDING,
            mode = "batch",
            interimText = "",
            elapsedSec = 0
        )
        startTimer(id, autoStopOnCap = true)
        startAudioRecord(id, ws = null, batchOut = buf)
    }

    private fun startStreamingSession(id: String, api: WorkbenchApi) {
        val ws = api.openDictationWebSocket(object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                if (_state.value.activeId != id) return
                val obj = runCatching { json.parseToJsonElement(text).jsonObject }.getOrNull() ?: return
                val type = obj["type"]?.jsonPrimitive?.content ?: return
                when (type) {
                    "ready" -> {
                        val mode = obj["mode"]?.jsonPrimitive?.content ?: "streaming"
                        cachedMode = mode
                        _state.value = _state.value.copy(
                            phase = DictationPhase.RECORDING,
                            mode = mode,
                            elapsedSec = 0
                        )
                        startTimer(id, autoStopOnCap = false)
                        startAudioRecord(id, ws = webSocket, batchOut = null)
                    }
                    "interim" -> {
                        val t = obj["text"]?.jsonPrimitive?.content ?: ""
                        _state.value = _state.value.copy(interimText = t)
                    }
                    "final" -> {
                        val t = obj["text"]?.jsonPrimitive?.content ?: ""
                        _state.value = _state.value.copy(interimText = "")
                        if (t.isNotBlank()) {
                            scope.launch(Dispatchers.Main) {
                                onFinalCallback?.invoke(t)
                            }
                        }
                    }
                    "error" -> {
                        val msg = obj["message"]?.jsonPrimitive?.content ?: "Dictation error"
                        finishSession(id, errorMsg = msg)
                    }
                    "done" -> {
                        finishSession(id, errorMsg = null)
                    }
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (_state.value.activeId == id) {
                    finishSession(id, errorMsg = null)
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (_state.value.activeId == id) {
                    finishSession(id, errorMsg = t.message ?: "Dictation connection failed")
                }
            }
        })
        activeWs = ws
    }

    fun stop(id: String? = null) {
        val cur = _state.value
        if (id != null && cur.activeId != id) return
        val targetId = cur.activeId ?: return

        if (cur.mode == "batch" && activeWs == null) {
            if (cur.phase == DictationPhase.TRANSCRIBING) return
            val buf = batchPcmBuffer
            val api = activeApi
            val cb = onFinalCallback
            recordingFlag.set(false)
            timerJob?.cancel()
            timerJob = null
            val recJob = recordJob
            recordJob = null
            batchPcmBuffer = null

            if (buf == null || api == null || cb == null) {
                finishSession(targetId, errorMsg = null)
                return
            }

            _state.value = cur.copy(
                phase = DictationPhase.TRANSCRIBING,
                interimText = ""
            )

            uploadJob?.cancel()
            uploadJob = scope.launch {
                // Wait briefly for the recording loop to stop reading the final AudioRecord frame.
                runCatching { recJob?.join() }
                if (_state.value.activeId != targetId) return@launch

                val pcmBytes = synchronized(buf) { buf.toByteArray() }
                if (pcmBytes.isEmpty()) {
                    finishSession(targetId, errorMsg = null)
                    return@launch
                }

                val wavBytes = wrapPcm16AsWav(pcmBytes, SAMPLE_RATE, CHANNELS)
                uploadWav(targetId, wavBytes, api, cb)
            }
            return
        }

        val ws = activeWs
        cleanupLocalAudio()
        if (ws == null) {
            _state.value = DictationUiState()
            return
        }
        _state.value = cur.copy(
            phase = DictationPhase.TRANSCRIBING,
            interimText = if (cur.mode == "batch") "" else cur.interimText
        )
        ws.send("""{"type":"stop"}""")
        scope.launch {
            delay(25_000L)
            if (_state.value.activeId == targetId) {
                finishSession(targetId, errorMsg = null)
            }
        }
    }

    fun retry(id: String) {
        val failed = failedAudio ?: return
        if (failed.targetId != id) return

        val cur = _state.value
        if (cur.activeId != null && cur.activeId != id) {
            stop()
        }

        errorClearJob?.cancel()
        _state.value = DictationUiState(
            activeId = id,
            phase = DictationPhase.TRANSCRIBING,
            mode = "batch",
            interimText = "",
            elapsedSec = 0,
            error = null,
            errorTargetId = null,
            retryableTargetId = null
        )

        uploadJob?.cancel()
        uploadJob = scope.launch {
            uploadWav(id, failed.wav, failed.api, failed.onFinal)
        }
    }

    private suspend fun uploadWav(
        id: String,
        wavBytes: ByteArray,
        api: WorkbenchApi,
        onFinal: (String) -> Unit
    ) {
        try {
            val res = api.transcribeDictationWav(wavBytes)
            if (_state.value.activeId != id) return
            failedAudio = null
            onFinalCallback = null
            activeApi = null
            _state.value = DictationUiState()
            if (res.text.isNotBlank()) {
                scope.launch(Dispatchers.Main) {
                    onFinal(res.text)
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (_state.value.activeId != id) return
            failedAudio = FailedBatchAudio(id, wavBytes, api, onFinal)
            onFinalCallback = null
            activeApi = null
            val msg = e.message?.takeIf { it.isNotBlank() } ?: "Failed to transcribe recorded audio."
            _state.value = DictationUiState(
                error = msg,
                errorTargetId = id,
                retryableTargetId = id
            )
        }
    }

    fun cancel(id: String? = null) {
        val cur = _state.value
        if (id != null && cur.activeId != id) return
        startJob?.cancel()
        startJob = null
        uploadJob?.cancel()
        uploadJob = null
        cleanupLocalAudio()
        batchPcmBuffer = null
        if (id == null || failedAudio?.targetId == id) {
            failedAudio = null
        }
        val ws = activeWs
        activeWs = null
        activeApi = null
        onFinalCallback = null
        _state.value = DictationUiState()
        ws?.send("""{"type":"cancel"}""")
        ws?.close(1000, "cancelled")
    }

    private fun startTimer(id: String, autoStopOnCap: Boolean) {
        timerJob?.cancel()
        val startMs = System.currentTimeMillis()
        timerJob = scope.launch {
            while (isActive && _state.value.activeId == id && _state.value.phase == DictationPhase.RECORDING) {
                val sec = ((System.currentTimeMillis() - startMs) / 1000L).toInt()
                _state.value = _state.value.copy(elapsedSec = sec)
                if (autoStopOnCap && sec >= MAX_DURATION_SEC) {
                    stop(id)
                    break
                }
                delay(500L)
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun startAudioRecord(id: String, ws: WebSocket?, batchOut: ByteArrayOutputStream?) {
        recordingFlag.set(true)
        recordJob?.cancel()
        recordJob = scope.launch {
            val minBuf = AudioRecord.getMinBufferSize(
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            )
            if (minBuf <= 0) {
                finishSession(id, errorMsg = "Microphone audio configuration not supported")
                return@launch
            }
            val bufSize = maxOf(minBuf * 2, CHUNK_BYTES * 2)
            val recorder = try {
                AudioRecord(
                    MediaRecorder.AudioSource.VOICE_RECOGNITION,
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    bufSize
                )
            } catch (e: Exception) {
                finishSession(id, errorMsg = e.message ?: "Failed to open microphone")
                return@launch
            }

            if (recorder.state != AudioRecord.STATE_INITIALIZED) {
                recorder.release()
                finishSession(id, errorMsg = "Could not initialize microphone")
                return@launch
            }

            val chunk = ByteArray(CHUNK_BYTES)
            var batchBytesWritten = 0
            try {
                recorder.startRecording()
                while (isActive && recordingFlag.get() && _state.value.activeId == id) {
                    val n = recorder.read(chunk, 0, chunk.size)
                    if (n > 0) {
                        if (ws != null) {
                            val sent = ws.send(chunk.toByteString(0, n))
                            if (!sent) break
                        } else if (batchOut != null) {
                            val remaining = MAX_BATCH_PCM_BYTES - batchBytesWritten
                            if (remaining <= 0) {
                                scope.launch { stop(id) }
                                break
                            }
                            val toWrite = minOf(n, remaining)
                            synchronized(batchOut) {
                                batchOut.write(chunk, 0, toWrite)
                            }
                            batchBytesWritten += toWrite
                            if (batchBytesWritten >= MAX_BATCH_PCM_BYTES) {
                                scope.launch { stop(id) }
                                break
                            }
                        }
                    } else if (n < 0) {
                        break
                    }
                }
            } catch (_: Exception) {
                // Handled by websocket/stop lifecycle
            } finally {
                runCatching { recorder.stop() }
                runCatching { recorder.release() }
            }
        }
    }

    private fun cleanupLocalAudio() {
        recordingFlag.set(false)
        timerJob?.cancel()
        timerJob = null
        recordJob?.cancel()
        recordJob = null
    }

    private fun finishSession(id: String, errorMsg: String?) {
        cleanupLocalAudio()
        batchPcmBuffer = null
        val ws = activeWs
        activeWs = null
        activeApi = null
        onFinalCallback = null
        ws?.close(1000, "done")
        _state.value = DictationUiState()
        if (!errorMsg.isNullOrBlank()) {
            showNotice(id, errorMsg, 8000L)
        }
    }
}

fun wrapPcm16AsWav(pcm: ByteArray, sampleRate: Int = 16_000, channels: Int = 1): ByteArray {
    val bitsPerSample = 16
    val byteRate = sampleRate * channels * (bitsPerSample / 8)
    val blockAlign = channels * (bitsPerSample / 8)
    val dataSize = pcm.size
    val chunkSize = 36 + dataSize

    val out = ByteArray(44 + dataSize)
    val buf = ByteBuffer.wrap(out).order(ByteOrder.LITTLE_ENDIAN)
    buf.put("RIFF".toByteArray(Charsets.US_ASCII))
    buf.putInt(chunkSize)
    buf.put("WAVE".toByteArray(Charsets.US_ASCII))
    buf.put("fmt ".toByteArray(Charsets.US_ASCII))
    buf.putInt(16) // PCM fmt chunk size
    buf.putShort(1) // PCM format = 1
    buf.putShort(channels.toShort())
    buf.putInt(sampleRate)
    buf.putInt(byteRate)
    buf.putShort(blockAlign.toShort())
    buf.putShort(bitsPerSample.toShort())
    buf.put("data".toByteArray(Charsets.US_ASCII))
    buf.putInt(dataSize)
    System.arraycopy(pcm, 0, out, 44, dataSize)
    return out
}

fun appendDictatedText(current: String, snippet: String): String {
    val clean = snippet.trim()
    if (clean.isEmpty()) return current
    if (current.isEmpty()) return clean
    val last = current.last()
    val needsSpace = !last.isWhitespace() && last !in charArrayOf('(', '[', '{', '\'', '"', '`')
    return if (needsSpace) "$current $clean" else "$current$clean"
}

fun formatDictationElapsed(sec: Int): String {
    val m = sec / 60
    val s = sec % 60
    return "$m:${if (s < 10) "0$s" else "$s"}"
}
