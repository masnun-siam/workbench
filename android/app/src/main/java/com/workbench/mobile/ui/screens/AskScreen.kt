package com.workbench.mobile.ui.screens

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.ArrowUpward
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.EditNote
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.PhotoCamera
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material.icons.filled.Terminal
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.workbench.mobile.AskChatLogic
import com.workbench.mobile.AskChatLogic.Item
import com.workbench.mobile.FrontdoorSession
import com.workbench.mobile.api.ConfirmationRecord
import com.workbench.mobile.api.FrontdoorAttachment
import com.workbench.mobile.api.HermesStatusLite
import com.workbench.mobile.api.ProjectRecord
import com.workbench.mobile.api.RunEventRecord
import com.workbench.mobile.api.RunRecord
import com.workbench.mobile.api.RunStreaming
import com.workbench.mobile.api.WorkbenchApi
import com.workbench.mobile.api.streamRun
import com.workbench.mobile.audio.DictationManager
import com.workbench.mobile.audio.appendDictatedText
import com.workbench.mobile.ui.Amber400
import com.workbench.mobile.ui.Emerald400
import com.workbench.mobile.ui.FilterChipPill
import com.workbench.mobile.ui.Indigo400
import com.workbench.mobile.ui.Indigo500
import com.workbench.mobile.ui.LocalMarkdownLinkHandler
import com.workbench.mobile.ui.MarkdownText
import com.workbench.mobile.ui.OnAccent
import com.workbench.mobile.ui.Rose400
import com.workbench.mobile.ui.StatusPill
import com.workbench.mobile.ui.VoiceDictationBanner
import com.workbench.mobile.ui.VoiceDictationButton
import com.workbench.mobile.ui.Zinc100
import com.workbench.mobile.ui.Zinc200
import com.workbench.mobile.ui.Zinc400
import com.workbench.mobile.ui.Zinc500
import com.workbench.mobile.ui.Zinc700
import com.workbench.mobile.ui.Zinc800
import com.workbench.mobile.ui.Zinc850
import com.workbench.mobile.ui.Zinc900
import com.workbench.mobile.ui.Zinc950
import com.workbench.mobile.ui.useTwoPane
import com.workbench.mobile.ui.wbTextFieldColors
import com.workbench.mobile.ui.widthClassFor
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.UUID

/*
 * Ask: the front-door agent chat. Mirrors web FrontdoorChat (same event → item rules in
 * AskChatLogic), shaped like a phone chat app: a slim chat bar (history, engine, new chat),
 * answers as plain text with no bubble, the agent's work as a trail of steps on a rail, and
 * one composer capsule at the bottom. Live updates come from the run's SSE stream.
 */

private val ASK_SUPPORTED_IMAGE_TYPES = setOf("image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif")
private const val ASK_MAX_UPLOAD_BYTES = 8 * 1024 * 1024

/** Reads an image Uri, re-encoding to JPEG when the type is unsupported by the server or too large. */
private suspend fun readImageForUpload(context: Context, uri: Uri): Triple<ByteArray, String, String> =
    withContext(Dispatchers.IO) {
        val resolver = context.contentResolver
        val type = (resolver.getType(uri) ?: "image/jpeg").lowercase()
        val raw = resolver.openInputStream(uri)?.use { it.readBytes() } ?: error("Could not read image")
        val ext = when (type) { "image/png" -> "png"; "image/webp" -> "webp"; "image/gif" -> "gif"; else -> "jpg" }
        if (type in ASK_SUPPORTED_IMAGE_TYPES && raw.size <= ASK_MAX_UPLOAD_BYTES) {
            return@withContext Triple(raw, type, "photo-${System.currentTimeMillis()}.$ext")
        }
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(raw, 0, raw.size, bounds)
        var sample = 1
        while (bounds.outWidth / sample > 2400 || bounds.outHeight / sample > 2400) sample *= 2
        val bmp = BitmapFactory.decodeByteArray(raw, 0, raw.size, BitmapFactory.Options().apply { inSampleSize = sample })
            ?: error("Unsupported image format")
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.JPEG, 85, out)
        bmp.recycle()
        val bytes = out.toByteArray()
        if (bytes.size > ASK_MAX_UPLOAD_BYTES) error("Image exceeds 8 MB limit")
        Triple(bytes, "image/jpeg", "photo-${System.currentTimeMillis()}.jpg")
    }

private fun engineLabel(engine: String) = if (engine == "claude") "Claude" else "Hermes"

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AskScreen(
    api: WorkbenchApi,
    onToast: (String) -> Unit,
    autoVoice: Boolean = false,
    onAutoVoiceConsumed: () -> Unit = {},
    onOpenRun: (String) -> Unit = {}
) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var chats by remember { mutableStateOf<List<RunRecord>>(emptyList()) }
    var activeChatId by remember { mutableStateOf<String?>(null) }
    var activeRun by remember { mutableStateOf<RunRecord?>(null) }
    var events by remember { mutableStateOf<List<RunEventRecord>>(emptyList()) }
    var confirmations by remember { mutableStateOf<List<ConfirmationRecord>>(emptyList()) }
    var engine by remember { mutableStateOf(FrontdoorSession.engine(context)) }
    var model by remember { mutableStateOf(FrontdoorSession.model(context)) }
    var input by remember { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var reconnecting by remember { mutableStateOf(false) }
    val dictationSession = remember { UUID.randomUUID().toString() }
    // Opening Ask after 15 minutes of inactivity starts a new chat (same rule as web).
    var startFresh by remember {
        mutableStateOf(autoVoice || FrontdoorSession.isIdle(FrontdoorSession.lastActivity(context)))
    }
    var attachments by remember { mutableStateOf<List<FrontdoorAttachment>>(emptyList()) }
    var uploading by remember { mutableStateOf(false) }
    var cameraUri by remember { mutableStateOf<Uri?>(null) }
    var showHandoff by remember { mutableStateOf(false) }
    var handoffProjects by remember { mutableStateOf<List<ProjectRecord>>(emptyList()) }
    var handoffProjectId by remember { mutableStateOf<String?>(null) }
    var handoffExtra by remember { mutableStateOf("") }
    var handoffLaunching by remember { mutableStateOf(false) }
    var escalating by remember { mutableStateOf(false) }
    var showHistory by remember { mutableStateOf(false) }
    var showEngine by remember { mutableStateOf(false) }
    var hermesStatus by remember { mutableStateOf<HermesStatusLite?>(null) }
    var recipes by remember { mutableStateOf(AskChatLogic.BUILTIN_RECIPES) }
    var batchActing by remember { mutableStateOf(false) }
    var batchArmed by remember { mutableStateOf(false) }
    var actingToken by remember { mutableStateOf<String?>(null) }
    // Shown at once on send, until the server's user_message for it arrives.
    var pending by remember { mutableStateOf<Pair<String, Int>?>(null) }

    fun resetToNewChat() {
        startFresh = true
        activeChatId = null
        activeRun = null
        events = emptyList()
        confirmations = emptyList()
        error = null
        pending = null
    }

    fun uploadUri(uri: Uri) {
        uploading = true
        scope.launch {
            runCatching {
                val (bytes, type, name) = readImageForUpload(context, uri)
                api.frontdoorUploadAsset(bytes, type, name)
            }.onSuccess { attachments = attachments + it }
                .onFailure { onToast(it.message ?: "Image upload failed") }
            uploading = false
        }
    }

    val galleryLauncher = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) uploadUri(uri)
    }
    val cameraLauncher = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        val uri = cameraUri
        if (ok && uri != null) uploadUri(uri)
    }
    fun launchCamera() {
        runCatching {
            val dir = File(context.cacheDir, "frontdoor").apply { mkdirs() }
            val f = File.createTempFile("cam-", ".jpg", dir)
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", f)
            cameraUri = uri
            cameraLauncher.launch(uri)
        }.onFailure { onToast(it.message ?: "Camera unavailable") }
    }
    val cameraPermLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) launchCamera() else onToast("Camera permission is required")
    }
    fun startDictation() {
        DictationManager.start(dictationSession, api) { text -> input = appendDictatedText(input, text) }
    }
    val micPermLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) startDictation() else onToast("Microphone permission is required for voice dictation")
    }

    LaunchedEffect(autoVoice) {
        if (!autoVoice) return@LaunchedEffect
        resetToNewChat()
        onAutoVoiceConsumed()
        val hasPerm = ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
        if (hasPerm) startDictation() else micPermLauncher.launch(Manifest.permission.RECORD_AUDIO)
    }

    fun loadChats() {
        scope.launch {
            runCatching { api.frontdoorListChats() }
                .onSuccess { list ->
                    chats = list
                    if (activeChatId == null && list.isNotEmpty() && !startFresh) {
                        activeChatId = list.first().id
                        activeRun = list.first()
                    }
                }
                .onFailure { error = it.message }
        }
    }

    LaunchedEffect(api.baseUrl) {
        loadChats()
        runCatching { api.hermesSkills() }.onSuccess { list ->
            recipes = AskChatLogic.recipesWithSkills(list.map { it.name to it.description })
        }
    }

    // Leaving Ask or backgrounding the app counts as activity; returning after the idle
    // window starts a new chat.
    val lifecycleOwner = androidx.lifecycle.compose.LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val obs = androidx.lifecycle.LifecycleEventObserver { _, e ->
            when (e) {
                androidx.lifecycle.Lifecycle.Event.ON_STOP -> FrontdoorSession.markActivity(context)
                androidx.lifecycle.Lifecycle.Event.ON_START ->
                    if (FrontdoorSession.isIdle(FrontdoorSession.lastActivity(context)) && !sending) resetToNewChat()
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(obs)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(obs)
            FrontdoorSession.markActivity(context)
        }
    }

    // History once, then the live SSE stream (reconnects with backoff); tokens arrive as they stream.
    LaunchedEffect(api.baseUrl, activeChatId) {
        val cid = activeChatId ?: return@LaunchedEffect
        events = emptyList()
        runCatching { activeRun = api.getRun(cid) }
        runCatching { events = api.getRunEvents(cid) }.onFailure { error = it.message }
        var attempt = 0
        while (isActive) {
            runCatching {
                api.streamRun(cid) { item ->
                    attempt = 0
                    reconnecting = false
                    when (item.kind) {
                        "event" -> item.event?.let { ev ->
                            events = RunStreaming.mergeEvents(events, listOf(ev))
                            FrontdoorSession.markActivity(context)
                        }
                        "status" -> {
                            item.status?.let { s -> activeRun = activeRun?.copy(status = s) }
                            runCatching { activeRun = api.getRun(cid) }
                        }
                    }
                }
            }
            if (!isActive) break
            reconnecting = true
            // Catch up on anything missed while disconnected.
            runCatching { events = RunStreaming.mergeEvents(events, api.getRunEvents(cid)) }
            runCatching { activeRun = api.getRun(cid) }
            delay(RunStreaming.backoffMs(attempt++))
        }
    }

    // Confirmations are not on the run stream: poll them while a chat is open.
    LaunchedEffect(api.baseUrl, activeChatId) {
        val cid = activeChatId ?: run { confirmations = emptyList(); return@LaunchedEffect }
        while (isActive) {
            runCatching { confirmations = api.mcpConfirmations(cid) }
            delay(3000)
        }
    }

    val isRunning = activeRun?.status in setOf("running", "queued")
    val busy = isRunning || sending
    val effectiveEngine = if (activeChatId != null && activeRun != null) {
        FrontdoorSession.normalizeEngine(activeRun?.engine)
    } else engine

    LaunchedEffect(effectiveEngine, api.baseUrl) {
        hermesStatus = if (effectiveEngine == "hermes") runCatching { api.hermesStatus() }.getOrNull() else null
    }
    val hermesNeedsSetup = effectiveEngine == "hermes" && hermesStatus?.let { s ->
        !s.installed || s.providers.none { it.configured }
    } == true

    // A turn ended: refresh the chat list (titles, statuses).
    var wasBusy by remember { mutableStateOf(false) }
    LaunchedEffect(busy) {
        if (wasBusy && !busy) loadChats()
        wasBusy = busy
    }

    val built = remember(events) { AskChatLogic.buildItems(events, api.json) }
    val userCount = built.count { it is Item.User }
    LaunchedEffect(userCount) { pending?.let { (_, before) -> if (userCount > before) pending = null } }
    val items = pending?.takeIf { (_, before) -> userCount <= before }
        ?.let { (text, _) -> built + Item.User("pending", text) } ?: built
    val listState = rememberLazyListState()
    val contentTick = items.size * 100_000 + ((items.lastOrNull() as? Item.Assistant)?.text?.length ?: 0) +
        confirmations.size * 7 + (if (busy) 1 else 0)
    // Follow new content while the last items are on screen; reading further up stops following.
    // Index-based, so a growing answer or a new item doesn't count as "scrolled away".
    val following by remember {
        derivedStateOf {
            val info = listState.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull()?.index ?: return@derivedStateOf true
            last >= info.totalItemsCount - 3
        }
    }
    LaunchedEffect(contentTick) {
        val total = listState.layoutInfo.totalItemsCount
        if (total > 0 && (following || items.lastOrNull() is Item.User)) listState.scrollToItem(total - 1, Int.MAX_VALUE / 2)
    }

    fun send(override: String? = null) {
        val msg = (override ?: input).trim()
        val atts = if (override != null) emptyList() else attachments
        if ((msg.isEmpty() && atts.isEmpty()) || busy || uploading) return
        sending = true
        error = null
        if (override == null) {
            input = ""
            attachments = emptyList()
        }
        FrontdoorSession.markActivity(context)
        if (msg.isNotEmpty()) pending = msg to built.count { it is Item.User }
        scope.launch {
            runCatching {
                val cid = activeChatId
                if (cid == null) {
                    val created = api.frontdoorCreateChat(msg, model, atts, engine)
                    startFresh = false
                    activeRun = created
                    activeChatId = created.id
                    loadChats()
                } else {
                    api.frontdoorSend(cid, msg, model, atts)
                    activeRun = activeRun?.copy(status = "running")
                }
            }.onFailure {
                pending = null
                if (override == null) {
                    input = msg
                    attachments = atts
                }
                error = it.message ?: "Couldn't send. Check the connection and try again."
            }
            sending = false
        }
    }

    fun retryWithClaude(message: String? = null) {
        val cid = activeChatId ?: return
        if (escalating) return
        escalating = true
        scope.launch {
            runCatching { api.frontdoorRetryWithClaude(cid, model, message) }
                .onSuccess { chat ->
                    engine = "claude"
                    FrontdoorSession.setEngine(context, "claude")
                    activeRun = chat
                    activeChatId = chat.id
                    loadChats()
                }
                .onFailure { error = it.message ?: "Retry with Claude failed" }
            escalating = false
        }
    }

    fun decide(c: ConfirmationRecord, approve: Boolean) {
        actingToken = c.token
        scope.launch {
            runCatching { if (approve) api.mcpApprove(c.token) else api.mcpDeny(c.token) }
                .onSuccess {
                    confirmations = confirmations.filterNot { it.token == c.token }
                    onToast(if (approve) "Approved" else "Denied")
                }
                .onFailure { error = it.message ?: "Action failed" }
            actingToken = null
        }
    }

    fun decideAll(approve: Boolean) {
        if (confirmations.isEmpty() || batchActing) return
        val highRisk = confirmations.any { AskChatLogic.risk(it.riskLevel).confirmTwice }
        if (approve && highRisk && !batchArmed) { batchArmed = true; return }
        batchArmed = false
        batchActing = true
        val tokens = confirmations.map { it.token }
        scope.launch {
            runCatching { api.mcpBatchConfirm(tokens, approve) }
                .onSuccess {
                    confirmations = emptyList()
                    onToast(if (approve) "Approved ${tokens.size}" else "Denied ${tokens.size}")
                }
                .onFailure { error = it.message ?: "Batch action failed" }
            batchActing = false
        }
    }

    fun openHandoff() {
        handoffExtra = ""
        handoffProjectId = null
        showHandoff = true
        scope.launch { runCatching { api.listProjects() }.onSuccess { handoffProjects = it } }
    }

    val linkHandler = LocalMarkdownLinkHandler.current
    val uriHandler = LocalUriHandler.current
    fun openLink(href: String) {
        if (linkHandler?.invoke(href) == true) return
        val runId = Regex("[?&]run=([^&#]+)").find(href)?.groupValues?.get(1)
        if (href.startsWith("/") && runId != null) { onOpenRun(Uri.decode(runId)); return }
        if (href.startsWith("http://") || href.startsWith("https://")) {
            runCatching { uriHandler.openUri(href) }.onFailure { onToast("Can't open this link") }
        } else onToast("Open this in the web UI: $href")
    }

    val activeChat = chats.firstOrNull { it.id == activeChatId } ?: activeRun?.takeIf { it.id == activeChatId }
    val twoPane = useTwoPane(widthClassFor(LocalConfiguration.current.screenWidthDp))

    Row(modifier = Modifier.fillMaxSize().background(Zinc950)) {
        if (twoPane) {
            AskChatListPane(
                chats = chats,
                activeChatId = activeChatId,
                onNew = { resetToNewChat() },
                onRefresh = { loadChats() },
                onSelect = { chat -> startFresh = false; activeRun = chat; activeChatId = chat.id },
                modifier = Modifier.width(300.dp).fillMaxHeight()
            )
            Box(modifier = Modifier.width(1.dp).fillMaxHeight().background(Zinc800))
        }
        Column(modifier = Modifier.weight(1f).fillMaxHeight()) {
            AskChatBar(
                title = activeChat?.title?.takeIf { it.isNotBlank() } ?: if (activeChatId == null) "New chat" else "Chat",
                engine = effectiveEngine,
                model = model,
                showHistory = !twoPane,
                hasChat = activeChatId != null,
                canHandoff = activeChatId != null && !busy && items.isNotEmpty(),
                canEscalate = activeChatId != null && effectiveEngine == "hermes" && !busy && !escalating,
                onHistory = { loadChats(); showHistory = true },
                onEngine = { showEngine = true },
                onNew = { resetToNewChat() },
                onHandoff = { openHandoff() },
                onEscalate = { retryWithClaude() }
            )

            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                if (activeChatId == null && items.isEmpty()) {
                    AskEmptyState(
                        recipes = recipes,
                        hermesNeedsSetup = hermesNeedsSetup,
                        hermesInstalled = hermesStatus?.installed != false,
                        onUseClaude = { engine = "claude"; FrontdoorSession.setEngine(context, "claude") },
                        onPick = { input = it.prompt }
                    )
                } else {
                    LazyColumn(
                        state = listState,
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 16.dp),
                        verticalArrangement = Arrangement.spacedBy(14.dp)
                    ) {
                        if (hermesNeedsSetup) item(key = "setup") {
                            HermesSetupNotice(hermesStatus?.installed != false) {
                                engine = "claude"; FrontdoorSession.setEngine(context, "claude"); resetToNewChat()
                            }
                        }
                        itemsIndexed(items, key = { _, it -> it.key }) { idx, item ->
                            when (item) {
                                is Item.User -> UserMessage(item)
                                is Item.Assistant -> {
                                    val isLastAnswer = items.drop(idx + 1).none { it is Item.Assistant || it is Item.User }
                                    AssistantMessage(
                                        item = item,
                                        streaming = busy && isLastAnswer,
                                        busy = busy,
                                        canEscalate = effectiveEngine == "hermes" && !escalating,
                                        onLink = ::openLink,
                                        onRetry = { AskChatLogic.previousUserText(items, idx)?.let { send(it) } },
                                        onEscalate = { retryWithClaude(AskChatLogic.previousUserText(items, idx)) },
                                        onPrompt = { send(it) },
                                        onPrefill = { input = it }
                                    )
                                }
                                is Item.Tools -> WorkTrail(item.steps, live = busy && idx == items.lastIndex)
                                is Item.Status -> StatusLine(item.text)
                                is Item.Error -> ErrorTurn(
                                    text = item.text,
                                    canEscalate = effectiveEngine == "hermes" && activeChatId != null && !busy && !escalating,
                                    onEscalate = { retryWithClaude(AskChatLogic.previousUserText(items, idx)) }
                                )
                            }
                        }
                        if (busy && (items.lastOrNull() !is Item.Assistant)) item(key = "thinking") {
                            ThinkingLine(
                                label = (items.lastOrNull() as? Item.Tools)?.steps?.lastOrNull { !it.done }
                                    ?.let { "Running ${AskChatLogic.humanizeToolName(it.name).lowercase()}" }
                                    ?: if (reconnecting) "Reconnecting" else "Thinking"
                            )
                        }
                        if (confirmations.size >= 2) item(key = "batch") {
                            BatchApprovalBar(
                                count = confirmations.size,
                                armed = batchArmed,
                                acting = batchActing,
                                onApproveAll = { decideAll(true) },
                                onDenyAll = { decideAll(false) }
                            )
                        }
                        items(confirmations, key = { "conf-${it.token}" }) { c ->
                            ApprovalCard(
                                c = c,
                                json = api.json,
                                acting = actingToken == c.token || batchActing,
                                onDecide = { approve -> decide(c, approve) }
                            )
                        }
                    }
                }
            }

            error?.let { msg ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 4.dp)
                        .semantics { liveRegion = LiveRegionMode.Polite },
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Icon(Icons.Default.Warning, contentDescription = null, tint = Rose400, modifier = Modifier.size(14.dp))
                    Text(msg, color = Rose400, fontSize = 12.sp, modifier = Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis)
                    TextButton(onClick = { error = null }) { Text("Dismiss", fontSize = 12.sp, color = Zinc400) }
                }
            }

            AskComposer(
                input = input,
                onInput = { input = it },
                attachments = attachments,
                uploading = uploading,
                busy = busy,
                running = isRunning && activeChatId != null,
                dictationSession = dictationSession,
                recipes = recipes,
                placeholder = when {
                    isRunning -> "Agent is working…"
                    activeChatId == null -> "Ask ${engineLabel(effectiveEngine)} anything"
                    else -> "Reply"
                },
                onRemoveAttachment = { id -> attachments = attachments.filterNot { it.id == id } },
                onCamera = {
                    val has = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                        PackageManager.PERMISSION_GRANTED
                    if (has) launchCamera() else cameraPermLauncher.launch(Manifest.permission.CAMERA)
                },
                onGallery = { galleryLauncher.launch("image/*") },
                onSend = { send() },
                onStop = {
                    val cid = activeChatId ?: return@AskComposer
                    scope.launch {
                        runCatching { api.frontdoorCancel(cid) }
                            .onSuccess { runCatching { activeRun = api.getRun(cid) } }
                            .onFailure { error = it.message ?: "Stop failed" }
                    }
                }
            )
        }
    }

    if (showHistory) {
        ModalBottomSheet(
            onDismissRequest = { showHistory = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = false),
            containerColor = Zinc900
        ) {
            ChatHistoryList(
                chats = chats,
                activeChatId = activeChatId,
                onNew = { resetToNewChat(); showHistory = false },
                onSelect = { chat ->
                    startFresh = false
                    activeRun = chat
                    activeChatId = chat.id
                    showHistory = false
                }
            )
        }
    }

    if (showEngine) {
        ModalBottomSheet(
            onDismissRequest = { showEngine = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = Zinc900
        ) {
            EngineSheet(
                current = effectiveEngine,
                model = model,
                chatLocked = activeChatId != null,
                onPick = { e ->
                    val switching = e != effectiveEngine
                    engine = e
                    FrontdoorSession.setEngine(context, e)
                    if (switching && activeChatId != null) resetToNewChat()
                    if (e == "hermes") showEngine = false
                },
                onModel = { m -> model = m; FrontdoorSession.setModel(context, m) },
                onDone = { showEngine = false }
            )
        }
    }

    if (showHandoff) {
        AlertDialog(
            onDismissRequest = { if (!handoffLaunching) showHandoff = false },
            containerColor = Zinc900,
            titleContentColor = Zinc100,
            textContentColor = Zinc400,
            title = { Text("Hand off to a coding run?", fontSize = 16.sp, fontWeight = FontWeight.SemiBold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Starts a Claude coding run seeded with this conversation.", fontSize = 13.sp)
                    Row(
                        modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        FilterChipPill("Default workspace", handoffProjectId == null) { handoffProjectId = null }
                        handoffProjects.forEach { p ->
                            FilterChipPill(p.name.ifBlank { p.path.substringAfterLast('/') }, handoffProjectId == p.id) {
                                handoffProjectId = p.id
                            }
                        }
                    }
                    OutlinedTextField(
                        value = handoffExtra,
                        onValueChange = { handoffExtra = it },
                        placeholder = { Text("Extra instructions (optional)", fontSize = 13.sp) },
                        maxLines = 3,
                        colors = wbTextFieldColors(),
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            },
            confirmButton = {
                Button(
                    enabled = !handoffLaunching,
                    onClick = {
                        val cid = activeChatId ?: return@Button
                        handoffLaunching = true
                        scope.launch {
                            runCatching { api.frontdoorHandoff(cid, handoffProjectId, handoffExtra.trim()) }
                                .onSuccess { run ->
                                    showHandoff = false
                                    onToast("Run started")
                                    onOpenRun(run.id)
                                }
                                .onFailure { onToast(it.message ?: "Handoff failed") }
                            handoffLaunching = false
                        }
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = Indigo500, contentColor = OnAccent)
                ) { Text(if (handoffLaunching) "Starting…" else "Start run", fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
            },
            dismissButton = {
                TextButton(onClick = { showHandoff = false }, enabled = !handoffLaunching) { Text("Cancel", color = Zinc400) }
            }
        )
    }
}

// ---------------------------------------------------------------------------
// Chat bar
// ---------------------------------------------------------------------------

@Composable
private fun AskChatBar(
    title: String,
    engine: String,
    model: String,
    showHistory: Boolean,
    hasChat: Boolean,
    canHandoff: Boolean,
    canEscalate: Boolean,
    onHistory: () -> Unit,
    onEngine: () -> Unit,
    onNew: () -> Unit,
    onHandoff: () -> Unit,
    onEscalate: () -> Unit
) {
    var menu by remember { mutableStateOf(false) }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 52.dp)
            .padding(start = 6.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(
            modifier = Modifier
                .weight(1f)
                .clip(RoundedCornerShape(10.dp))
                .then(if (showHistory) Modifier.clickable(role = Role.Button, onClickLabel = "Show chats", onClick = onHistory) else Modifier)
                .padding(horizontal = 10.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                title,
                color = Zinc100,
                fontSize = 16.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false).semantics { heading() }
            )
            if (showHistory) {
                Icon(Icons.Default.ExpandMore, contentDescription = null, tint = Zinc500, modifier = Modifier.padding(start = 2.dp).size(18.dp))
            }
        }
        // Engine: the chat's own engine, or the one new chats start on.
        Row(
            modifier = Modifier
                .clip(CircleShape)
                .border(1.dp, Zinc800, CircleShape)
                .clickable(role = Role.Button, onClickLabel = "Change engine", onClick = onEngine)
                .minimumInteractiveComponentSize()
                .padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            Box(Modifier.size(7.dp).clip(CircleShape).background(if (engine == "claude") Amber400 else Emerald400))
            Text(
                if (engine == "claude" && model != "auto") "Claude ${model.replaceFirstChar { it.uppercase() }}" else engineLabel(engine),
                color = Zinc200,
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium
            )
        }
        IconButton(onClick = onNew, enabled = hasChat) {
            Icon(Icons.Default.EditNote, contentDescription = "New chat", tint = if (hasChat) Zinc200 else Zinc700)
        }
        if (hasChat) Box {
            IconButton(onClick = { menu = true }) {
                Icon(Icons.Default.MoreVert, contentDescription = "Chat options", tint = Zinc400)
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }, containerColor = Zinc850) {
                DropdownMenuItem(
                    text = { Text("Hand off to a coding run", color = Zinc100) },
                    leadingIcon = { Icon(Icons.Default.Terminal, null, tint = Zinc400) },
                    enabled = canHandoff,
                    onClick = { menu = false; onHandoff() }
                )
                if (engine == "hermes") DropdownMenuItem(
                    text = { Text("Continue with Claude", color = Zinc100) },
                    leadingIcon = { Icon(Icons.Default.AutoAwesome, null, tint = Amber400) },
                    enabled = canEscalate,
                    onClick = { menu = false; onEscalate() }
                )
            }
        }
    }
    Box(Modifier.fillMaxWidth().height(1.dp).background(Zinc800.copy(alpha = 0.6f)))
}

// ---------------------------------------------------------------------------
// Empty state
// ---------------------------------------------------------------------------

@Composable
private fun AskEmptyState(
    recipes: List<AskChatLogic.Recipe>,
    hermesNeedsSetup: Boolean,
    hermesInstalled: Boolean,
    onUseClaude: () -> Unit,
    onPick: (AskChatLogic.Recipe) -> Unit
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState(), reverseScrolling = true)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.Bottom
    ) {
        Spacer(Modifier.weight(1f))
        if (hermesNeedsSetup) {
            HermesSetupNotice(hermesInstalled, onUseClaude)
            Spacer(Modifier.height(20.dp))
        }
        Text(
            "What should we look at?",
            color = Zinc100,
            fontSize = 24.sp,
            lineHeight = 30.sp,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.semantics { heading() }
        )
        Spacer(Modifier.height(6.dp))
        Text(
            "Ask about projects, PRs, runs, notes and tasks, or have the agent act on them. Anything risky waits for your OK.",
            color = Zinc400,
            fontSize = 14.sp,
            lineHeight = 20.sp
        )
        Spacer(Modifier.height(16.dp))
        recipes.take(6).forEach { r ->
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .clickable(role = Role.Button, onClick = { onPick(r) })
                    .padding(horizontal = 4.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(Modifier.weight(1f)) {
                    Text(r.label, color = Zinc100, fontSize = 15.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(r.description, color = Zinc500, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                Icon(Icons.AutoMirrored.Filled.ArrowForward, contentDescription = null, tint = Zinc700, modifier = Modifier.size(16.dp))
            }
        }
        if (recipes.size > 6) {
            Text(
                "Type / in the box for ${recipes.size - 6} more",
                color = Zinc500,
                fontSize = 12.sp,
                modifier = Modifier.padding(start = 4.dp, top = 6.dp)
            )
        }
    }
}

@Composable
private fun HermesSetupNotice(installed: Boolean, onUseClaude: () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(Amber400.copy(alpha = 0.10f))
            .border(1.dp, Amber400.copy(alpha = 0.35f), RoundedCornerShape(14.dp))
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        Text(
            if (!installed) "Hermes isn't installed on the server" else "Hermes has no model provider key",
            color = Amber400, fontSize = 13.sp, fontWeight = FontWeight.SemiBold
        )
        Text(
            if (!installed) "Install Hermes Agent on the Workbench machine, or use Claude for this chat."
            else "Add an OpenRouter, Gemini, NVIDIA, Groq or Cerebras key in the web UI's Settings, or use Claude for this chat.",
            color = Zinc200, fontSize = 13.sp, lineHeight = 18.sp
        )
        Button(
            onClick = onUseClaude,
            colors = ButtonDefaults.buttonColors(containerColor = Amber400, contentColor = Zinc950),
            shape = RoundedCornerShape(10.dp)
        ) { Text("Use Claude", fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
    }
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

@Composable
private fun UserMessage(item: Item.User) {
    val approved = item.text.startsWith("Approved and executed:")
    if (approved) {
        val summary = item.text.removePrefix("Approved and executed:").substringBefore("Result:").trim()
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth()
        ) {
            Icon(Icons.Default.Check, contentDescription = null, tint = Emerald400, modifier = Modifier.size(16.dp))
            Text("Approved: $summary", color = Zinc400, fontSize = 13.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
        }
        return
    }
    Column(modifier = Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End) {
        Column(
            modifier = Modifier
                .widthIn(max = 320.dp)
                .clip(RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp, bottomStart = 20.dp, bottomEnd = 6.dp))
                .background(Indigo500)
                .padding(horizontal = 14.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            if (item.attachmentUrls.isNotEmpty()) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    Icon(Icons.Default.Image, contentDescription = null, tint = OnAccent.copy(alpha = 0.85f), modifier = Modifier.size(14.dp))
                    Text(
                        if (item.attachmentUrls.size == 1) "1 image" else "${item.attachmentUrls.size} images",
                        color = OnAccent.copy(alpha = 0.85f), fontSize = 12.sp
                    )
                }
            }
            if (item.text.isNotBlank()) Text(item.text, color = OnAccent, fontSize = 15.sp, lineHeight = 21.sp)
        }
    }
}

@Composable
private fun AssistantMessage(
    item: Item.Assistant,
    streaming: Boolean,
    busy: Boolean,
    canEscalate: Boolean,
    onLink: (String) -> Unit,
    onRetry: () -> Unit,
    onEscalate: () -> Unit,
    onPrompt: (String) -> Unit,
    onPrefill: (String) -> Unit
) {
    val json = remember { kotlinx.serialization.json.Json { ignoreUnknownKeys = true; isLenient = true } }
    val (clean, actions) = remember(item.text) { AskChatLogic.parseActions(item.text, json) }
    val clipboard = LocalClipboardManager.current
    var copied by remember(item.key) { mutableStateOf(false) }
    LaunchedEffect(copied) { if (copied) { delay(1500); copied = false } }

    Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (clean.isNotBlank()) MarkdownText(markdown = clean, color = Zinc100, fontSize = 15.sp, lineHeight = 23.sp)
        if (actions.isNotEmpty()) {
            Row(
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                actions.forEach { a ->
                    val primary = a.kind == "navigate"
                    Row(
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(if (primary) Indigo500.copy(alpha = 0.14f) else Zinc900)
                            .border(1.dp, if (primary) Indigo500.copy(alpha = 0.45f) else Zinc800, CircleShape)
                            .clickable(enabled = !(a.kind == "prompt" && busy), role = Role.Button) {
                                when (a.kind) {
                                    "navigate" -> a.href?.let(onLink)
                                    "prompt" -> a.prompt?.let(onPrompt)
                                    "prefill" -> a.prompt?.let(onPrefill)
                                }
                            }
                            .minimumInteractiveComponentSize()
                            .padding(horizontal = 14.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(a.label, color = if (primary) Indigo400 else Zinc200, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                    }
                }
            }
        }
        if (!streaming) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                SmallAction(if (copied) Icons.Default.Check else Icons.Default.ContentCopy, if (copied) "Copied" else "Copy") {
                    clipboard.setText(AnnotatedString(clean))
                    copied = true
                }
                SmallAction(Icons.Default.Refresh, "Retry", enabled = !busy, onClick = onRetry)
                if (canEscalate) SmallAction(Icons.Default.AutoAwesome, "Retry with Claude", enabled = !busy, onClick = onEscalate)
                item.modelBadge?.let { badge ->
                    Spacer(Modifier.weight(1f))
                    Text(
                        badge, color = Zinc500, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(start = 6.dp).semantics { contentDescription = "Answered by $badge" }
                    )
                }
            }
        }
    }
}

@Composable
private fun SmallAction(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, enabled: Boolean = true, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .clip(CircleShape)
            .clickable(enabled = enabled, role = Role.Button, onClickLabel = label, onClick = onClick)
            .minimumInteractiveComponentSize()
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center
    ) {
        Icon(icon, contentDescription = null, tint = if (enabled) Zinc500 else Zinc700, modifier = Modifier.size(17.dp))
    }
}

/**
 * The agent's work: one row per tool on a thin rail, each with its live state. Finished
 * trails fold to a one-line summary; a trail that is still running stays open.
 */
@Composable
private fun WorkTrail(steps: List<AskChatLogic.ToolStep>, live: Boolean) {
    val failed = steps.count { it.isError }
    var expanded by remember(steps.first().id ?: steps.first().name) { mutableStateOf(false) }
    val open = expanded || live
    val summary = when {
        live -> "Working"
        failed > 0 -> "${steps.size} ${if (steps.size == 1) "step" else "steps"}, $failed failed"
        else -> "${steps.size} ${if (steps.size == 1) "step" else "steps"}"
    }
    val preview = steps.map { AskChatLogic.humanizeToolName(it.name) }.distinct().joinToString(", ")
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(8.dp))
                .clickable(enabled = !live, role = Role.Button, onClickLabel = if (open) "Hide steps" else "Show steps") { expanded = !expanded }
                .minimumInteractiveComponentSize(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Icon(
                Icons.Default.ExpandMore, contentDescription = null, tint = Zinc500,
                modifier = Modifier.size(16.dp).rotate(if (open) 0f else -90f)
            )
            Text(summary, color = if (failed > 0) Rose400 else Zinc400, fontSize = 13.sp, fontWeight = FontWeight.Medium)
            if (!open) Text(preview, color = Zinc500, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        }
        AnimatedVisibility(visible = open, enter = expandVertically(), exit = shrinkVertically()) {
            Row(modifier = Modifier.fillMaxWidth().height(IntrinsicSize.Min).padding(start = 7.dp)) {
                Box(Modifier.width(2.dp).fillMaxHeight().background(Zinc800))
                Column(modifier = Modifier.padding(start = 12.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    steps.forEach { ToolStepRow(it) }
                }
            }
        }
    }
}

@Composable
private fun ToolStepRow(step: AskChatLogic.ToolStep) {
    var open by remember(step.id ?: step.name) { mutableStateOf(false) }
    Column {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(6.dp))
                .clickable(role = Role.Button, onClickLabel = if (open) "Hide details" else "Show details") { open = !open }
                .padding(vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            when {
                !step.done -> CircularProgressIndicator(modifier = Modifier.size(12.dp), strokeWidth = 1.5.dp, color = Indigo400)
                step.isError -> Icon(Icons.Default.Close, contentDescription = "Failed", tint = Rose400, modifier = Modifier.size(14.dp))
                else -> Icon(Icons.Default.Check, contentDescription = "Done", tint = Emerald400, modifier = Modifier.size(14.dp))
            }
            Text(AskChatLogic.humanizeToolName(step.name), color = Zinc200, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (step.isError) {
                Text(
                    step.result.orEmpty().lineSequence().firstOrNull { it.isNotBlank() }.orEmpty(),
                    color = Rose400, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f)
                )
            }
        }
        if (open) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.padding(bottom = 6.dp)) {
                CodeSnippet(step.input.take(1200))
                step.result?.let { r ->
                    CodeSnippet(
                        if (r.length > 3000) r.take(3000) + "\n… ${r.length - 3000} more characters" else r.ifBlank { "(no output)" },
                        color = if (step.isError) Rose400 else Zinc400
                    )
                }
            }
        }
    }
}

@Composable
private fun CodeSnippet(text: String, color: Color = Zinc400) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(max = 220.dp)
            .clip(RoundedCornerShape(8.dp))
            .background(Zinc900)
            .border(1.dp, Zinc800, RoundedCornerShape(8.dp))
            .verticalScroll(rememberScrollState())
            .padding(10.dp)
    ) {
        Text(text, color = color, fontSize = 11.sp, lineHeight = 15.sp, fontFamily = FontFamily.Monospace)
    }
}

@Composable
private fun StatusLine(text: String) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(Icons.Default.Refresh, contentDescription = null, tint = Amber400, modifier = Modifier.size(14.dp))
        Text(text, color = Zinc400, fontSize = 13.sp)
    }
}

@Composable
private fun ErrorTurn(text: String, canEscalate: Boolean, onEscalate: () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(Rose400.copy(alpha = 0.08f))
            .border(1.dp, Rose400.copy(alpha = 0.3f), RoundedCornerShape(14.dp))
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Icon(Icons.Default.Warning, contentDescription = null, tint = Rose400, modifier = Modifier.size(16.dp))
            Text(text.take(1500), color = Zinc200, fontSize = 13.sp, lineHeight = 19.sp)
        }
        if (canEscalate) {
            OutlinedButton(onClick = onEscalate, shape = RoundedCornerShape(10.dp)) {
                Icon(Icons.Default.AutoAwesome, contentDescription = null, tint = Amber400, modifier = Modifier.size(14.dp))
                Spacer(Modifier.width(6.dp))
                Text("Retry with Claude", fontSize = 13.sp, color = Zinc100)
            }
        }
    }
}

@Composable
private fun ThinkingLine(label: String) {
    val t = rememberInfiniteTransition(label = "thinking")
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite; contentDescription = label }
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            repeat(3) { i ->
                val a by t.animateFloat(
                    initialValue = 0.25f, targetValue = 1f,
                    animationSpec = infiniteRepeatable(tween(600, delayMillis = i * 180), RepeatMode.Reverse),
                    label = "dot$i"
                )
                Box(Modifier.size(6.dp).alpha(a).clip(CircleShape).background(Indigo400))
            }
        }
        Text(label, color = Zinc400, fontSize = 13.sp)
    }
}

// ---------------------------------------------------------------------------
// Approvals
// ---------------------------------------------------------------------------

@Composable
private fun BatchApprovalBar(count: Int, armed: Boolean, acting: Boolean, onApproveAll: () -> Unit, onDenyAll: () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(Amber400.copy(alpha = 0.10f))
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Text("$count actions are waiting for your OK", color = Amber400, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(
                onClick = onApproveAll, enabled = !acting,
                colors = ButtonDefaults.buttonColors(containerColor = if (armed) Rose400 else Emerald400, contentColor = Zinc950),
                shape = RoundedCornerShape(10.dp), modifier = Modifier.weight(1f)
            ) { Text(if (armed) "Tap again: includes high risk" else "Approve all", fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
            OutlinedButton(onClick = onDenyAll, enabled = !acting, shape = RoundedCornerShape(10.dp), modifier = Modifier.weight(1f)) {
                Text("Deny all", fontSize = 13.sp, color = Zinc100)
            }
        }
    }
}

@Composable
private fun ApprovalCard(c: ConfirmationRecord, json: kotlinx.serialization.json.Json, acting: Boolean, onDecide: (Boolean) -> Unit) {
    val risk = AskChatLogic.risk(c.riskLevel)
    var armed by remember(c.token) { mutableStateOf(false) }
    var showArgs by remember(c.token) { mutableStateOf(false) }
    val approveColor = when (risk.tone) {
        AskChatLogic.RiskTone.HIGH -> Rose400
        AskChatLogic.RiskTone.MEDIUM -> Amber400
        else -> Emerald400
    }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(Zinc900)
            .border(1.dp, Amber400.copy(alpha = 0.5f), RoundedCornerShape(16.dp))
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Icon(Icons.Default.Shield, contentDescription = null, tint = Amber400, modifier = Modifier.size(16.dp))
            Text("Needs your OK", color = Amber400, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            Text(AskChatLogic.humanizeToolName(c.tool), color = Zinc400, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Text(c.summary, color = Zinc100, fontSize = 15.sp, lineHeight = 21.sp)
        if (risk.level != null) Text("Risk ${risk.level}: ${risk.label}", color = approveColor, fontSize = 12.sp)
        if (c.args != null) {
            Text(
                if (showArgs) "Hide details" else "Show details",
                color = Zinc400, fontSize = 12.sp,
                modifier = Modifier.clip(RoundedCornerShape(6.dp)).clickable(role = Role.Button) { showArgs = !showArgs }.padding(vertical = 6.dp)
            )
            if (showArgs) CodeSnippet(remember(c.args) {
                runCatching { kotlinx.serialization.json.Json { prettyPrint = true }.encodeToString(kotlinx.serialization.json.JsonElement.serializer(), c.args) }
                    .getOrDefault(c.args.toString())
            })
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(
                onClick = { if (risk.confirmTwice && !armed) armed = true else onDecide(true) },
                enabled = !acting,
                colors = ButtonDefaults.buttonColors(containerColor = approveColor, contentColor = Zinc950),
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier.weight(1f)
            ) {
                if (acting) CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp, color = Zinc950)
                else Text(if (armed) "Tap again to approve" else "Approve", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
            }
            OutlinedButton(onClick = { onDecide(false) }, enabled = !acting, shape = RoundedCornerShape(10.dp), modifier = Modifier.weight(1f)) {
                Text("Deny", fontSize = 13.sp, color = Zinc100)
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Composer
// ---------------------------------------------------------------------------

@Composable
private fun AskComposer(
    input: String,
    onInput: (String) -> Unit,
    attachments: List<FrontdoorAttachment>,
    uploading: Boolean,
    busy: Boolean,
    running: Boolean,
    dictationSession: String,
    recipes: List<AskChatLogic.Recipe>,
    placeholder: String,
    onRemoveAttachment: (String) -> Unit,
    onCamera: () -> Unit,
    onGallery: () -> Unit,
    onSend: () -> Unit,
    onStop: () -> Unit
) {
    val slash = remember(input, recipes) { AskChatLogic.slashMatches(input, recipes) }
    var attachMenu by remember { mutableStateOf(false) }
    val canSend = (input.isNotBlank() || attachments.isNotEmpty()) && !busy && !uploading
    val latestInput by rememberUpdatedState(input)

    Column(modifier = Modifier.fillMaxWidth().padding(start = 10.dp, end = 10.dp, top = 4.dp, bottom = 10.dp)) {
        if (slash.isNotEmpty()) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 220.dp)
                    .padding(bottom = 6.dp)
                    .clip(RoundedCornerShape(16.dp))
                    .background(Zinc900)
                    .border(1.dp, Zinc800, RoundedCornerShape(16.dp))
                    .verticalScroll(rememberScrollState())
                    .padding(vertical = 4.dp)
            ) {
                slash.forEach { r ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable(role = Role.Button) { onInput(r.prompt) }
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(r.command, color = Indigo400, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                        Text(r.description, color = Zinc400, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
        VoiceDictationBanner(sessionId = dictationSession)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(26.dp))
                .background(Zinc900)
                .border(1.dp, Zinc800, RoundedCornerShape(26.dp))
        ) {
            if (attachments.isNotEmpty() || uploading) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState())
                        .padding(start = 10.dp, end = 10.dp, top = 10.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    attachments.forEach { att ->
                        Row(
                            modifier = Modifier.clip(RoundedCornerShape(10.dp)).background(Zinc800).padding(start = 10.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Icon(Icons.Default.Image, contentDescription = null, tint = Zinc400, modifier = Modifier.size(14.dp))
                            Spacer(Modifier.width(6.dp))
                            Text((att.name ?: "Image").take(22), color = Zinc200, fontSize = 12.sp, maxLines = 1)
                            IconButton(onClick = { onRemoveAttachment(att.id) }) {
                                Icon(Icons.Default.Close, contentDescription = "Remove ${att.name ?: "image"}", tint = Zinc400, modifier = Modifier.size(14.dp))
                            }
                        }
                    }
                    if (uploading) {
                        CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp, color = Zinc400)
                        Text("Uploading", color = Zinc400, fontSize = 12.sp)
                    }
                }
            }
            Box(modifier = Modifier.fillMaxWidth().padding(start = 18.dp, end = 18.dp, top = 14.dp, bottom = 4.dp)) {
                if (input.isEmpty()) Text(placeholder, color = Zinc500, fontSize = 16.sp)
                BasicTextField(
                    value = input,
                    onValueChange = onInput,
                    textStyle = TextStyle(color = Zinc100, fontSize = 16.sp, lineHeight = 22.sp),
                    cursorBrush = SolidColor(Indigo500),
                    maxLines = 8,
                    modifier = Modifier.fillMaxWidth().heightIn(min = 24.dp).semantics { contentDescription = "Message" }
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth().padding(start = 4.dp, end = 6.dp, bottom = 6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box {
                    IconButton(onClick = { attachMenu = true }, enabled = !uploading) {
                        Icon(Icons.Default.Add, contentDescription = "Add image", tint = Zinc400)
                    }
                    DropdownMenu(expanded = attachMenu, onDismissRequest = { attachMenu = false }, containerColor = Zinc850) {
                        DropdownMenuItem(
                            text = { Text("Take photo", color = Zinc100) },
                            leadingIcon = { Icon(Icons.Default.PhotoCamera, null, tint = Zinc400) },
                            onClick = { attachMenu = false; onCamera() }
                        )
                        DropdownMenuItem(
                            text = { Text("Choose image", color = Zinc100) },
                            leadingIcon = { Icon(Icons.Default.Image, null, tint = Zinc400) },
                            onClick = { attachMenu = false; onGallery() }
                        )
                    }
                }
                VoiceDictationButton(sessionId = dictationSession, value = latestInput, onValueChange = onInput)
                Spacer(Modifier.weight(1f))
                if (running) {
                    Box(
                        modifier = Modifier
                            .size(40.dp)
                            .clip(CircleShape)
                            .background(Zinc100)
                            .clickable(role = Role.Button, onClickLabel = "Stop", onClick = onStop)
                            .semantics { contentDescription = "Stop" },
                        contentAlignment = Alignment.Center
                    ) { Icon(Icons.Default.Stop, contentDescription = null, tint = Zinc950, modifier = Modifier.size(18.dp)) }
                } else {
                    Box(
                        modifier = Modifier
                            .size(40.dp)
                            .clip(CircleShape)
                            .background(if (canSend) Indigo500 else Zinc800)
                            .clickable(enabled = canSend, role = Role.Button, onClickLabel = "Send", onClick = onSend)
                            .semantics { contentDescription = "Send" },
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(Icons.Default.ArrowUpward, contentDescription = null, tint = if (canSend) OnAccent else Zinc500, modifier = Modifier.size(20.dp))
                    }
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Sheets and tablet pane
// ---------------------------------------------------------------------------

@Composable
private fun ChatHistoryList(
    chats: List<RunRecord>,
    activeChatId: String?,
    onNew: () -> Unit,
    onSelect: (RunRecord) -> Unit,
    modifier: Modifier = Modifier.fillMaxWidth().heightIn(max = 560.dp)
) {
    LazyColumn(
        modifier = modifier,
        contentPadding = PaddingValues(start = 8.dp, end = 8.dp, bottom = 24.dp)
    ) {
        item {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .clickable(role = Role.Button, onClick = onNew)
                    .padding(horizontal = 12.dp, vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                Icon(Icons.Default.EditNote, contentDescription = null, tint = Indigo400)
                Text("New chat", color = Zinc100, fontSize = 15.sp, fontWeight = FontWeight.Medium)
            }
        }
        if (chats.isEmpty()) item {
            Text("No chats yet. Your conversations with the agent show up here.", color = Zinc500, fontSize = 13.sp, modifier = Modifier.padding(12.dp))
        }
        items(chats, key = { it.id }) { chat -> ChatRow(chat, chat.id == activeChatId) { onSelect(chat) } }
    }
}

@Composable
private fun ChatRow(chat: RunRecord, selected: Boolean, onClick: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .background(if (selected) Zinc800.copy(alpha = 0.7f) else Color.Transparent)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { this.selected = selected }
            .padding(horizontal = 12.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp)
    ) {
        Column(Modifier.weight(1f)) {
            Text(chat.title.ifBlank { "Untitled chat" }, color = Zinc100, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(engineLabel(FrontdoorSession.normalizeEngine(chat.engine)), color = Zinc500, fontSize = 12.sp)
        }
        if (chat.status in setOf("running", "queued", "waiting_for_input", "failed")) StatusPill(chat.status)
    }
}

@Composable
private fun EngineSheet(
    current: String,
    model: String,
    chatLocked: Boolean,
    onPick: (String) -> Unit,
    onModel: (String) -> Unit,
    onDone: () -> Unit
) {
    Column(modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 28.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text("Who answers", color = Zinc100, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.semantics { heading() })
        if (chatLocked) Text("A chat keeps its engine. Picking the other one starts a new chat.", color = Zinc400, fontSize = 13.sp)
        Spacer(Modifier.height(4.dp))
        EngineOption("Hermes", "Free models, picked for speed. Good for everyday questions.", Emerald400, current == "hermes") { onPick("hermes") }
        EngineOption("Claude", "Stronger reasoning for harder asks. Uses your Claude plan.", Amber400, current == "claude") { onPick("claude") }
        if (current == "claude") {
            Spacer(Modifier.height(6.dp))
            Text("Claude model", color = Zinc400, fontSize = 13.sp)
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.horizontalScroll(rememberScrollState())) {
                listOf("auto" to "Auto", "haiku" to "Haiku", "sonnet" to "Sonnet", "opus" to "Opus").forEach { (v, l) ->
                    FilterChipPill(l, model == v) { onModel(v) }
                }
            }
            Text("Auto picks a model for each message.", color = Zinc500, fontSize = 12.sp)
            Spacer(Modifier.height(4.dp))
            Button(
                onClick = onDone,
                colors = ButtonDefaults.buttonColors(containerColor = Indigo500, contentColor = OnAccent),
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.fillMaxWidth()
            ) { Text("Done", fontWeight = FontWeight.SemiBold) }
        }
    }
}

@Composable
private fun EngineOption(name: String, blurb: String, dot: Color, selected: Boolean, onClick: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(if (selected) Zinc800.copy(alpha = 0.7f) else Color.Transparent)
            .border(1.dp, if (selected) Zinc700 else Zinc800, RoundedCornerShape(14.dp))
            .clickable(role = Role.RadioButton, onClick = onClick)
            .semantics { this.selected = selected }
            .padding(14.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Box(Modifier.size(10.dp).clip(CircleShape).background(dot))
        Column(Modifier.weight(1f)) {
            Text(name, color = Zinc100, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
            Text(blurb, color = Zinc400, fontSize = 13.sp, lineHeight = 18.sp)
        }
        if (selected) Icon(Icons.Default.Check, contentDescription = null, tint = Indigo400, modifier = Modifier.size(18.dp))
    }
}

@Composable
private fun AskChatListPane(
    chats: List<RunRecord>,
    activeChatId: String?,
    onNew: () -> Unit,
    onRefresh: () -> Unit,
    onSelect: (RunRecord) -> Unit,
    modifier: Modifier = Modifier
) {
    Column(modifier = modifier.background(Zinc950)) {
        Row(
            modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(start = 16.dp, end = 4.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text("Chats", color = Zinc100, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f).semantics { heading() })
            IconButton(onClick = onRefresh) { Icon(Icons.Default.Refresh, contentDescription = "Refresh chats", tint = Zinc400, modifier = Modifier.size(18.dp)) }
        }
        ChatHistoryList(chats, activeChatId, onNew, onSelect, Modifier.fillMaxWidth().weight(1f))
    }
}
