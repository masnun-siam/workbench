package com.workbench.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.BufferedReader
import java.io.InputStreamReader
import java.util.concurrent.TimeUnit

/**
 * Optional foreground SSE listener for high-signal Workbench alerts
 * (`waiting_for_input`, run failures, stalled runs, coordinator stalls).
 */
class AttentionNotificationService : Service() {
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var sseJob: Job? = null
    private val json = Json { ignoreUnknownKeys = true }

    private val client = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS) // infinite SSE stream
        .addInterceptor(com.workbench.mobile.CleartextGuardInterceptor())
        .build()

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        ensureChannels()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        ServiceCompat.startForeground(
            this,
            STATUS_NOTIFICATION_ID,
            buildStatusNotification("Connecting to Workbench…"),
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            } else {
                0
            }
        )
        if (sseJob?.isActive != true) {
            sseJob = serviceScope.launch { runSseLoop() }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        sseJob?.cancel()
        serviceScope.cancel()
        super.onDestroy()
    }

    private suspend fun runSseLoop() {
        val store = ProfileStore(this)
        var backoffMs = 2_000L

        while (serviceScope.isActive) {
            val profile = store.getActiveProfile()
            val baseUrl = store.getLastActiveRouteUrl()
                ?: profile?.routes?.firstOrNull()?.url
            val token = profile?.token.orEmpty()

            if (baseUrl.isNullOrBlank()) {
                updateStatusNotification("Waiting for Workbench server profile…")
                delay(10_000L)
                continue
            }

            val streamUrl = "${baseUrl.trimEnd('/')}/api/attention/stream"
            val reqBuilder = Request.Builder().url(streamUrl)
            if (token.isNotBlank()) {
                reqBuilder.header("Authorization", "Bearer $token")
            }

            try {
                client.newCall(reqBuilder.build()).execute().use { resp ->
                    if (!resp.isSuccessful) {
                        WorkbenchWidgetProvider.markOffline(this@AttentionNotificationService)
                        updateStatusNotification("Workbench unreachable (HTTP ${resp.code})")
                        delay(backoffMs)
                        backoffMs = (backoffMs * 2).coerceAtMost(30_000L)
                        return@use
                    }
                    backoffMs = 2_000L
                    updateStatusNotification("Listening for run alerts")

                    val body = resp.body ?: return@use
                    BufferedReader(InputStreamReader(body.byteStream())).use { reader ->
                        while (serviceScope.isActive) {
                            val line = reader.readLine() ?: break
                            if (line.startsWith("data:")) {
                                val payload = line.removePrefix("data:").trim()
                                if (payload.isNotEmpty()) {
                                    handleEvent(payload)
                                }
                            }
                        }
                    }
                }
            } catch (_: Exception) {
                WorkbenchWidgetProvider.markOffline(this)
                updateStatusNotification("Reconnecting to Workbench…")
            }

            delay(backoffMs)
            backoffMs = (backoffMs * 2).coerceAtMost(30_000L)
        }
    }

    private fun handleEvent(payload: String) {
        val obj = runCatching { json.parseToJsonElement(payload).jsonObject }.getOrNull() ?: return
        when (obj["type"]?.jsonPrimitive?.content) {
            "snapshot" -> {
                val snap = obj["snapshot"]?.jsonObject ?: return
                val activeCount = snap["active_count"]?.jsonPrimitive?.intOrNull ?: 0
                runCatching {
                    val full = com.workbench.mobile.api.WorkbenchApi.SHARED_JSON.decodeFromJsonElement(
                        com.workbench.mobile.api.AttentionSnapshot.serializer(), snap
                    )
                    WorkbenchWidgetProvider.pushSnapshot(this, full)
                }
                val statusText = if (activeCount > 0) {
                    "$activeCount item${if (activeCount == 1) "" else "s"} need attention"
                } else {
                    "Connected · All clear"
                }
                updateStatusNotification(statusText)
            }
            "alert" -> {
                val item = obj["item"]?.jsonObject ?: return
                val parsed = runCatching {
                    json.decodeFromJsonElement(com.workbench.mobile.api.AttentionItem.serializer(), obj["item"]!!)
                }.getOrNull() ?: return
                if (parsed.key.isBlank()) return
                serviceScope.launch { showActionableAlert(parsed) }
            }
        }
    }

    private fun ensureChannels() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val statusChannel = NotificationChannel(
            CHANNEL_STATUS,
            "Workbench Connection",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Silent ongoing indicator while listening for run alerts"
            setShowBadge(false)
        }
        val alertChannel = NotificationChannel(
            CHANNEL_ALERTS,
            "Workbench Alerts",
            NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Runs waiting for input, failures, and stalled coordinators"
        }
        nm.createNotificationChannel(statusChannel)
        nm.createNotificationChannel(alertChannel)
    }

    private fun buildStatusNotification(text: String): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_ACTION, ACTION_OPEN_ATTENTION)
        }
        val pi = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_STATUS)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("Workbench")
            .setContentText(text)
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(pi)
            .build()
    }

    private fun updateStatusNotification(text: String) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(STATUS_NOTIFICATION_ID, buildStatusNotification(text))
    }

    /**
     * Posts the alert right away with Reply/Snooze/Dismiss, then enriches `run_waiting`
     * with the question's option buttons and the server's suggested answer.
     */
    private suspend fun showActionableAlert(item: com.workbench.mobile.api.AttentionItem) {
        var payload = NotificationActionLogic.fromItem(item)
        if (item.kind != "run_waiting" || payload.runId == null) {
            AttentionNotifier.post(this, payload)
            return
        }
        val api = currentApi()
        val options = if (api == null) emptyList() else runCatching {
            val run = api.getRun(payload.runId!!)
            val pq = run.pendingQuestionJson?.takeIf { it.isNotBlank() }
                ?.let { api.json.decodeFromString<com.workbench.mobile.api.PendingQuestion>(it) }
            pq?.let(NotificationActionLogic::answerableOptions).orEmpty()
        }.getOrDefault(emptyList())
        payload = payload.copy(options = options)
        AttentionNotifier.post(this, payload)
        if (api == null || options.size < 2) return
        // The hint comes from a model call, so it may be slow: update quietly if it arrives.
        val hint = withTimeoutOrNull(15_000L) {
            runCatching { api.getQuestionHint(payload.runId!!) }.getOrNull()
        }
        val choices = NotificationActionLogic.replyChoices(options, hint?.likelyOption)
        if (choices.isNotEmpty()) {
            AttentionNotifier.post(this, payload.copy(choices = choices), quiet = true)
        }
    }

    private fun currentApi(): com.workbench.mobile.api.WorkbenchApi? {
        val store = ProfileStore(this)
        val profile = store.getActiveProfile()
        val baseUrl = store.getLastActiveRouteUrl() ?: profile?.routes?.firstOrNull()?.url
        if (baseUrl.isNullOrBlank()) return null
        return com.workbench.mobile.api.WorkbenchApi(baseUrl, profile?.token.orEmpty())
    }

    companion object {
        const val CHANNEL_STATUS = "workbench_status"
        const val CHANNEL_ALERTS = "workbench_alerts"
        const val STATUS_NOTIFICATION_ID = 4173
        const val ACTION_STOP = "com.workbench.mobile.STOP_ATTENTION"
        const val EXTRA_OPEN_RUN_ID = "extra_open_run_id"
        const val EXTRA_ACTION = "extra_action"
        /** A `WbTab` enum name (e.g. "ASK", "PR_REVIEW") to switch to on launch. */
        const val EXTRA_OPEN_TAB = "extra_open_tab"
        const val EXTRA_OPEN_PROJECT_ID = "extra_open_project_id"
        const val ACTION_OPEN_RUNS = "open_runs"
        const val ACTION_OPEN_ATTENTION = "open_attention"
        const val ACTION_OPEN_PR = "open_pr"
        const val ACTION_OPEN_ASK = "open_ask"
        const val ACTION_VOICE_NOTE = "voice_note"
        const val ACTION_NEW_NOTE = "new_note"

        fun start(context: Context) {
            val intent = Intent(context, AttentionNotificationService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        /** Starts the listener if the user hasn't turned background alerts off. Safe from receivers. */
        fun startIfEnabled(context: Context) {
            if (!ProfileStore(context).isBgNotificationsEnabled()) return
            runCatching { start(context) }
        }

        fun stop(context: Context) {
            val intent = Intent(context, AttentionNotificationService::class.java).apply {
                action = ACTION_STOP
            }
            context.startService(intent)
        }
    }
}
