package com.workbench.mobile.ui.screens

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.util.Log
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.workbench.mobile.UrlPolicy
import com.workbench.mobile.WebUiLogic
import com.workbench.mobile.ui.Indigo400
import com.workbench.mobile.ui.Indigo600
import com.workbench.mobile.ui.OnAccent
import com.workbench.mobile.ui.WbSpace
import com.workbench.mobile.ui.WbType
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import com.workbench.mobile.ui.LocalAppearance
import com.workbench.mobile.ui.Zinc100
import com.workbench.mobile.ui.Zinc400
import com.workbench.mobile.ui.Zinc800
import com.workbench.mobile.ui.Zinc950
import java.io.ByteArrayInputStream

/** Keeps the WebView's storage tied to one profile and token; wipes it when they change. */
object WebUiStorage {
    private const val PREFS = "workbench_webui"
    private const val KEY_OWNER = "owner"

    /** Call when the active profile or its token changes. Wipes only if storage belonged to someone else. */
    fun syncOwner(context: Context, profileId: String, token: String) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val next = WebUiLogic.ownerKey(profileId, token)
        val current = prefs.getString(KEY_OWNER, null)
        if (current == next) return
        // No recorded owner means the WebView was never opened: nothing to wipe, and no need to
        // start Chromium just to clear empty storage.
        if (current != null) wipeData()
        prefs.edit().putString(KEY_OWNER, next).apply()
    }

    /** Call when a profile is deleted. */
    fun wipe(context: Context) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (prefs.getString(KEY_OWNER, null) == null) return
        wipeData()
        prefs.edit().remove(KEY_OWNER).apply()
    }

    private fun wipeData() {
        runCatching {
            WebStorage.getInstance().deleteAllData()
            CookieManager.getInstance().removeAllCookies(null)
            CookieManager.getInstance().flush()
        }
    }
}

/**
 * Full-screen in-app view of the paired server's web UI. Signs in with the profile's token via a
 * document-start script, keeps only the server's origin inside, and sends every other link out.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun WebUiScreen(
    routeUrl: String,
    token: String,
    palette: com.workbench.mobile.WebPaletteRequest? = null,
    onClose: () -> Unit
) {
    val context = LocalContext.current
    val systemDark = isSystemInDarkTheme()
    val dark = LocalAppearance.current?.mode?.isDark(systemDark) ?: systemDark

    val startUrl = remember(routeUrl) { WebUiLogic.startUrl(routeUrl) }
    val origin = remember(routeUrl) { WebUiLogic.originOf(routeUrl) }
    val policyError = remember(routeUrl) {
        if (startUrl == null || origin == null) "Invalid server address"
        else UrlPolicy.violation(origin.scheme, origin.host)
    }

    var title by remember { mutableStateOf("Workbench") }
    var progress by remember { mutableIntStateOf(0) }
    var loadError by remember { mutableStateOf<String?>(null) }
    var webView by remember { mutableStateOf<WebView?>(null) }
    // The palette request the first load carried in its URL; later ones go in as an event.
    val firstPaletteNonce = remember { palette?.nonce }
    LaunchedEffect(palette?.nonce) {
        val p = palette ?: return@LaunchedEffect
        if (p.nonce != firstPaletteNonce) webView?.evaluateJavascript(WebUiLogic.openPaletteScript(p.view), null)
    }
    var pendingChooser by remember { mutableStateOf<ValueCallback<Array<Uri>>?>(null) }

    val chooserLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        pendingChooser?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data))
        pendingChooser = null
    }

    fun openExternally(url: String) {
        runCatching {
            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
    }

    BackHandler {
        val wv = webView
        if (wv != null && wv.canGoBack() && loadError == null) wv.goBack() else onClose()
    }

    DisposableEffect(Unit) {
        onDispose {
            pendingChooser?.onReceiveValue(null)
            pendingChooser = null
            webView?.apply {
                stopLoading()
                destroy()
            }
            webView = null
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Zinc950)
            // Sits on top of the main UI: swallow touches so nothing underneath reacts.
            .pointerInput(Unit) { awaitPointerEventScope { while (true) awaitPointerEvent() } }
            .statusBarsPadding()
            .navigationBarsPadding()
            .imePadding()
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().height(WbSpace.xxl).padding(horizontal = WbSpace.xs),
            verticalAlignment = Alignment.CenterVertically
        ) {
            IconButton(onClick = onClose) {
                Icon(Icons.Default.Close, contentDescription = "Close web UI", tint = Zinc100)
            }
            Text(
                text = title,
                color = Zinc100,
                fontSize = WbType.Heading,
                fontWeight = WbType.Strong,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).semantics { heading() }
            )
            IconButton(
                onClick = {
                    loadError = null
                    webView?.reload()
                },
                enabled = policyError == null
            ) {
                Icon(Icons.Default.Refresh, contentDescription = "Reload page", tint = Zinc400)
            }
        }
        Box(modifier = Modifier.fillMaxWidth().height(2.dp)) {
            if (progress in 1..99) {
                LinearProgressIndicator(
                    progress = { progress / 100f },
                    color = Indigo400,
                    trackColor = Zinc800,
                    modifier = Modifier.fillMaxSize()
                )
            }
        }

        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
            if (policyError != null || startUrl == null || origin == null) {
                WebUiMessage(policyError ?: "Invalid server address", onRetry = null)
                return@Box
            }
            AndroidView(
                modifier = Modifier.fillMaxSize(),
                factory = { ctx ->
                    WebView(ctx).apply {
                        // Without MATCH_PARENT the WebView sizes its viewport to the content, so the
                        // web UI's `html, body, #root { height: 100% }` collapses to 0 and the page is blank.
                        layoutParams = ViewGroup.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT
                        )
                        settings.javaScriptEnabled = true
                        settings.domStorageEnabled = true
                        settings.allowFileAccess = false
                        settings.allowContentAccess = false
                        settings.setSupportMultipleWindows(false)
                        setBackgroundColor(android.graphics.Color.TRANSPARENT)

                        webViewClient = object : WebViewClient() {
                            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                                val url = request.url.toString()
                                if (WebUiLogic.staysInWebView(url, origin)) return false
                                openExternally(url)
                                return true
                            }

                            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                                val u = request.url
                                if (u.scheme == "http" && UrlPolicy.violation(u.scheme, u.host) != null) {
                                    return WebResourceResponse(
                                        "text/plain", "utf-8", 403, "Blocked", emptyMap(),
                                        ByteArrayInputStream(ByteArray(0))
                                    )
                                }
                                return null
                            }

                            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                                loadError = null
                            }

                            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                                if (request.isForMainFrame) {
                                    loadError = "Server unreachable (${error.description})"
                                }
                            }
                        }

                        webChromeClient = object : WebChromeClient() {
                            override fun onConsoleMessage(message: ConsoleMessage): Boolean {
                                if (message.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                                    Log.w("WorkbenchWebUi", "${message.message()} (${message.sourceId()}:${message.lineNumber()})")
                                }
                                return true
                            }

                            override fun onProgressChanged(view: WebView, newProgress: Int) {
                                progress = newProgress
                            }

                            override fun onReceivedTitle(view: WebView, t: String?) {
                                if (!t.isNullOrBlank() && !t.startsWith("http")) title = t
                            }

                            override fun onShowFileChooser(
                                view: WebView,
                                callback: ValueCallback<Array<Uri>>,
                                params: FileChooserParams
                            ): Boolean {
                                pendingChooser?.onReceiveValue(null)
                                pendingChooser = callback
                                return runCatching { chooserLauncher.launch(params.createIntent()) }
                                    .fold(onSuccess = { true }, onFailure = {
                                        pendingChooser = null
                                        false
                                    })
                            }
                        }

                        val bootstrapped = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
                        if (bootstrapped) {
                            WebViewCompat.addDocumentStartJavaScript(
                                this,
                                WebUiLogic.bootstrapScript(token, dark),
                                setOf(origin.rule())
                            )
                            loadUrl(WebUiLogic.withPalette(startUrl, palette?.view))
                        } else {
                            loadUrl(WebUiLogic.withPalette(WebUiLogic.fallbackUrl(startUrl, token), palette?.view))
                        }
                        webView = this
                    }
                }
            )
            loadError?.let { msg ->
                WebUiMessage(msg, onRetry = {
                    loadError = null
                    webView?.reload()
                })
            }
        }
    }
}

@Composable
private fun WebUiMessage(message: String, onRetry: (() -> Unit)?) {
    Column(
        modifier = Modifier.fillMaxSize().background(Zinc950).padding(WbSpace.xl),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Icon(Icons.Default.CloudOff, contentDescription = null, tint = Zinc400)
        Text(
            message,
            color = Zinc100,
            fontSize = WbType.Body,
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(top = WbSpace.md, bottom = WbSpace.lg)
        )
        if (onRetry != null) {
            Button(
                onClick = onRetry,
                colors = ButtonDefaults.buttonColors(containerColor = Indigo600, contentColor = OnAccent)
            ) { Text("Retry") }
        }
    }
}
