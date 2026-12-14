package com.workbench.mobile

import okhttp3.Interceptor
import okhttp3.Response
import java.io.IOException

/**
 * Cleartext (HTTP) policy. Pure Kotlin so it can be unit tested on the JVM.
 *
 * HTTP is allowed only for hosts that are not reachable from the public internet:
 * loopback, RFC1918, link-local, Tailscale CGNAT (100.64.0.0/10), `.local` mDNS
 * names and bare (dot-free) hostnames. Everything else, including `*.ts.net`
 * (which has real certificates), must use HTTPS.
 */
fun isCleartextAllowed(host: String): Boolean {
    val h = host.trim().trim('[', ']').trimEnd('.').lowercase()
    if (h.isEmpty()) return false

    if (h.contains(':')) {
        // IPv6 literal: loopback and link-local (fe80::/10) only.
        if (h == "::1" || h == "0:0:0:0:0:0:0:1") return true
        val first = h.substringBefore(':')
        val v = first.toIntOrNull(16) ?: return false
        return first.length in 1..4 && v in 0xfe80..0xfebf
    }

    if (h == "localhost") return true

    val parts = h.split('.')
    val looksNumeric = parts.all { it.isNotEmpty() && it.all(Char::isDigit) }
    if (parts.size == 4 && looksNumeric) {
        val o = parts.map { it.toIntOrNull() ?: return false }
        if (o.any { it !in 0..255 }) return false
        val (a, b) = o[0] to o[1]
        return a == 10 ||
            a == 127 ||
            (a == 172 && b in 16..31) ||
            (a == 192 && b == 168) ||
            (a == 169 && b == 254) ||
            (a == 100 && b in 64..127)
    }
    if (looksNumeric) return false // odd numeric forms (e.g. "1.2.3") are not trusted

    if (h.endsWith(".local")) return h.length > ".local".length
    return !h.contains('.') // bare hostname
}

object UrlPolicy {
    const val HTTPS_REQUIRED_MESSAGE =
        "HTTP is only allowed for private LAN, Tailscale IP or .local hosts. Use https:// for this address."

    /** Returns null when [scheme]/[host] is acceptable, otherwise a user-facing error. */
    fun violation(scheme: String?, host: String?): String? {
        val s = scheme?.lowercase()
        return when {
            s == "https" -> null
            s == "http" -> if (host != null && isCleartextAllowed(host)) null
                else "$HTTPS_REQUIRED_MESSAGE (${host.orEmpty()})"
            else -> "Unsupported URL scheme. Use https://"
        }
    }

    /** Pure check of a full URL string (uses java.net.URI, no Android dependency). */
    fun violationForUrl(url: String): String? {
        val uri = runCatching { java.net.URI(url.trim()) }.getOrNull()
            ?: return "Invalid URL"
        return violation(uri.scheme, uri.host)
    }
}

/** OkHttp guard: refuses cleartext requests to hosts that fail [isCleartextAllowed]. */
class CleartextGuardInterceptor : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val url = chain.request().url
        UrlPolicy.violation(url.scheme, url.host)?.let { throw IOException(it) }
        return chain.proceed(chain.request())
    }
}
