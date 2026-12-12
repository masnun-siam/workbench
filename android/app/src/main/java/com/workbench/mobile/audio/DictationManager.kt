package com.workbench.mobile.audio

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import com.workbench.mobile.api.WorkbenchApi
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
    val errorTargetId: String? = null
)

object DictationManager {
    private const val SAMPLE_RATE = 16_000
    // ~100 ms chunks at 16 kHz mono 16-bit PCM = 3200 bytes
    private const val CHUNK_BYTES = 3_200

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val json = Json { ignoreUnknownKeys = true }

    private val _state = MutableStateFlow(DictationUiState())
    val state: StateFlow<DictationUiState> = _state.asStateFlow()

    private var activeWs: WebSocket? = null
    private var recordJob: Job? = null
    private var timerJob: Job? = null
    private var errorClearJob: Job? = null
    private var onFinalCallback: ((String) -> Unit)? = null
    private val recordingFlag = AtomicBoolean(false)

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
            _state.value = cur.copy(error = null, errorTargetId = null)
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
        activeWs?.close(1000, "replaced")
        activeWs = null

        onFinalCallback = onFinal
        _state.value = DictationUiState(
            activeId = id,
            phase = DictationPhase.CONNECTING,
            mode = "streaming",
            interimText = "",
            elapsedSec = 0,
            error = null,
            errorTargetId = null
        )

        val ws = api.openDictationWebSocket(object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                if (_state.value.activeId != id) return
                val obj = runCatching { json.parseToJsonElement(text).jsonObject }.getOrNull() ?: return
                val type = obj["type"]?.jsonPrimitive?.content ?: return
                when (type) {
                    "ready" -> {
                        val mode = obj["mode"]?.jsonPrimitive?.content ?: "streaming"
                        _state.value = _state.value.copy(
                            phase = DictationPhase.RECORDING,
                            mode = mode,
                            elapsedSec = 0
                        )
                        startTimer(id)
                        startAudioRecord(id, webSocket)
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
        val targetId = cur.activeId
        scope.launch {
            delay(25_000L)
            if (targetId != null && _state.value.activeId == targetId) {
                finishSession(targetId, errorMsg = null)
            }
        }
    }

    fun cancel(id: String? = null) {
        val cur = _state.value
        if (id != null && cur.activeId != id) return
        cleanupLocalAudio()
        val ws = activeWs
        activeWs = null
        onFinalCallback = null
        _state.value = DictationUiState()
        ws?.send("""{"type":"cancel"}""")
        ws?.close(1000, "cancelled")
    }

    private fun startTimer(id: String) {
        timerJob?.cancel()
        val startMs = System.currentTimeMillis()
        timerJob = scope.launch {
            while (isActive && _state.value.activeId == id && _state.value.phase == DictationPhase.RECORDING) {
                val sec = ((System.currentTimeMillis() - startMs) / 1000L).toInt()
                _state.value = _state.value.copy(elapsedSec = sec)
                delay(500L)
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun startAudioRecord(id: String, ws: WebSocket) {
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
            try {
                recorder.startRecording()
                while (isActive && recordingFlag.get() && _state.value.activeId == id) {
                    val n = recorder.read(chunk, 0, chunk.size)
                    if (n > 0) {
                        val sent = ws.send(chunk.toByteString(0, n))
                        if (!sent) break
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
        val ws = activeWs
        activeWs = null
        onFinalCallback = null
        ws?.close(1000, "done")
        _state.value = DictationUiState()
        if (!errorMsg.isNullOrBlank()) {
            showNotice(id, errorMsg, 8000L)
        }
    }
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
