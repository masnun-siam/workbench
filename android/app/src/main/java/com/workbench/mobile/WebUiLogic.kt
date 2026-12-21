package com.workbench.mobile

import kotlinx.serialization.json.JsonPrimitive
import java.net.URI
import java.security.MessageDigest

/**
 * Pure rules for the in-app web UI (the server's own Vite app in a WebView).
 * No Android dependency, so it is unit tested on the JVM.
 */
object WebUiLogic {
    /** localStorage key the web UI reads its bearer token from (web/src/api.ts). */
    const val TOKEN_KEY = "workbench_bearer_token"

    /** localStorage key the web UI reads its theme choice from (web/src/lib/theme.ts). */
    const val THEME_KEY = "wb.theme"

    /** A parsed `scheme://host[:port]`, with the port normalised to its effective value. */
    data class Origin(val scheme: String, val host: String, val port: Int) {
        /** The form `WebViewCompat.addDocumentStartJavaScript` expects: default ports left out. */
        fun rule(): String =
            if (port == defaultPort(scheme)) "$scheme://$host" else "$scheme://$host:$port"
    }

    private fun defaultPort(scheme: String) = if (scheme == "https") 443 else 80

    fun originOf(url: String): Origin? {
        val uri = runCatching { URI(url.trim()) }.getOrNull() ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        if (scheme != "http" && scheme != "https") return null
        val host = uri.host?.lowercase()?.takeIf { it.isNotEmpty() } ?: return null
        val port = if (uri.port == -1) defaultPort(scheme) else uri.port
        return Origin(scheme, host, port)
    }

    /** The web UI is served at the server root, whatever path the route URL carries. */
    fun startUrl(routeUrl: String): String? = originOf(routeUrl)?.let { it.rule() + "/" }

    /** Views of the web UI's command palette that `?palette=` and the open-palette event accept (web/src/App.tsx). */
    fun paletteView(view: String?): String? = view?.takeIf { it == "search" || it == "agent" }

    /** [url] with `palette=<view>` added, so the web UI opens its command palette on load. */
    fun withPalette(url: String, view: String?): String {
        val v = paletteView(view) ?: return url
        return url + (if ('?' in url) "&" else "?") + "palette=" + v
    }

    /** Opens the palette in an already loaded web UI. */
    fun openPaletteScript(view: String): String =
        "window.dispatchEvent(new CustomEvent('workbench:open-palette',{detail:${JsonPrimitive(paletteView(view) ?: "search")}}))"

    /** True when [url] may stay inside the WebView: same origin as the server and allowed by [UrlPolicy]. */
    fun staysInWebView(url: String, serverOrigin: Origin): Boolean {
        val o = originOf(url) ?: return false
        return o == serverOrigin && UrlPolicy.violation(o.scheme, o.host) == null
    }

    /** Script run before any page script: signs the web UI in and matches the app's theme. */
    fun bootstrapScript(token: String, dark: Boolean): String {
        val t = JsonPrimitive(token).toString()
        val theme = JsonPrimitive(if (dark) "dark" else "light").toString()
        return "try{localStorage.setItem(${JsonPrimitive(TOKEN_KEY)},$t);" +
            "localStorage.setItem(${JsonPrimitive(THEME_KEY)},$theme);}catch(e){}"
    }

    /** Fallback when document-start scripts are unsupported: the web UI moves `?token=` into storage itself. */
    fun fallbackUrl(startUrl: String, token: String): String =
        startUrl + "?token=" + java.net.URLEncoder.encode(token, "UTF-8")

    /** Identifies which profile and token the WebView's storage belongs to, without storing the token. */
    fun ownerKey(profileId: String, token: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest("$profileId\n$token".toByteArray())
        return digest.joinToString("") { "%02x".format(it) }
    }
}
