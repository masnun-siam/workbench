package com.workbench.mobile.update

import android.app.Activity
import android.app.Application
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import com.workbench.mobile.MainActivity
import android.content.pm.PackageInstaller
import android.os.Build
import android.os.Bundle
import android.util.Log
import androidx.core.content.pm.PackageInfoCompat
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import com.workbench.mobile.ProfileStore
import com.workbench.mobile.api.WorkbenchApi
import com.workbench.mobile.audio.DictationManager
import com.workbench.mobile.audio.DictationPhase
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.time.Instant
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * Self-hosted OTA updates: check the Workbench server for a newer APK, download and verify it,
 * and install it via PackageInstaller. Installs happen silently while no Workbench activity is
 * started and dictation is idle; otherwise the user can trigger "Restart now" at any time.
 */
object UpdateManager {
    private const val TAG = "WorkbenchUpdate"
    private const val PREFS = "workbench_update_prefs"
    private const val K_LATEST_CODE = "latest_code"
    private const val K_LATEST_NAME = "latest_name"
    private const val K_LAST_CHECK = "last_check_ms"
    private const val K_STATUS = "status"
    private const val K_PENDING_CODE = "pending_code"
    private const val K_PENDING_NAME = "pending_name"
    private const val K_ATTEMPT_CODE = "attempt_code"
    private const val K_ATTEMPTS = "attempts"
    private const val K_NEXT_ATTEMPT_MS = "next_attempt_ms"
    private const val K_FAILED_REASON = "failed_reason"

    private const val WORK_PERIODIC = "workbench_update_periodic"
    private const val WORK_LAUNCH = "workbench_update_launch"
    private const val WORK_RETRY = "workbench_update_retry"
    private const val IDLE_RETRY_MINUTES = 15L

    const val ACTION_INSTALL_RESULT = "com.workbench.mobile.UPDATE_INSTALL_RESULT"

    private val mutex = Mutex()
    private val installLock = Any()
    private val _state = MutableStateFlow(UpdateUiState())
    val state: StateFlow<UpdateUiState> = _state.asStateFlow()

    /** True when the in-app "Dictation in progress will be lost" dialog should show. */
    private val _restartPrompt = MutableStateFlow(false)
    val restartPrompt: StateFlow<Boolean> = _restartPrompt.asStateFlow()

    private val startedActivities = AtomicInteger(0)
    @Volatile private var initialized = false

    // In-memory only (lost with the process by design).
    @Volatile private var statusText = ""
    @Volatile private var working = false
    @Volatile private var awaitingConfirm = false
    @Volatile private var storedConfirm: Intent? = null

    val isAppInForeground: Boolean get() = startedActivities.get() > 0

    /** True while something the user is actively doing would be killed by an app update. */
    val isBusy: Boolean
        get() = DictationManager.state.value.phase != DictationPhase.IDLE

    private fun prefs(ctx: Context): SharedPreferences =
        ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** OTA only applies to the release app; the `.debug` dev build is installed via adb. */
    fun isOtaEnabled(ctx: Context): Boolean = !ctx.packageName.endsWith(".debug")

    fun init(context: Context) {
        if (initialized || !isOtaEnabled(context)) return
        synchronized(this) {
            if (initialized) return
            initialized = true
        }
        val app = context.applicationContext as Application
        statusText = prefs(app).getString(K_STATUS, "") ?: ""
        publish(app)
        app.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
            override fun onActivityStarted(activity: Activity) {
                startedActivities.incrementAndGet()
            }

            override fun onActivityStopped(activity: Activity) {
                if (startedActivities.decrementAndGet() <= 0 && pending(app) != null) {
                    // App just went to background: try to install the waiting update shortly (direct, no server call).
                    enqueueRetry(app, delaySeconds = 20L)
                }
            }

            override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
            override fun onActivityResumed(activity: Activity) {}
            override fun onActivityPaused(activity: Activity) {}
            override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
            override fun onActivityDestroyed(activity: Activity) {}
        })
        schedule(app)
    }

    private fun networkConstraints() =
        Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

    private fun schedule(ctx: Context) {
        val wm = WorkManager.getInstance(ctx)
        wm.enqueueUniquePeriodicWork(
            WORK_PERIODIC,
            ExistingPeriodicWorkPolicy.KEEP,
            PeriodicWorkRequestBuilder<UpdateWorker>(6, TimeUnit.HOURS)
                .setConstraints(networkConstraints())
                .build()
        )
        wm.enqueueUniqueWork(
            WORK_LAUNCH,
            ExistingWorkPolicy.REPLACE,
            OneTimeWorkRequestBuilder<UpdateWorker>().setConstraints(networkConstraints()).build()
        )
    }

    /** Retry/idle work: no network constraint, installs the APK already on disk. */
    private fun enqueueRetry(ctx: Context, delayMinutes: Long = 0L, delaySeconds: Long = 0L) {
        val req = OneTimeWorkRequestBuilder<UpdateRetryWorker>()
            .setInitialDelay(delayMinutes * 60 + delaySeconds, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(ctx).enqueueUniqueWork(WORK_RETRY, ExistingWorkPolicy.REPLACE, req)
    }

    // ---- State helpers ----

    private class Pending(val code: Long, val name: String, val apk: File)

    /** The verified APK waiting on disk for a version newer than the installed one. */
    private fun pending(ctx: Context): Pending? {
        val p = prefs(ctx)
        val code = p.getLong(K_PENDING_CODE, 0L)
        if (code <= 0L) return null
        val apk = apkFile(ctx, code)
        if (!apk.exists() || code <= installedVersionCode(ctx)) return null
        return Pending(code, p.getString(K_PENDING_NAME, "").orEmpty(), apk)
    }

    private fun failuresFor(ctx: Context, code: Long): Int {
        val p = prefs(ctx)
        return UpdatePolicy.failuresFor(p.getLong(K_ATTEMPT_CODE, 0L), p.getInt(K_ATTEMPTS, 0), code)
    }

    private fun resetAttempts(ctx: Context) {
        prefs(ctx).edit()
            .remove(K_ATTEMPT_CODE).remove(K_ATTEMPTS).remove(K_NEXT_ATTEMPT_MS).remove(K_FAILED_REASON)
            .apply()
    }

    private fun publish(ctx: Context) {
        val p = prefs(ctx)
        val pend = pending(ctx)
        val failures = pend?.let { failuresFor(ctx, it.code) } ?: 0
        val exhausted = pend != null && UpdatePolicy.isExhausted(failures)
        _state.value = UpdateUiState(
            status = statusText,
            working = working,
            latestName = p.getString(K_LATEST_NAME, null),
            latestCode = if (p.contains(K_LATEST_CODE)) p.getLong(K_LATEST_CODE, 0L) else null,
            lastCheckMs = p.getLong(K_LAST_CHECK, 0L),
            pendingVersionName = pend?.name,
            pendingVersionCode = pend?.code,
            readyToInstall = pend != null && !exhausted && !awaitingConfirm && !working,
            awaitingConfirm = awaitingConfirm,
            failedReason = p.getString(K_FAILED_REASON, null),
            attempts = failures,
            exhausted = exhausted
        )
    }

    private fun setStatus(ctx: Context, status: String, working: Boolean = false) {
        statusText = status
        this.working = working
        prefs(ctx).edit().putString(K_STATUS, status).apply()
        publish(ctx)
    }

    private fun updatesDir(ctx: Context): File =
        File(ctx.applicationContext.filesDir, "updates").also { it.mkdirs() }

    private fun apkFile(ctx: Context, code: Long) = File(updatesDir(ctx), "workbench-$code.apk")

    fun installedVersionCode(ctx: Context): Long {
        val pi = ctx.packageManager.getPackageInfo(ctx.packageName, 0)
        return PackageInfoCompat.getLongVersionCode(pi)
    }

    fun installedVersionName(ctx: Context): String =
        ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName.orEmpty()

    fun canRequestInstalls(ctx: Context): Boolean =
        ctx.packageManager.canRequestPackageInstalls()

    fun clearStalePending(ctx: Context) {
        val installed = installedVersionCode(ctx)
        updatesDir(ctx).listFiles()?.forEach { f ->
            val code = f.name.removePrefix("workbench-").removeSuffix(".apk").toLongOrNull()
            if (code == null || code <= installed) f.delete()
        }
        val p = prefs(ctx)
        if (p.getLong(K_PENDING_CODE, 0L) <= installed) {
            p.edit().remove(K_PENDING_CODE).remove(K_PENDING_NAME).apply()
            resetAttempts(ctx)
        }
    }

    // ---- Check ----

    /**
     * Check the server, download + verify if newer, and install if idle.
     * [manual] checks (Settings button) reset the failed-attempt count.
     */
    suspend fun check(
        context: Context,
        manual: Boolean,
        baseUrl: String? = null,
        token: String? = null
    ) {
        val ctx = context.applicationContext
        if (!isOtaEnabled(ctx)) {
            setStatus(ctx, "Updates are disabled in the debug build")
            return
        }
        init(ctx)
        mutex.withLock {
            withContext(Dispatchers.IO) {
                runCatching { doCheck(ctx, manual, baseUrl, token) }.onFailure {
                    Log.w(TAG, "update check failed", it)
                    setStatus(ctx, "Failed: ${it.message ?: it.javaClass.simpleName}")
                }
            }
        }
    }

    private fun resolveEndpoint(ctx: Context, baseUrl: String?, token: String?): Pair<String, String>? {
        if (!baseUrl.isNullOrBlank()) return baseUrl.trimEnd('/') to token.orEmpty()
        val store = ProfileStore(ctx)
        val profile = store.getActiveProfile()
        val url = store.getLastActiveRouteUrl() ?: profile?.routes?.firstOrNull()?.url
        if (url.isNullOrBlank()) return null
        return url.trimEnd('/') to profile?.token.orEmpty()
    }

    private fun request(base: String, token: String, path: String): Request.Builder {
        val b = Request.Builder().url("$base$path")
        if (token.isNotBlank()) b.header("Authorization", "Bearer $token")
        return b
    }

    private fun doCheck(ctx: Context, manual: Boolean, baseUrl: String?, token: String?) {
        clearStalePending(ctx)
        val (base, tok) = resolveEndpoint(ctx, baseUrl, token) ?: run {
            setStatus(ctx, "Failed: no server profile")
            return
        }
        val client = WorkbenchApi.SHARED_CLIENT
        val json = WorkbenchApi.SHARED_JSON
        val installedCode = installedVersionCode(ctx)
        val installedName = installedVersionName(ctx)
        setStatus(ctx, "Checking…", working = true)

        val latest: LatestApk? = client.newCall(request(base, tok, "/api/android/latest").get().build())
            .execute().use { resp ->
                when {
                    resp.code == 404 -> null
                    !resp.isSuccessful -> throw IOException("server returned HTTP ${resp.code}")
                    else -> json.decodeFromString<LatestApk>(resp.body?.string().orEmpty())
                }
            }

        prefs(ctx).edit().putLong(K_LAST_CHECK, System.currentTimeMillis()).apply()

        // Report installed version after every check (best effort).
        runCatching {
            val body = json.encodeToString(
                UpdateReport(installedCode, installedName, Instant.now().toString())
            ).toRequestBody("application/json; charset=utf-8".toMediaType())
            client.newCall(request(base, tok, "/api/android/report").post(body).build())
                .execute().close()
        }.onFailure { Log.w(TAG, "report failed", it) }

        if (latest == null) {
            setStatus(ctx, "No update published")
            return
        }
        prefs(ctx).edit()
            .putLong(K_LATEST_CODE, latest.versionCode)
            .putString(K_LATEST_NAME, latest.versionName)
            .apply()

        if (latest.versionCode <= installedCode) {
            setStatus(ctx, "Up to date")
            return
        }
        if (manual) resetAttempts(ctx)

        val apk = apkFile(ctx, latest.versionCode)
        val p = prefs(ctx)
        // A different pending build is replaced by the newer one (download() clears old files).
        if (!(apk.exists() && p.getLong(K_PENDING_CODE, 0L) == latest.versionCode)) {
            // Exhausted automatic retries stop everything until a manual Retry/Check.
            if (UpdatePolicy.isExhausted(failuresFor(ctx, latest.versionCode)) && !manual) {
                setStatus(ctx, failedStatus(ctx))
                return
            }
            setStatus(ctx, "Downloading v${latest.versionName}…", working = true)
            download(ctx, client, base, tok, latest, apk)
            p.edit()
                .putLong(K_PENDING_CODE, latest.versionCode)
                .putString(K_PENDING_NAME, latest.versionName)
                .apply()
        }
        autoInstall(ctx, userInitiatedCheck = manual)
    }

    private fun download(
        ctx: Context,
        client: okhttp3.OkHttpClient,
        base: String,
        token: String,
        latest: LatestApk,
        dest: File
    ) {
        updatesDir(ctx).listFiles()?.forEach { if (it != dest) it.delete() }
        val part = File(dest.parentFile, dest.name + ".part")
        val digest = MessageDigest.getInstance("SHA-256")
        client.newCall(request(base, token, "/api/android/apk").get().build()).execute().use { resp ->
            if (!resp.isSuccessful) throw IOException("download failed: HTTP ${resp.code}")
            val body = resp.body ?: throw IOException("download failed: empty body")
            part.outputStream().use { out ->
                body.byteStream().use { input ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        digest.update(buf, 0, n)
                        out.write(buf, 0, n)
                    }
                }
            }
        }
        val actual = digest.digest().joinToString("") { "%02x".format(it) }
        if (!actual.equals(latest.sha256.trim(), ignoreCase = true)) {
            part.delete()
            throw IOException("checksum mismatch, download discarded")
        }
        if (latest.size > 0 && part.length() != latest.size) {
            part.delete()
            throw IOException("size mismatch, download discarded")
        }
        dest.delete()
        if (!part.renameTo(dest)) throw IOException("could not store downloaded APK")
    }

    // ---- Install ----

    private fun failedStatus(ctx: Context): String =
        "Update failed: " + (prefs(ctx).getString(K_FAILED_REASON, null) ?: "unknown error")

    /** Apply the auto-install policy to the pending APK (silent when idle; never prompts). */
    private fun autoInstall(ctx: Context, userInitiatedCheck: Boolean = false) {
        val pend = pending(ctx) ?: run {
            working = false
            publish(ctx)
            return
        }
        val p = prefs(ctx)
        val now = System.currentTimeMillis()
        val failures = failuresFor(ctx, pend.code)
        val nextAt = p.getLong(K_NEXT_ATTEMPT_MS, 0L)
        val decision = UpdatePolicy.decide(
            hasPendingApk = true,
            canRequestInstalls = canRequestInstalls(ctx),
            appStarted = isAppInForeground,
            busy = isBusy,
            failures = failures,
            nowMs = now,
            nextAttemptAtMs = nextAt,
            userInitiated = false
        )
        when (decision) {
            UpdatePolicy.Decision.INSTALL -> {
                setStatus(ctx, "Installing v${pend.name}…", working = true)
                startSession(ctx, pend, auto = true)
            }
            UpdatePolicy.Decision.WAIT_IDLE -> {
                // Waiting for idle is not a failed attempt.
                setStatus(
                    ctx,
                    if (userInitiatedCheck || isAppInForeground) "v${pend.name} ready; tap Restart now to install"
                    else "v${pend.name} ready, waiting for idle"
                )
                UpdateNotifier.ready(ctx, pend.name)
                enqueueRetry(ctx, delayMinutes = IDLE_RETRY_MINUTES)
            }
            UpdatePolicy.Decision.WAIT_BACKOFF -> {
                setStatus(ctx, "v${pend.name} ready; retrying automatically")
                UpdateNotifier.ready(ctx, pend.name)
                enqueueRetry(ctx, delaySeconds = ((nextAt - now) / 1000L).coerceAtLeast(1L))
            }
            UpdatePolicy.Decision.NEEDS_PERMISSION ->
                setStatus(ctx, "v${pend.name} downloaded; allow installs from this app to continue")
            UpdatePolicy.Decision.EXHAUSTED -> setStatus(ctx, failedStatus(ctx))
            UpdatePolicy.Decision.NONE -> setStatus(ctx, statusText)
        }
    }

    /**
     * Retry/idle trigger (UpdateRetryWorker, on-background): install the APK on disk directly,
     * with no server call. Falls back to a normal check only when no APK is pending.
     */
    suspend fun retryInstall(context: Context) {
        val ctx = context.applicationContext
        if (!isOtaEnabled(ctx)) return
        init(ctx)
        if (pending(ctx) == null) {
            check(ctx, manual = false)
            return
        }
        mutex.withLock { withContext(Dispatchers.IO) { runCatching { autoInstall(ctx) }.onFailure {
            Log.w(TAG, "retry install failed", it)
        } } }
    }

    enum class RestartResult { STARTED, NO_PENDING, NEEDS_PERMISSION, DICTATION_PROMPT }

    /**
     * User-triggered install ("Restart now"): bypasses the foreground gate. If dictation is active and
     * [force] is false, raises [restartPrompt] instead so the UI can confirm first.
     */
    suspend fun restartNow(context: Context, force: Boolean = false): RestartResult {
        val ctx = context.applicationContext
        init(ctx)
        if (!force && isBusy) {
            _restartPrompt.value = true
            return RestartResult.DICTATION_PROMPT
        }
        _restartPrompt.value = false
        return withContext(Dispatchers.IO) { startUserInstall(ctx) }
    }

    fun dismissRestartPrompt() {
        _restartPrompt.value = false
    }

    /** Retry after exhausted/failed: reinstall the pending APK, or run a manual check if it is gone. */
    suspend fun retry(context: Context, baseUrl: String? = null, token: String? = null) {
        val ctx = context.applicationContext
        init(ctx)
        resetAttempts(ctx)
        publish(ctx)
        if (pending(ctx) != null) {
            restartNow(ctx)
        } else {
            check(ctx, manual = true, baseUrl = baseUrl, token = token)
        }
    }

    /** Notification action: install now, or open the app to confirm when dictation is active. */
    suspend fun restartFromNotification(context: Context) {
        val ctx = context.applicationContext
        init(ctx)
        if (isBusy) {
            _restartPrompt.value = true
            runCatching {
                ctx.startActivity(
                    Intent(ctx, MainActivity::class.java)
                        .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK)
                )
            }.onFailure {
                // Background activity start was blocked; offer a tappable notification instead.
                UpdateNotifier.dictationBusy(ctx)
            }
            return
        }
        withContext(Dispatchers.IO) { startUserInstall(ctx) }
    }

    private fun startUserInstall(ctx: Context): RestartResult {
        val pend = pending(ctx) ?: run {
            setStatus(ctx, "No update ready to install")
            return RestartResult.NO_PENDING
        }
        if (!canRequestInstalls(ctx)) {
            setStatus(ctx, "v${pend.name} downloaded; allow installs from this app to continue")
            return RestartResult.NEEDS_PERMISSION
        }
        // A user action starts a fresh attempt cycle.
        resetAttempts(ctx)
        UpdateNotifier.cancelReady(ctx)
        UpdateNotifier.cancelFailed(ctx)
        // If the confirm prompt is still held in memory and we are visible, just show it.
        if (storedConfirm != null && isAppInForeground && launchStoredConfirm(ctx)) return RestartResult.STARTED
        setStatus(ctx, "Installing v${pend.name}…", working = true)
        startSession(ctx, pend, auto = false)
        return RestartResult.STARTED
    }

    private fun startSession(ctx: Context, pend: Pending, auto: Boolean) {
        runCatching {
            synchronized(installLock) { install(ctx, pend.apk, pend.code, auto) }
        }.onFailure {
            Log.w(TAG, "could not start install session", it)
            onInstallFailed(ctx, pend.code, PackageInstaller.STATUS_FAILURE, it.message ?: "could not start install", auto)
        }
    }

    private fun install(ctx: Context, apk: File, versionCode: Long, auto: Boolean) {
        val installer = ctx.packageManager.packageInstaller
        // Drop sessions left over from earlier attempts so only one install is in flight.
        installer.mySessions.forEach { runCatching { installer.abandonSession(it.sessionId) } }
        storedConfirm = null
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(ctx.packageName)
            setSize(apk.length())
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
            }
        }
        val sessionId = installer.createSession(params)
        installer.openSession(sessionId).use { session ->
            apk.inputStream().use { input ->
                session.openWrite("workbench.apk", 0, apk.length()).use { out ->
                    input.copyTo(out)
                    session.fsync(out)
                }
            }
            val intent = Intent(ctx, InstallReceiver::class.java).apply {
                action = ACTION_INSTALL_RESULT
                setPackage(ctx.packageName)
                putExtra(InstallReceiver.EXTRA_VERSION_CODE, versionCode)
                putExtra(InstallReceiver.EXTRA_AUTO, auto)
            }
            // Mutable is required so the system can attach the status extras.
            val pi = PendingIntent.getBroadcast(
                ctx, sessionId, intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
            )
            session.commit(pi.intentSender)
        }
    }

    // ---- Results from InstallReceiver ----

    /** The system needs the user to confirm: launch now if visible, else hold it and notify. */
    internal fun onConfirmRequired(context: Context, confirm: Intent) {
        val ctx = context.applicationContext
        init(ctx)
        confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        awaitingConfirm = true
        working = false
        statusText = "Waiting for install confirmation"
        prefs(ctx).edit().putString(K_STATUS, statusText).apply()
        when (UpdatePolicy.confirmAction(isAppInForeground)) {
            UpdatePolicy.ConfirmAction.LAUNCH_NOW -> {
                storedConfirm = null
                runCatching { ctx.startActivity(confirm) }
                    .onFailure {
                        Log.w(TAG, "could not launch confirm UI", it)
                        storedConfirm = confirm
                    }
            }
            UpdatePolicy.ConfirmAction.STORE_AND_NOTIFY -> {
                // Never start an activity from the background; hold the intent until the app is opened.
                storedConfirm = confirm
                UpdateNotifier.finishUpdating(ctx)
            }
        }
        publish(ctx)
    }

    /** Launch a held confirm intent, if any. Called when MainActivity starts/resumes. */
    fun launchStoredConfirm(context: Context): Boolean {
        val intent = storedConfirm ?: return false
        storedConfirm = null
        val ctx = context.applicationContext
        UpdateNotifier.cancelFinish(ctx)
        return runCatching { context.startActivity(intent) }
            .onFailure { Log.w(TAG, "could not launch confirm UI", it) }
            .isSuccess
    }

    internal fun onInstallFailed(context: Context, versionCode: Long, status: Int, reason: String, auto: Boolean) {
        val ctx = context.applicationContext
        init(ctx)
        awaitingConfirm = false
        storedConfirm = null
        val p = prefs(ctx)

        if (status == PackageInstaller.STATUS_FAILURE_ABORTED) {
            // The user dismissed the confirmation: not a failure; keep the APK and offer Restart now again.
            setStatus(ctx, "Install cancelled")
            return
        }
        if (UpdatePolicy.isCorruptFailure(status)) {
            // Bad APK: discard so the next check downloads a fresh copy.
            apkFile(ctx, versionCode).delete()
            p.edit().remove(K_PENDING_CODE).remove(K_PENDING_NAME).apply()
        }
        p.edit().putString(K_FAILED_REASON, reason).apply()

        var notifyUser = !auto
        if (auto) {
            val failures = failuresFor(ctx, versionCode) + 1
            val delay = UpdatePolicy.retryDelayMinutes(failures)
            p.edit()
                .putLong(K_ATTEMPT_CODE, versionCode)
                .putInt(K_ATTEMPTS, failures)
                .putLong(K_NEXT_ATTEMPT_MS, UpdatePolicy.nextAttemptAtMs(System.currentTimeMillis(), failures))
                .apply()
            if (delay != null) {
                enqueueRetry(ctx, delayMinutes = delay)
            } else {
                notifyUser = true // exhausted: stop retrying and tell the user
            }
        }
        val exhausted = UpdatePolicy.isExhausted(failuresFor(ctx, versionCode))
        setStatus(
            ctx,
            if (auto && !exhausted) "Update failed: $reason (will retry)" else "Update failed: $reason"
        )
        if (notifyUser) UpdateNotifier.failed(ctx, reason)
    }
}
