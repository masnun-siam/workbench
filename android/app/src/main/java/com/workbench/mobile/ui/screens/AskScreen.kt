package com.workbench.mobile.ui.screens

import com.workbench.mobile.ui.StatusPill
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.lazy.items
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import com.workbench.mobile.ui.useTwoPane
import com.workbench.mobile.ui.widthClassFor
import androidx.compose.material3.minimumInteractiveComponentSize
import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.PhotoCamera
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.TextButton
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.workbench.mobile.api.FrontdoorAttachment
import com.workbench.mobile.api.ProjectRecord
import com.workbench.mobile.audio.DictationManager
import com.workbench.mobile.audio.appendDictatedText
import com.workbench.mobile.ui.VoiceDictationBanner
import com.workbench.mobile.ui.VoiceDictationButton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.UUID
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Build
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import com.workbench.mobile.FrontdoorSession
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.workbench.mobile.api.ConfirmationRecord
import com.workbench.mobile.api.DisplayEvent
import com.workbench.mobile.api.RunEventRecord
import com.workbench.mobile.api.RunRecord
import com.workbench.mobile.api.WorkbenchApi
import com.workbench.mobile.api.buildDisplayEvents
import com.workbench.mobile.ui.Amber400
import com.workbench.mobile.ui.Emerald400
import com.workbench.mobile.ui.EmptyBox
import com.workbench.mobile.ui.ErrorBanner
import com.workbench.mobile.ui.FilterChipPill
import com.workbench.mobile.ui.Indigo400
import com.workbench.mobile.ui.Indigo500
import com.workbench.mobile.ui.Indigo600
import com.workbench.mobile.ui.MarkdownText
import com.workbench.mobile.ui.Rose400
import com.workbench.mobile.ui.WbCard
import com.workbench.mobile.ui.Zinc100
import com.workbench.mobile.ui.Zinc200
import com.workbench.mobile.ui.Zinc400
import com.workbench.mobile.ui.Zinc500
import com.workbench.mobile.ui.Zinc800
import com.workbench.mobile.ui.Zinc900
import com.workbench.mobile.ui.Zinc950
import com.workbench.mobile.ui.VoiceOutlinedTextField
import com.workbench.mobile.ui.wbTextFieldColors
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private sealed class AskItem {
    abstract val key: String
    data class Msg(override val key: String, val event: DisplayEvent) : AskItem()
    data class Tools(override val key: String, val tools: List<DisplayEvent>) : AskItem()
}

private fun groupAskEvents(events: List<DisplayEvent>): List<AskItem> {
    val out = mutableListOf<AskItem>()
    val pending = mutableListOf<DisplayEvent>()
    fun flush() {
        if (pending.isNotEmpty()) {
            out.add(AskItem.Tools("atg-${pending.first().id}", pending.toList()))
            pending.clear()
        }
    }
    for (ev in events) {
        if (ev.role == "Tool") pending.add(ev)
        else {
            flush()
            out.add(AskItem.Msg(ev.id, ev))
        }
    }
    flush()
    return out
}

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

@Composable
fun AskScreen(
    api: WorkbenchApi,
    onToast: (String) -> Unit,
    autoVoice: Boolean = false,
    onAutoVoiceConsumed: () -> Unit = {},
    onOpenRun: (String) -> Unit = {}
) {
    val scope = rememberCoroutineScope()
    var chats by remember { mutableStateOf<List<RunRecord>>(emptyList()) }
    var activeChatId by remember { mutableStateOf<String?>(null) }
    var activeChatStatus by remember { mutableStateOf("") }
    var events by remember { mutableStateOf<List<RunEventRecord>>(emptyList()) }
    var confirmations by remember { mutableStateOf<List<ConfirmationRecord>>(emptyList()) }
    var model by remember { mutableStateOf("auto") }
    var input by remember { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val context = LocalContext.current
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
        startFresh = true
        activeChatId = null
        activeChatStatus = ""
        events = emptyList()
        confirmations = emptyList()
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
                        activeChatStatus = list.first().status
                    } else if (activeChatId != null) {
                        list.firstOrNull { it.id == activeChatId }?.let { activeChatStatus = it.status }
                    }
                    error = null
                }
                .onFailure { error = it.message }
        }
    }

    LaunchedEffect(api.baseUrl) { loadChats() }

    // Leaving Ask or backgrounding the app counts as activity; returning after the idle
    // window starts a new chat.
    val lifecycleOwner = androidx.lifecycle.compose.LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val obs = androidx.lifecycle.LifecycleEventObserver { _, e ->
            when (e) {
                androidx.lifecycle.Lifecycle.Event.ON_STOP -> FrontdoorSession.markActivity(context)
                androidx.lifecycle.Lifecycle.Event.ON_START ->
                    if (FrontdoorSession.isIdle(FrontdoorSession.lastActivity(context)) && !sending) {
                        startFresh = true
                        activeChatId = null
                        activeChatStatus = ""
                        events = emptyList()
                        confirmations = emptyList()
                    }
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(obs)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(obs)
            FrontdoorSession.markActivity(context)
        }
    }

    LaunchedEffect(api.baseUrl, activeChatId) {
        val cid = activeChatId ?: return@LaunchedEffect
        var lastSeq: Long? = null
        while (true) {
            runCatching {
                val run = api.getRun(cid)
                activeChatStatus = run.status
                val fetched = api.getRunEvents(cid)
                val maxSeq = fetched.maxOfOrNull { it.seq }
                if (lastSeq != null && maxSeq != null && maxSeq > lastSeq!!) FrontdoorSession.markActivity(context)
                if (maxSeq != null) lastSeq = maxSeq
                events = fetched
                confirmations = api.mcpConfirmations(cid)
                error = null
            }.onFailure { error = it.message }
            delay(2500)
        }
    }

    val grouped = remember(events) {
        groupAskEvents(buildDisplayEvents(events, api.json, hideToolResults = true).takeLast(100))
    }
    val listState = rememberLazyListState()
    LaunchedEffect(grouped.size) {
        if (grouped.isNotEmpty()) {
            listState.animateScrollToItem(grouped.lastIndex)
        }
    }

    val isRunning = activeChatStatus in setOf("running", "queued")

    val twoPane = useTwoPane(widthClassFor(androidx.compose.ui.platform.LocalConfiguration.current.screenWidthDp))
    Row(modifier = Modifier.fillMaxSize()) {
    if (twoPane) {
        AskChatListPane(
            chats = chats,
            activeChatId = activeChatId,
            onNew = {
                startFresh = true
                activeChatId = null
                activeChatStatus = ""
                events = emptyList()
                confirmations = emptyList()
            },
            onRefresh = { loadChats() },
            onSelect = { chat ->
                activeChatId = chat.id
                activeChatStatus = chat.status
            },
            modifier = Modifier.width(300.dp).fillMaxHeight()
        )
        Box(modifier = Modifier.width(1.dp).fillMaxHeight().background(Zinc800))
    }
    Column(modifier = Modifier.weight(1f).fillMaxHeight()) {
        // Chat selector (compact/medium widths; expanded uses the list pane)
        if (!twoPane) Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 12.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            OutlinedButton(
                onClick = {
                    startFresh = true
                    activeChatId = null
                    activeChatStatus = ""
                    events = emptyList()
                    confirmations = emptyList()
                },
                shape = RoundedCornerShape(10.dp)
            ) {
                Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(14.dp))
                Spacer(modifier = Modifier.width(4.dp))
                Text("New", fontSize = 12.sp)
            }
            chats.take(8).forEach { chat ->
                FilterChipPill(
                    label = chat.title.ifBlank { "Chat" }.take(18),
                    selected = chat.id == activeChatId,
                    onClick = {
                        activeChatId = chat.id
                        activeChatStatus = chat.status
                    }
                )
            }
            IconButton(onClick = { loadChats() }) {
                Icon(Icons.Default.Refresh, contentDescription = "Refresh", tint = Zinc400, modifier = Modifier.size(18.dp))
            }
        }

        // Model selector
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 12.dp, vertical = 2.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            listOf("auto", "haiku", "sonnet", "opus").forEach { m ->
                FilterChipPill(m, model == m) { model = m }
            }
        }

        LazyColumn(
            state = listState,
            modifier = Modifier
                .weight(1f)
                .padding(horizontal = 14.dp, vertical = 6.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            if (error != null) item { ErrorBanner(error!!) }

            // Pending MCP Confirmations
            items(confirmations, key = { "conf-${it.token}" }) { conf ->
                WbCard(borderColor = Amber400.copy(alpha = 0.6f)) {
                    Text("Action Confirmation · ${conf.tool}", color = Amber400, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(conf.summary, color = Zinc100, fontSize = 12.sp)
                    Spacer(modifier = Modifier.height(8.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            onClick = {
                                scope.launch {
                                    runCatching { api.mcpApprove(conf.token) }
                                        .onSuccess { onToast("Approved") }
                                        .onFailure { onToast(it.message ?: "Failed") }
                                }
                            },
                            colors = ButtonDefaults.buttonColors(containerColor = Emerald400, contentColor = Zinc950)
                        ) { Text("Approve", fontSize = 12.sp, fontWeight = FontWeight.SemiBold) }
                        OutlinedButton(onClick = {
                            scope.launch {
                                runCatching { api.mcpDeny(conf.token) }
                                    .onSuccess { onToast("Denied") }
                                    .onFailure { onToast(it.message ?: "Failed") }
                            }
                        }) { Text("Deny", fontSize = 12.sp, color = Rose400) }
                    }
                }
            }

            if (activeChatId == null && grouped.isEmpty()) {
                item {
                    EmptyBox(
                        title = "Ask Workbench",
                        subtitle = "Chat with your Frontdoor AI across projects, issues, PRs, notes, Slack, and tasks."
                    )
                }
            } else {
                items(grouped, key = { it.key }) { item ->
                    when (item) {
                        is AskItem.Tools -> AskToolGroupCard(item.tools)
                        is AskItem.Msg -> AskMessageBubble(item.event)
                    }
                }
            }
        }

        // Chat actions: retry with Claude (hermes chats) and hand off to a run
        val activeChat = chats.firstOrNull { it.id == activeChatId }
        if (activeChatId != null) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                if (activeChat?.engine == "hermes") {
                    OutlinedButton(
                        enabled = !escalating && !isRunning,
                        onClick = {
                            val cid = activeChatId ?: return@OutlinedButton
                            escalating = true
                            scope.launch {
                                runCatching { api.frontdoorRetryWithClaude(cid, model) }
                                    .onSuccess { chat ->
                                        activeChatId = chat.id
                                        activeChatStatus = chat.status
                                        events = emptyList()
                                        loadChats()
                                        onToast("Retrying with Claude")
                                    }
                                    .onFailure { onToast(it.message ?: "Retry failed") }
                                escalating = false
                            }
                        },
                        shape = RoundedCornerShape(10.dp)
                    ) {
                        Icon(Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(14.dp))
                        Spacer(modifier = Modifier.width(4.dp))
                        Text(if (escalating) "Retrying…" else "Retry with Claude", fontSize = 12.sp)
                    }
                }
                OutlinedButton(
                    enabled = !isRunning && events.isNotEmpty(),
                    onClick = {
                        handoffExtra = ""
                        handoffProjectId = null
                        showHandoff = true
                        scope.launch {
                            runCatching { api.listProjects() }.onSuccess { handoffProjects = it }
                        }
                    },
                    shape = RoundedCornerShape(10.dp)
                ) {
                    Icon(Icons.Default.PlayArrow, contentDescription = null, modifier = Modifier.size(14.dp))
                    Spacer(modifier = Modifier.width(4.dp))
                    Text("Hand off to run", fontSize = 12.sp)
                }
            }
        }

        // Pending image attachments
        if (attachments.isNotEmpty() || uploading) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 12.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                attachments.forEach { att ->
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .background(Zinc800)
                            .padding(start = 8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(Icons.Default.Image, contentDescription = null, tint = Zinc400, modifier = Modifier.size(14.dp))
                        Spacer(modifier = Modifier.width(4.dp))
                        Text((att.name ?: att.id).take(22), color = Zinc200, fontSize = 11.sp, maxLines = 1)
                        IconButton(
                            onClick = { attachments = attachments.filterNot { it.id == att.id } },
                            modifier = Modifier.size(48.dp)
                        ) {
                            Icon(Icons.Default.Close, contentDescription = "Remove attachment", tint = Zinc400, modifier = Modifier.size(14.dp))
                        }
                    }
                }
                if (uploading) Text("Uploading…", color = Zinc400, fontSize = 11.sp)
            }
        }

        // Composer
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp)
        ) {
            IconButton(
                onClick = {
                    val has = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                        PackageManager.PERMISSION_GRANTED
                    if (has) launchCamera() else cameraPermLauncher.launch(Manifest.permission.CAMERA)
                },
                enabled = !uploading
            ) {
                Icon(Icons.Default.PhotoCamera, contentDescription = "Take photo", tint = Zinc400)
            }
            IconButton(onClick = { galleryLauncher.launch("image/*") }, enabled = !uploading) {
                Icon(Icons.Default.Image, contentDescription = "Attach image from gallery", tint = Zinc400)
            }
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                VoiceDictationBanner(sessionId = dictationSession)
                OutlinedTextField(
                    value = input,
                    onValueChange = { input = it },
                    placeholder = { Text("Ask anything…", fontSize = 13.sp) },
                    trailingIcon = {
                        VoiceDictationButton(sessionId = dictationSession, value = input, onValueChange = { input = it })
                    },
                    maxLines = 4,
                    shape = RoundedCornerShape(12.dp),
                    textStyle = MaterialTheme.typography.bodyMedium,
                    colors = wbTextFieldColors(),
                    modifier = Modifier.fillMaxWidth()
                )
            }
            if (activeChatId != null && isRunning) {
                IconButton(onClick = {
                    scope.launch {
                        runCatching { api.frontdoorCancel(activeChatId!!) }
                            .onSuccess { onToast("Stopped") }
                            .onFailure { onToast(it.message ?: "Stop failed") }
                    }
                }) {
                    Icon(Icons.Default.Stop, contentDescription = "Stop", tint = Rose400)
                }
            }
            IconButton(
                onClick = {
                    val msg = input.trim()
                    val atts = attachments
                    if ((msg.isEmpty() && atts.isEmpty()) || sending || uploading) return@IconButton
                    sending = true
                    input = ""
                    attachments = emptyList()
                    FrontdoorSession.markActivity(context)
                    scope.launch {
                        runCatching {
                            val cid = activeChatId
                            if (cid == null) {
                                val created = api.frontdoorCreateChat(msg, model, atts)
                                activeChatId = created.id
                                activeChatStatus = created.status
                                loadChats()
                            } else {
                                api.frontdoorSend(cid, msg, model, atts)
                                activeChatStatus = "running"
                            }
                        }.onFailure {
                            input = msg
                            attachments = atts
                            onToast(it.message ?: "Send failed")
                        }
                        sending = false
                    }
                },
                enabled = (input.isNotBlank() || attachments.isNotEmpty()) && !sending && !uploading
            ) {
                Icon(Icons.AutoMirrored.Filled.Send, contentDescription = "Send", tint = Indigo500)
            }
        }
    }
    }

    if (showHandoff) {
        AlertDialog(
            onDismissRequest = { if (!handoffLaunching) showHandoff = false },
            containerColor = Zinc900,
            titleContentColor = Zinc100,
            textContentColor = Zinc400,
            title = { Text("Hand off this chat to a run?", fontSize = 16.sp, fontWeight = FontWeight.SemiBold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Starts a Claude coding run seeded with this conversation.", fontSize = 12.sp)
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
                        placeholder = { Text("Optional extra instructions", fontSize = 12.sp) },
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
                    colors = ButtonDefaults.buttonColors(containerColor = Indigo500)
                ) { Text(if (handoffLaunching) "Starting…" else "Start run", fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
            },
            dismissButton = {
                TextButton(onClick = { showHandoff = false }, enabled = !handoffLaunching) { Text("Cancel", color = Zinc400) }
            }
        )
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
    Column(modifier = modifier) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            OutlinedButton(onClick = onNew, shape = RoundedCornerShape(10.dp)) {
                Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(14.dp))
                Spacer(modifier = Modifier.width(4.dp))
                Text("New chat", fontSize = 12.sp)
            }
            Spacer(modifier = Modifier.weight(1f))
            IconButton(onClick = onRefresh) {
                Icon(Icons.Default.Refresh, contentDescription = "Refresh chats", tint = Zinc400, modifier = Modifier.size(18.dp))
            }
        }
        LazyColumn(
            modifier = Modifier.weight(1f),
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            items(chats, key = { it.id }) { chat ->
                val selected = chat.id == activeChatId
                WbCard(
                    borderColor = if (selected) Indigo500 else Zinc800,
                    backgroundColor = if (selected) Indigo500.copy(alpha = 0.14f) else Zinc900,
                    onClick = { onSelect(chat) },
                    modifier = Modifier.semantics { this.selected = selected }
                ) {
                    Text(
                        chat.title.ifBlank { "Chat" },
                        color = Zinc100,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis
                    )
                    Spacer(modifier = Modifier.height(4.dp))
                    StatusPill(chat.status)
                }
            }
        }
    }
}

@Composable
private fun AskToolGroupCard(tools: List<DisplayEvent>) {
    var expanded by remember(tools.first().id) { mutableStateOf(false) }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(Zinc900.copy(alpha = 0.7f))
            .border(1.dp, Zinc800, RoundedCornerShape(10.dp))
            .minimumInteractiveComponentSize()
            .clickable { expanded = !expanded }
            .padding(horizontal = 10.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(5.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Icon(Icons.Default.Build, contentDescription = null, tint = Zinc500, modifier = Modifier.size(13.dp))
                Text(
                    text = if (tools.size == 1) "Used 1 tool" else "Used ${tools.size} tools",
                    color = Zinc400,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Medium
                )
            }
            Icon(
                if (expanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                contentDescription = if (expanded) "Collapse" else "Expand",
                tint = Zinc500,
                modifier = Modifier.size(16.dp)
            )
        }
        if (expanded) {
            tools.forEach { t ->
                Text(
                    text = t.text.take(400),
                    color = Zinc400,
                    fontSize = 11.sp,
                    fontFamily = FontFamily.Monospace,
                    lineHeight = 15.sp
                )
            }
        }
    }
}

@Composable
private fun AskMessageBubble(ev: DisplayEvent) {
    val isApprovedResult = ev.isUser && ev.text.startsWith("Approved and executed:")
    when {
        isApprovedResult -> {
            var showRaw by remember(ev.id) { mutableStateOf(false) }
            val parts = remember(ev.text) { ev.text.split("Result:", limit = 2) }
            val summary = parts.first().removePrefix("Approved and executed:").trim()
            val rawResult = parts.getOrNull(1)?.trim().orEmpty()
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(Emerald400.copy(alpha = 0.08f))
                    .border(1.dp, Emerald400.copy(alpha = 0.3f), RoundedCornerShape(10.dp))
                    .clickable(enabled = rawResult.isNotBlank()) { showRaw = !showRaw }
                    .padding(10.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    Icon(Icons.Default.CheckCircle, contentDescription = null, tint = Emerald400, modifier = Modifier.size(14.dp))
                    Text("Approved & executed", color = Emerald400, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                    if (rawResult.isNotBlank()) {
                        Spacer(modifier = Modifier.weight(1f))
                        Text(if (showRaw) "hide" else "result", color = Zinc500, fontSize = 10.sp)
                    }
                }
                Text(summary, color = Zinc200, fontSize = 12.sp)
                if (showRaw && rawResult.isNotBlank()) {
                    Text(
                        text = rawResult.take(1500),
                        color = Zinc400,
                        fontSize = 10.5.sp,
                        fontFamily = FontFamily.Monospace,
                        lineHeight = 15.sp
                    )
                }
            }
        }
        ev.isUser -> {
            Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
                Column(
                    modifier = Modifier
                        .widthIn(max = 310.dp)
                        .clip(RoundedCornerShape(topStart = 14.dp, topEnd = 14.dp, bottomStart = 14.dp, bottomEnd = 4.dp))
                        .background(Indigo600.copy(alpha = 0.25f))
                        .border(1.dp, Indigo500.copy(alpha = 0.45f), RoundedCornerShape(topStart = 14.dp, topEnd = 14.dp, bottomStart = 14.dp, bottomEnd = 4.dp))
                        .padding(horizontal = 12.dp, vertical = 9.dp)
                ) {
                    MarkdownText(markdown = ev.text.take(4000), color = Zinc100)
                }
            }
        }
        ev.isError -> {
            WbCard(borderColor = Rose400.copy(alpha = 0.55f)) {
                Text(ev.role, color = Rose400, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                Spacer(modifier = Modifier.height(4.dp))
                MarkdownText(markdown = ev.text.take(4000), color = Rose400)
            }
        }
        else -> {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 2.dp, vertical = 2.dp)
            ) {
                Text(
                    text = ev.role,
                    color = Indigo400,
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Bold
                )
                Spacer(modifier = Modifier.height(3.dp))
                MarkdownText(markdown = ev.text.take(4000), color = Zinc100)
            }
        }
    }
}
