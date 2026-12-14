package com.workbench.mobile

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

data class ProbeSummary(
    val results: List<RouteProbeResult>,
    val bestRoute: RouteProbeResult?,
    val authFailed: Boolean
)

object RouteProber {
    private val client = OkHttpClient.Builder()
        .connectTimeout(2500, TimeUnit.MILLISECONDS)
        .readTimeout(2500, TimeUnit.MILLISECONDS)
        .writeTimeout(2500, TimeUnit.MILLISECONDS)
        .retryOnConnectionFailure(false)
        .addInterceptor(CleartextGuardInterceptor())
        .build()

    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
        coerceInputValues = true
    }

    private suspend fun Call.awaitResponse(): Response = suspendCancellableCoroutine { cont ->
        cont.invokeOnCancellation { cancel() }
        enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (cont.isActive) cont.resumeWithException(e)
            }

            override fun onResponse(call: Call, response: Response) {
                if (cont.isActive) cont.resume(response) else response.close()
            }
        })
    }

    suspend fun probeAll(profile: ServerProfile): ProbeSummary = coroutineScope {
        val results = profile.routes.map { route ->
            async(Dispatchers.IO) {
                probeSingle(route, profile.token)
            }
        }.awaitAll()

        val reachable = results.filter { it.status == ProbeStatus.OK }
        val best = selectBestRoute(reachable)
        val authFailed = best == null && results.any { it.status == ProbeStatus.AUTH_FAILED }

        ProbeSummary(
            results = results,
            bestRoute = best,
            authFailed = authFailed
        )
    }

    private suspend fun probeSingle(route: WorkbenchRoute, token: String): RouteProbeResult {
        val base = route.url.trimEnd('/')
        val reqBuilder = Request.Builder()
            .url("$base/api/ping")
            .get()
        if (token.isNotBlank()) {
            reqBuilder.header("Authorization", "Bearer $token")
        }

        val startNs = System.nanoTime()
        var needsLegacyFallback = false
        val primaryResult: RouteProbeResult? = try {
            client.newCall(reqBuilder.build()).awaitResponse().use { resp ->
                val elapsedMs = ((System.nanoTime() - startNs) / 1_000_000L).coerceAtLeast(1L)
                when (resp.code) {
                    200 -> RouteProbeResult(route, ProbeStatus.OK, elapsedMs, 200)
                    401, 403 -> RouteProbeResult(route, ProbeStatus.AUTH_FAILED, elapsedMs, resp.code, "Token rejected (${resp.code})")
                    404 -> {
                        needsLegacyFallback = true
                        null
                    }
                    else -> RouteProbeResult(route, ProbeStatus.UNREACHABLE, elapsedMs, resp.code, "HTTP ${resp.code}")
                }
            }
        } catch (e: Exception) {
            RouteProbeResult(route, ProbeStatus.UNREACHABLE, error = e.message ?: e.javaClass.simpleName)
        }

        return if (needsLegacyFallback) probeLegacyHealth(route, token) else primaryResult!!
    }

    private suspend fun probeLegacyHealth(route: WorkbenchRoute, token: String): RouteProbeResult {
        val base = route.url.trimEnd('/')
        val reqBuilder = Request.Builder()
            .url("$base/api/health")
            .get()
        if (token.isNotBlank()) {
            reqBuilder.header("Authorization", "Bearer $token")
        }
        val startNs = System.nanoTime()
        return try {
            client.newCall(reqBuilder.build()).awaitResponse().use { resp ->
                val elapsedMs = ((System.nanoTime() - startNs) / 1_000_000L).coerceAtLeast(1L)
                when (resp.code) {
                    200 -> RouteProbeResult(route, ProbeStatus.OK, elapsedMs, 200)
                    401, 403 -> RouteProbeResult(route, ProbeStatus.AUTH_FAILED, elapsedMs, resp.code, "Token rejected")
                    else -> RouteProbeResult(route, ProbeStatus.UNREACHABLE, elapsedMs, resp.code, "HTTP ${resp.code}")
                }
            }
        } catch (e: Exception) {
            RouteProbeResult(route, ProbeStatus.UNREACHABLE, error = e.message ?: e.javaClass.simpleName)
        }
    }

    private fun selectBestRoute(reachable: List<RouteProbeResult>): RouteProbeResult? {
        if (reachable.isEmpty()) return null
        val fastLan = reachable.firstOrNull {
            it.route.kind == "lan" && (it.latencyMs ?: Long.MAX_VALUE) < 450L
        }
        if (fastLan != null) return fastLan

        val tsDomain = reachable.firstOrNull { it.route.kind == "tailscale_domain" }
        if (tsDomain != null) return tsDomain

        val tsIp = reachable.firstOrNull { it.route.kind == "tailscale_ip" }
        if (tsIp != null) return tsIp

        return reachable.minByOrNull { it.latencyMs ?: Long.MAX_VALUE }
    }

    suspend fun fetchFreshRoutes(activeUrl: String, token: String): List<WorkbenchRoute>? =
        withContext(Dispatchers.IO) {
            val base = activeUrl.trimEnd('/')
            val reqBuilder = Request.Builder()
                .url("$base/api/connection-info")
                .get()
            if (token.isNotBlank()) {
                reqBuilder.header("Authorization", "Bearer $token")
            }
            runCatching {
                client.newCall(reqBuilder.build()).awaitResponse().use { resp ->
                    if (!resp.isSuccessful) return@use null
                    val body = resp.body?.string() ?: return@use null
                    val payload = json.decodeFromString<PairingPayload>(body)
                    payload.routes
                        .mapNotNull { r ->
                            val clean = PairingParser.sanitizeRouteUrl(r.url) ?: return@mapNotNull null
                            r.copy(url = clean)
                        }
                        .distinctBy { it.url }
                        .take(10)
                        .takeIf { it.isNotEmpty() }
                }
            }.getOrNull()
        }
}
