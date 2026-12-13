package com.workbench.mobile.update

import android.app.Activity
import android.app.Application
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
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
 * and install it silently via PackageInstaller once the app is idle.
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
    private const val K_FAILED_CODE = "failed_code"

    private const val WORK_PERIODIC = "workbench_update_periodic"
    private const val WORK_LAUNCH = "workbench_update_launch"
    private const val WORK_RETRY = "workbench_update_retry"
    private const val RETRY_MINUTES = 15L

    const val ACTION_INSTALL_RESULT = "com.workbench.mobile.UPDATE_INSTALL_RESULT"

    private val mutex = Mutex()
    private val _state = MutableStateFlow(UpdateUiState())
    val state: StateFlow<UpdateUiState> = _state.asStateFlow()

    private val startedActivities = AtomicInteger(0)
    @Volatile private var initialized = false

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
        val p = prefs(app)
        _state.value = UpdateUiState(
            status = p.getString(K_STATUS, "") ?: "",
            latestName = p.getString(K_LATEST_NAME, null),
            latestCode = if (p.contains(K_LATEST_CODE)) p.getLong(K_LATEST_CODE, 0L) else null,
            lastCheckMs = p.getLong(K_LAST_CHECK, 0L)
        )
        app.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
            override fun onActivityStarted(activity: Activity) {
                startedActivities.incrementAndGet()
            }

            override fun onActivityStopped(activity: Activity) {
                if (startedActivities.decrementAndGet() <= 0 && hasPending(app)) {
                    // App just went to background: try to install a waiting update shortly.
                    enqueueOneTime(app, WORK_RETRY, delayMinutes = 0L, delaySeconds = 20L)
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
        enqueueOneTime(ctx, WORK_LAUNCH, 0L, 0L)
    }

    private fun enqueueOneTime(ctx: Context, name: String, delayMinutes: Long, delaySeconds: Long) {
        val req = OneTimeWorkRequestBuilder<UpdateWorker>()
            .setConstraints(networkConstraints())
            .setInitialDelay(delayMinutes * 60 + delaySeconds, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(ctx).enqueueUniqueWork(name, ExistingWorkPolicy.REPLACE, req)
    }

    // ---- State helpers ----

    private fun setStatus(ctx: Context, status: String, working: Boolean = false) {
        prefs(ctx).edit().putString(K_STATUS, status).apply()
        _state.value = _state.value.copy(status = status, working = working)
    }

    private fun hasPending(ctx: Context): Boolean = prefs(ctx).getLong(K_PENDING_CODE, 0L) > 0L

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
        }
    }

    // ---- Check ----

    /**
     * Check the server, download + verify if newer, and install if idle.
     * [manual] checks (Settings button) retry a previously failed version.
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

        val now = System.currentTimeMillis()
        prefs(ctx).edit().putLong(K_LAST_CHECK, now).apply()
        _state.value = _state.value.copy(lastCheckMs = now)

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
        _state.value = _state.value.copy(latestCode = latest.versionCode, latestName = latest.versionName)

        if (latest.versionCode <= installedCode) {
            setStatus(ctx, "Up to date")
            return
        }
        if (!manual && prefs(ctx).getLong(K_FAILED_CODE, 0L) == latest.versionCode) {
            setStatus(ctx, "Last install of v${latest.versionName} failed; use Check for updates to retry")
            return
        }

        val apk = apkFile(ctx, latest.versionCode)
        val p = prefs(ctx)
        if (!(apk.exists() && p.getLong(K_PENDING_CODE, 0L) == latest.versionCode)) {
            setStatus(ctx, "Downloading v${latest.versionName}…", working = true)
            download(ctx, client, base, tok, latest, apk)
            p.edit()
                .putLong(K_PENDING_CODE, latest.versionCode)
                .putString(K_PENDING_NAME, latest.versionName)
                .apply()
        }
        tryInstall(ctx, latest.versionName, apk, latest.versionCode)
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

    /** Install a downloaded+verified APK if idle; otherwise leave it and schedule a retry. */
    private fun tryInstall(ctx: Context, versionName: String, apk: File, versionCode: Long) {
        if (!canRequestInstalls(ctx)) {
            setStatus(ctx, "v$versionName downloaded; allow installs from this app to continue")
            return
        }
        if (isAppInForeground || isBusy) {
            setStatus(ctx, "v$versionName ready, waiting for idle")
            enqueueOneTime(ctx, WORK_RETRY, RETRY_MINUTES, 0L)
            return
        }
        setStatus(ctx, "Installing v$versionName…", working = true)
        install(ctx, apk, versionCode)
    }

    /** Called from the worker retry path via [check]; also used directly if a pending APK exists. */
    private fun install(ctx: Context, apk: File, versionCode: Long) {
        val installer = ctx.packageManager.packageInstaller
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

    internal fun onInstallFailed(ctx: Context, versionCode: Long, reason: String) {
        init(ctx)
        prefs(ctx).edit().putLong(K_FAILED_CODE, versionCode).apply()
        apkFile(ctx, versionCode).delete()
        prefs(ctx).edit().remove(K_PENDING_CODE).remove(K_PENDING_NAME).apply()
        setStatus(ctx, "Failed: $reason")
    }

    internal fun onAwaitingUserAction(ctx: Context) {
        init(ctx)
        setStatus(ctx, "Waiting for install confirmation")
    }
}
