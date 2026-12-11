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
        if (scheme == "http" && !isPrivateOrTailscaleHost(host)) {
            return null
        }
        val formattedHost = if (host.contains(':') && !host.startsWith('[')) "[$host]" else host
        val portPart = if (uri.port != -1) ":${uri.port}" else ""
        val cleanPath = uri.encodedPath?.trimEnd('/').orEmpty()
        return "$scheme://$formattedHost$portPart$cleanPath"
    }

    fun isPrivateOrTailscaleHost(host: String): Boolean {
        val h = host.lowercase().trim('[', ']')
        if (h == "localhost" || h.endsWith(".local") || h.endsWith(".ts.net") || h.endsWith(".lan")) {
            return true
        }
        val parts = h.split(".")
        if (parts.size == 4) {
            val a = parts[0].toIntOrNull() ?: return false
            val b = parts[1].toIntOrNull() ?: return false
            if (a == 10) return true
            if (a == 127) return true
            if (a == 172 && b in 16..31) return true
            if (a == 192 && b == 168) return true
            if (a == 100 && b in 64..127) return true
        }
        return false
    }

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

                require(cleanRoutes.isNotEmpty()) { "QR payload contains no valid routes" }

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
                    ?: error("HTTP is only allowed for private LAN or Tailscale hosts; use HTTPS for public domains.")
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
