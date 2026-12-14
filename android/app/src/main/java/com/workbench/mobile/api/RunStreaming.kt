package com.workbench.mobile.api

import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
import kotlinx.coroutines.withContext
import kotlinx.coroutines.Dispatchers
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.Request
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * One item of the server's `/api/runs/{id}/stream` SSE feed (`RunStreamItem` in runner.rs).
 * `kind` is "event" (a transcript event with `event` set), "status" (`status` set, optionally
 * `pending_question`) or "activity" (terminal activity from hc).
 */
@Serializable
data class RunStreamItem(
    @SerialName("run_id") val runId: String = "",
    val kind: String = "",
    val event: RunEventRecord? = null,
    val status: String? = null,
    val activity: String? = null
)

object RunStreaming {
    val TERMINAL_STATUSES = setOf("completed", "failed", "cancelled")

    fun isTerminal(status: String?): Boolean = status in TERMINAL_STATUSES

    /** Extracts the payload of an SSE `data:` line, or null for comments, blanks and other fields. */
    fun dataPayload(line: String): String? {
        if (!line.startsWith("data:")) return null
        return line.removePrefix("data:").trim().ifEmpty { null }
    }

    fun parseItem(payload: String, json: Json): RunStreamItem? =
        runCatching { json.decodeFromString(RunStreamItem.serializer(), payload) }.getOrNull()

    /** Merges incoming events into [existing] by seq (idempotent: replays after reconnect are safe). */
    fun mergeEvents(existing: List<RunEventRecord>, incoming: List<RunEventRecord>): List<RunEventRecord> {
        if (incoming.isEmpty()) return existing
        val bySeq = LinkedHashMap<Long, RunEventRecord>()
        existing.forEach { bySeq[it.seq] = it }
        incoming.forEach { bySeq[it.seq] = it }
        return bySeq.values.sortedBy { it.seq }
    }

    /** Exponential backoff: 1s, 2s, 4s ... capped at 30s. [attempt] starts at 0. */
    fun backoffMs(attempt: Int, baseMs: Long = 1_000L, capMs: Long = 30_000L): Long {
        val shift = attempt.coerceIn(0, 20)
        return (baseMs shl shift).coerceAtMost(capMs)
    }
}

/**
 * Opens `/api/runs/{id}/stream` and calls [onItem] for each item until the server closes the
 * stream (returns normally) or it fails (throws IOException). Cancelling the caller cancels the call.
 */
suspend fun WorkbenchApi.streamRun(runId: String, onItem: suspend (RunStreamItem) -> Unit) {
    val streamClient = WorkbenchApi.SHARED_CLIENT.newBuilder()
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .retryOnConnectionFailure(false)
        .build()
    val req = Request.Builder()
        .url("${baseUrl.trimEnd('/')}/api/runs/${java.net.URLEncoder.encode(runId, "UTF-8").replace("+", "%20")}/stream")
        .header("Accept", "text/event-stream")
        .apply { if (token.isNotBlank()) header("Authorization", "Bearer $token") }
        .build()
    withContext(Dispatchers.IO) {
        val call = streamClient.newCall(req)
        val job = currentCoroutineContext().job
        val handle = job.invokeOnCompletion { call.cancel() }
        try {
            call.execute().use { resp ->
                if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}")
                val reader = resp.body?.charStream()?.buffered() ?: throw IOException("empty stream body")
                while (true) {
                    currentCoroutineContext().ensureActive()
                    val line = reader.readLine() ?: break
                    val payload = RunStreaming.dataPayload(line) ?: continue
                    val item = RunStreaming.parseItem(payload, json) ?: continue
                    onItem(item)
                }
            }
        } finally {
            handle.dispose()
        }
    }
}
