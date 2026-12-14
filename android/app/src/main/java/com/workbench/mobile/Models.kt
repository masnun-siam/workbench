package com.workbench.mobile

import android.net.Uri
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.util.UUID

@Serializable
data class WorkbenchRoute(
    val kind: String,
    val label: String,
    val url: String
)

@Serializable
data class PairingPayload(
    val v: Int = 1,
    val name: String = "Workbench",
    val token: String = "",
    val routes: List<WorkbenchRoute> = emptyList()
)

@Serializable
data class ServerProfile(
    val id: String = UUID.randomUUID().toString(),
    val name: String,
    val token: String,
    val routes: List<WorkbenchRoute>,
    val lastConnectedUrl: String? = null
)

enum class ProbeStatus {
    PROBING,
    OK,
    AUTH_FAILED,
    UNREACHABLE
}

data class RouteProbeResult(
    val route: WorkbenchRoute,
    val status: ProbeStatus,
    val latencyMs: Long? = null,
    val httpCode: Int? = null,
    val error: String? = null
)

object PairingParser {
    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
        coerceInputValues = true
    }

    fun sanitizeRouteUrl(rawUrl: String): String? {
        val trimmed = rawUrl.trim()
        val uri = runCatching { Uri.parse(trimmed) }.getOrNull() ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        if (scheme != "http" && scheme != "https") return null
        val host = uri.host?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        if (UrlPolicy.violation(scheme, host) != null) {
            return null
        }
        val formattedHost = if (host.contains(':') && !host.startsWith('[')) "[$host]" else host
        val portPart = if (uri.port != -1) ":${uri.port}" else ""
        val cleanPath = uri.encodedPath?.trimEnd('/').orEmpty()
        return "$scheme://$formattedHost$portPart$cleanPath"
    }

    fun isPrivateOrTailscaleHost(host: String): Boolean = isCleartextAllowed(host)

    fun parse(rawInput: String): Result<ServerProfile> {
        val trimmed = rawInput.trim()
        if (trimmed.isEmpty()) {
            return Result.failure(IllegalArgumentException("Empty pairing data"))
        }

        if (trimmed.startsWith("{")) {
            return runCatching {
                val payload = json.decodeFromString<PairingPayload>(trimmed)
                val cleanRoutes = payload.routes
                    .mapNotNull { r ->
                        val clean = sanitizeRouteUrl(r.url) ?: return@mapNotNull null
                        r.copy(url = clean)
                    }
                    .distinctBy { it.url }
                    .take(10)

                require(cleanRoutes.isNotEmpty()) {
                    val blocked = payload.routes.firstNotNullOfOrNull { r ->
                        runCatching { java.net.URI(r.url.trim()) }.getOrNull()
                            ?.let { UrlPolicy.violation(it.scheme, it.host) }
                    }
                    blocked ?: "QR payload contains no valid routes"
                }

                ServerProfile(
                    name = payload.name.ifBlank { "Workbench" },
                    token = payload.token.trim(),
                    routes = cleanRoutes
                )
            }
        }

        if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
            return runCatching {
                val uri = Uri.parse(trimmed)
                val host = uri.host?.takeIf { it.isNotBlank() } ?: error("Invalid URL host")
                val token = uri.getQueryParameter("token")?.trim().orEmpty()
                val baseUrl = sanitizeRouteUrl(trimmed)
                    ?: error(UrlPolicy.violation(uri.scheme, host) ?: "Invalid URL")
                val (kind, label) = classifyHost(host, uri.scheme.equals("https", ignoreCase = true))

                ServerProfile(
                    name = host,
                    token = token,
                    routes = listOf(WorkbenchRoute(kind = kind, label = label, url = baseUrl))
                )
            }
        }

        return Result.failure(
            IllegalArgumentException("Unrecognized QR code. Scan the QR from Workbench → Connect Android, or paste a Workbench URL.")
        )
    }

    private fun classifyHost(host: String, isHttps: Boolean): Pair<String, String> {
        return when {
            host.endsWith(".ts.net") -> "tailscale_domain" to if (isHttps) "Tailscale HTTPS" else "Tailscale Domain"
            isTailscaleIp(host) -> "tailscale_ip" to "Tailscale IP"
            else -> "lan" to "Local Wi-Fi"
        }
    }

    private fun isTailscaleIp(host: String): Boolean {
        val parts = host.split(".")
        if (parts.size != 4) return false
        val a = parts[0].toIntOrNull() ?: return false
        val b = parts[1].toIntOrNull() ?: return false
        return a == 100 && b in 64..127
    }
}
