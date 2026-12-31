package com.workbench.mobile.ui.screens

import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Save
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.ui.text.input.PasswordVisualTransformation
import com.workbench.mobile.api.DictationSettings
import com.workbench.mobile.api.DictationStatusResponse
import com.workbench.mobile.ui.VoiceOutlinedTextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.workbench.mobile.api.JevUsage
import com.workbench.mobile.api.MakeJob
import com.workbench.mobile.api.MakeSource
import com.workbench.mobile.api.MakeTarget
import com.workbench.mobile.api.NoteEntry
import com.workbench.mobile.api.ProjectRecord
import com.workbench.mobile.api.SkillInfo
import com.workbench.mobile.api.SkillSummary
import com.workbench.mobile.api.SlackSearchResult
import com.workbench.mobile.api.SlackSendLog
import com.workbench.mobile.api.SlackTemplate
import com.workbench.mobile.api.VibexpScope
import com.workbench.mobile.api.VibexpStatus
import com.workbench.mobile.api.WorkbenchApi
import com.workbench.mobile.api.AgentInfo
import com.workbench.mobile.api.WorkbenchSettings
import com.workbench.mobile.ui.WbType
import com.workbench.mobile.ui.WbSpace
import com.workbench.mobile.ui.WbRadius
import com.workbench.mobile.ui.wbTapTarget
import com.workbench.mobile.ui.Amber400
import com.workbench.mobile.ui.Emerald400
import com.workbench.mobile.ui.EmptyBox
import com.workbench.mobile.ui.ErrorBanner
import com.workbench.mobile.ui.FilterChipPill
import com.workbench.mobile.ui.Indigo400
import com.workbench.mobile.ui.Indigo500
import com.workbench.mobile.ui.LoadingBox
import com.workbench.mobile.ui.MarkdownText
import com.workbench.mobile.ui.MonoBlock
import com.workbench.mobile.ui.Rose400
import com.workbench.mobile.ui.SectionLabel
import com.workbench.mobile.ui.StatusPill
import com.workbench.mobile.ui.WbCard
import com.workbench.mobile.ui.Zinc100
import com.workbench.mobile.ui.Zinc200
import com.workbench.mobile.ui.Zinc400
import com.workbench.mobile.ui.Zinc500
import com.workbench.mobile.ui.Zinc800
import com.workbench.mobile.ui.Zinc900
import com.workbench.mobile.ui.Zinc950
import com.workbench.mobile.ui.wbTextFieldColors
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

// ---- Notes & Meetings ----

@Composable
fun NotesMeetingsScreen(
    api: WorkbenchApi,
    selectedProjectId: String?,
    onToast: (String) -> Unit,
    initialOpenPath: String? = null,
    onConsumeInitialPath: () -> Unit = {}
) {
    val scope = rememberCoroutineScope()
    var source by remember { mutableStateOf("obsidian") }
    var search by remember { mutableStateOf("") }
    var entries by remember { mutableStateOf<List<NoteEntry>>(emptyList()) }
    var openPath by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(initialOpenPath) {
        if (initialOpenPath != null) {
            openPath = initialOpenPath
            onConsumeInitialPath()
        }
    }
    var content by remember { mutableStateOf("") }
    var loadingFile by remember { mutableStateOf(false) }
    var fileError by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(true) }
    var listError by remember { mutableStateOf<String?>(null) }
    var reloadTick by remember { mutableStateOf(0) }

    LaunchedEffect(api.baseUrl, source, search, selectedProjectId, reloadTick) {
        if (search.isNotBlank()) delay(250)
        loading = true
        runCatching {
            if (source == "meetings") api.listMeetings(search.ifBlank { null })
            else api.listNotesTree(source, selectedProjectId, search.ifBlank { null })
        }
            .onSuccess { entries = it; listError = null }
            .onFailure { listError = it.message }
        loading = false
    }

    if (openPath != null) {
        BackHandler { openPath = null }
        var editMode by remember(openPath) { mutableStateOf(false) }
        LaunchedEffect(api.baseUrl, openPath) {
            loadingFile = true
            fileError = null
            content = ""
            runCatching { api.readNoteFile(openPath!!).content }
                .onSuccess { content = it }
                .onFailure { fileError = it.message ?: "Failed to read file" }
            loadingFile = false
        }
        Column(modifier = Modifier.fillMaxSize()) {
            Row(modifier = Modifier.fillMaxWidth().padding(WbSpace.sm), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = { openPath = null }) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = Zinc100)
                }
                Text(openPath!!.substringAfterLast('/'), color = Zinc100, fontSize = WbType.Body, fontWeight = WbType.Strong, modifier = Modifier.weight(1f).semantics { heading() }, maxLines = 1, overflow = TextOverflow.Ellipsis)
                IconButton(
                    onClick = { editMode = !editMode },
                    enabled = !loadingFile && fileError == null
                ) {
                    Icon(
                        if (editMode) Icons.Default.Visibility else Icons.Default.Edit,
                        contentDescription = if (editMode) "Preview" else "Edit",
                        tint = Zinc100
                    )
                }
                if (editMode) {
                    IconButton(
                        onClick = {
                            scope.launch {
                                runCatching { api.writeNoteFile(openPath!!, content) }
                                    .onSuccess { onToast("Note saved") }
                                    .onFailure { onToast(it.message ?: "Save failed") }
                            }
                        },
                        enabled = !loadingFile && fileError == null
                    ) {
                        Icon(Icons.Default.Save, contentDescription = "Save", tint = Indigo500)
                    }
                }
            }
            when {
                loadingFile -> LoadingBox("Opening note…")
                fileError != null -> Box(modifier = Modifier.padding(WbSpace.lg)) { ErrorBanner(fileError!!, onRetry = { val p = openPath; openPath = null; openPath = p }) }
                editMode -> VoiceOutlinedTextField(
                    value = content,
                    onValueChange = { content = it },
                    modifier = Modifier.weight(1f).fillMaxWidth().padding(horizontal = WbSpace.md, vertical = WbSpace.sm)
                )
                else -> Column(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .verticalScroll(rememberScrollState())
                        .padding(horizontal = WbSpace.lg, vertical = WbSpace.sm)
                ) {
                    MarkdownText(markdown = content.ifBlank { "_Empty note_" })
                    Spacer(modifier = Modifier.height(WbSpace.xl))
                }
            }
        }
        return
    }

    Column(modifier = Modifier.fillMaxSize().padding(horizontal = WbSpace.lg)) {
        Row(modifier = Modifier.padding(vertical = WbSpace.sm), horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
            FilterChipPill("Obsidian", source == "obsidian") { source = "obsidian" }
            FilterChipPill("Meetings", source == "meetings") { source = "meetings" }
            FilterChipPill("Project docs", source == "project") { source = "project" }
        }
        OutlinedTextField(
            value = search,
            onValueChange = { search = it },
            placeholder = { Text("Search notes…", fontSize = WbType.Body) },
            singleLine = true,
            colors = wbTextFieldColors(),
            modifier = Modifier.fillMaxWidth()
        )
        Spacer(modifier = Modifier.height(WbSpace.sm))
        LazyColumn(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
            if (listError != null) item { ErrorBanner(listError!!, onRetry = { reloadTick++ }) }
            if (loading) item { LoadingBox("Loading notes…") }
            else if (entries.isEmpty()) item {
                EmptyBox(
                    if (search.isBlank()) "No notes yet" else "No notes match",
                    if (search.isBlank()) "Notes and meeting summaries from this source appear here." else "Try a different search term.",
                    icon = Icons.Default.Search,
                    actionLabel = if (search.isBlank()) "Refresh" else "Clear search",
                    onAction = { if (search.isBlank()) reloadTick++ else search = "" }
                )
            }
            else {
                items(entries.take(80), key = { it.path }) { entry ->
                    WbCard(onClick = { openPath = entry.path }) {
                        Text(entry.meetingTitle ?: entry.name, color = Zinc100, fontSize = WbType.Body, fontWeight = WbType.Strong)
                        Text(entry.relPath.ifBlank { entry.folder }, color = Zinc400, fontSize = WbType.Caption, fontFamily = FontFamily.Monospace)
                        if (entry.preview.isNotBlank()) {
                            Spacer(modifier = Modifier.height(WbSpace.xs))
                            val cleanPreview = remember(entry.preview) {
                                entry.preview
                                    .replace(Regex("\\|[-: ]+\\|[-|: ]*"), " ")
                                    .replace(Regex("[*_`#]+"), "")
                                    .replace(Regex("\\s+"), " ")
                                    .trim()
                            }
                            Text(cleanPreview, color = Zinc400, fontSize = WbType.Caption, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }
        }
    }
}

// ---- Slack ----

@Composable
fun SlackScreen(
    api: WorkbenchApi,
    onToast: (String) -> Unit
) {
    val scope = rememberCoroutineScope()
    var directory by remember { mutableStateOf<List<SlackSearchResult>>(emptyList()) }
    var templates by remember { mutableStateOf<List<SlackTemplate>>(emptyList()) }
    var history by remember { mutableStateOf<List<SlackSendLog>>(emptyList()) }
    var recipientQuery by remember { mutableStateOf("") }
    var selectedRecipient by remember { mutableStateOf<SlackSearchResult?>(null) }
    var selectedTemplateId by remember { mutableStateOf<String?>(null) }
    var body by remember { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var showAllTemplates by remember { mutableStateOf(false) }
    var dismissingId by remember { mutableStateOf<String?>(null) }

    val visibleTemplates = remember(templates) {
        templates.filter { it.suggestion?.visible != false }
    }
    val hiddenTemplateCount = templates.size - visibleTemplates.size
    val displayedTemplates = if (showAllTemplates) templates else visibleTemplates

    fun load() {
        scope.launch {
            runCatching { directory = api.slackDirectory().items }
            runCatching { templates = api.listSlackTemplates() }
            runCatching { history = api.slackHistory() }
        }
    }

    LaunchedEffect(api.baseUrl) { load() }

    val matchingRecipients = remember(directory, recipientQuery) {
        if (recipientQuery.isBlank()) directory.take(12)
        else directory.filter { it.label.contains(recipientQuery, ignoreCase = true) }.take(12)
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize().padding(horizontal = WbSpace.lg),
        verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
    ) {
        item { Spacer(modifier = Modifier.height(WbSpace.xs)) }
        item {
            SectionLabel("Send Slack message")
            WbCard {
                OutlinedTextField(
                    value = recipientQuery,
                    onValueChange = { recipientQuery = it },
                    placeholder = { Text("Filter channel or person…", fontSize = WbType.Caption) },
                    singleLine = true,
                    colors = wbTextFieldColors(),
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(modifier = Modifier.height(WbSpace.sm))
                Row(
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                ) {
                    matchingRecipients.forEach { rec ->
                        FilterChipPill(rec.label, selectedRecipient?.id == rec.id) {
                            selectedRecipient = rec
                            selectedTemplateId = null
                        }
                    }
                }
                Spacer(modifier = Modifier.height(WbSpace.sm))
                VoiceOutlinedTextField(
                    value = body,
                    onValueChange = { body = it },
                    placeholder = { Text("Message text…", fontSize = WbType.Body) },
                    minLines = 3,
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(modifier = Modifier.height(WbSpace.sm))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        text = selectedRecipient?.let { "To: ${it.label}" } ?: "Select a channel or person",
                        color = if (selectedRecipient != null) Indigo400 else Zinc500,
                        fontSize = WbType.Caption,
                        fontWeight = WbType.Regular,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f)
                    )
                    Spacer(modifier = Modifier.width(WbSpace.sm))
                    Button(
                        onClick = {
                            val rec = selectedRecipient ?: return@Button
                            if (body.isBlank() || sending) return@Button
                            sending = true
                            scope.launch {
                                runCatching { api.sendSlack(rec.id, rec.label, body.trim(), selectedTemplateId) }
                                    .onSuccess {
                                        body = ""
                                        selectedTemplateId = null
                                        onToast("Sent to ${rec.label}")
                                        load()
                                    }
                                    .onFailure { onToast(it.message ?: "Send failed") }
                                sending = false
                            }
                        },
                        enabled = selectedRecipient != null && body.isNotBlank() && !sending,
                        colors = ButtonDefaults.buttonColors(containerColor = Indigo500)
                    ) {
                        Icon(Icons.AutoMirrored.Filled.Send, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(modifier = Modifier.width(WbSpace.sm))
                        Text(if (sending) "Sending…" else "Send", fontSize = WbType.Body)
                    }
                }
            }
        }

        if (templates.isNotEmpty()) {
            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    SectionLabel(
                        if (hiddenTemplateCount > 0 && !showAllTemplates)
                            "Templates (${visibleTemplates.size} suggested)"
                        else
                            "Templates"
                    )
                    if (hiddenTemplateCount > 0) {
                        TextButton(onClick = { showAllTemplates = !showAllTemplates }) {
                            Text(
                                if (showAllTemplates) "Suggested only" else "Show all (${templates.size})",
                                color = Indigo400,
                                fontSize = WbType.Caption
                            )
                        }
                    }
                }
            }
            if (displayedTemplates.isEmpty()) {
                item {
                    WbCard {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                "No templates suggested right now.",
                                color = Zinc400,
                                fontSize = WbType.Caption,
                                modifier = Modifier.weight(1f)
                            )
                            TextButton(onClick = { showAllTemplates = true }) {
                                Text("Show all (${templates.size})", color = Indigo400, fontSize = WbType.Caption)
                            }
                        }
                    }
                }
            } else {
                items(displayedTemplates, key = { "tpl-${it.id}" }) { tpl ->
                    val isFollowUp = tpl.suggestion?.state == "follow_up"
                    val isHidden = tpl.suggestion?.visible == false
                    WbCard(onClick = {
                        selectedRecipient = SlackSearchResult(tpl.recipientId, tpl.recipientLabel)
                        selectedTemplateId = tpl.id
                        body = tpl.bodyTemplate
                        onToast("Loaded template: ${tpl.name}")
                    }) {
                        if (isFollowUp) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = tpl.suggestion?.triggeredByName?.let { "Follow-up · $it" } ?: "Follow-up",
                                    color = Indigo400,
                                    fontSize = WbType.Caption,
                                    fontWeight = WbType.Strong
                                )
                                TextButton(
                                    enabled = dismissingId != tpl.id,
                                    onClick = {
                                        dismissingId = tpl.id
                                        scope.launch {
                                            runCatching { api.dismissSlackFollowup(tpl.id) }
                                                .onSuccess { load() }
                                                .onFailure { onToast(it.message ?: "Dismiss failed") }
                                            dismissingId = null
                                        }
                                    }
                                ) {
                                    Text("Dismiss", color = Zinc400, fontSize = WbType.Caption)
                                }
                            }
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                tpl.name,
                                color = if (isHidden) Zinc400 else Zinc100,
                                fontSize = WbType.Body,
                                fontWeight = WbType.Strong
                            )
                            Text(tpl.recipientLabel, color = Indigo400, fontSize = WbType.Caption)
                        }
                        if (isHidden && !tpl.suggestion?.reason.isNullOrBlank()) {
                            Spacer(modifier = Modifier.height(WbSpace.xs))
                            Text(tpl.suggestion?.reason ?: "", color = Zinc500, fontSize = WbType.Caption)
                        }
                        if (tpl.bodyTemplate.isNotBlank()) {
                            Spacer(modifier = Modifier.height(WbSpace.xs))
                            Text(tpl.bodyTemplate, color = Zinc400, fontSize = WbType.Caption, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }
        }

        if (history.isNotEmpty()) {
            item { SectionLabel("Recent sends") }
            items(history.take(15), key = { "log-${it.id}" }) { log ->
                WbCard {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text(log.recipientLabel, color = Zinc100, fontSize = WbType.Body, fontWeight = WbType.Strong, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                        Spacer(modifier = Modifier.width(WbSpace.sm))
                        StatusPill(log.status)
                    }
                    Spacer(modifier = Modifier.height(WbSpace.xs))
                    Text(log.body, color = Zinc400, fontSize = WbType.Caption, maxLines = 3, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        item { Spacer(modifier = Modifier.height(WbSpace.lg)) }
    }
}

// ---- Skills Catalog ----

@Composable
fun SkillsScreen(
    api: WorkbenchApi,
    selectedProjectId: String?,
    onOpenRun: (String) -> Unit,
    onToast: (String) -> Unit
) {
    val scope = rememberCoroutineScope()
    var skills by remember { mutableStateOf<List<SkillSummary>>(emptyList()) }
    var query by remember { mutableStateOf("") }
    var selectedSkill by remember { mutableStateOf<SkillInfo?>(null) }
    var argsText by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(true) }

    fun load() {
        scope.launch {
            loading = true
            runCatching { api.listSkills() }.onSuccess { skills = it }
            loading = false
        }
    }

    LaunchedEffect(api.baseUrl) { load() }

    val detail = selectedSkill
    if (detail != null) {
        BackHandler { selectedSkill = null }
        Column(modifier = Modifier.fillMaxSize()) {
            Row(modifier = Modifier.fillMaxWidth().padding(WbSpace.sm), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = { selectedSkill = null }) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = Zinc100)
                }
                Text(detail.command.ifBlank { detail.name }, color = Zinc100, fontSize = WbType.Heading, fontWeight = WbType.Strong, modifier = Modifier.weight(1f).semantics { heading() })
            }
            LazyColumn(
                modifier = Modifier.weight(1f).padding(horizontal = WbSpace.lg),
                verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
            ) {
                item {
                    WbCard {
                        Text(detail.description, color = Zinc100, fontSize = WbType.Body)
                        Spacer(modifier = Modifier.height(WbSpace.sm))
                        VoiceOutlinedTextField(
                            value = argsText,
                            onValueChange = { argsText = it },
                            placeholder = { Text(detail.argumentHint.ifBlank { "Arguments (optional)" }, fontSize = WbType.Caption) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Spacer(modifier = Modifier.height(WbSpace.sm))
                        Button(
                            onClick = {
                                scope.launch {
                                    val fullPrompt = "${detail.command} ${argsText.trim()}".trim()
                                    runCatching {
                                        api.createRun(
                                            prompt = fullPrompt,
                                            projectId = selectedProjectId,
                                            skillId = detail.id,
                                            title = detail.name
                                        )
                                    }.onSuccess { run ->
                                        onToast("Started ${detail.name}")
                                        onOpenRun(run.id)
                                    }.onFailure { onToast(it.message ?: "Failed") }
                                }
                            },
                            colors = ButtonDefaults.buttonColors(containerColor = Indigo500)
                        ) {
                            Icon(Icons.Default.PlayArrow, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(WbSpace.sm))
                            Text("Launch skill", fontSize = WbType.Body, fontWeight = WbType.Strong)
                        }
                    }
                }
                if (detail.body.isNotBlank()) {
                    item {
                        WbCard {
                            MarkdownText(markdown = detail.body.take(8000), fontSize = WbType.Caption, lineHeight = WbType.CaptionLine)
                        }
                    }
                }
            }
        }
        return
    }

    val filtered = remember(skills, query) {
        if (query.isBlank()) skills
        else skills.filter {
            it.name.contains(query, ignoreCase = true) ||
                it.description.contains(query, ignoreCase = true) ||
                it.command.contains(query, ignoreCase = true)
        }
    }

    Column(modifier = Modifier.fillMaxSize().padding(horizontal = WbSpace.lg)) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(vertical = WbSpace.sm),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
        ) {
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                placeholder = { Text("Search skills…", fontSize = WbType.Body) },
                singleLine = true,
                colors = wbTextFieldColors(),
                modifier = Modifier.weight(1f)
            )
            IconButton(onClick = {
                scope.launch {
                    runCatching { api.refreshSkills() }
                        .onSuccess { skills = it; onToast("Refreshed ${it.size} skills") }
                }
            }) {
                Icon(Icons.Default.Refresh, contentDescription = "Refresh", tint = Zinc400)
            }
        }
        LazyColumn(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
            if (loading) item { LoadingBox("Loading skills…") }
            else if (filtered.isEmpty()) item {
                EmptyBox(
                    if (query.isBlank()) "No skills found" else "No skills match",
                    if (query.isBlank()) "Skills from your Claude and Codex setups appear here." else "Try a different search term.",
                    icon = Icons.Default.Search,
                    actionLabel = if (query.isBlank()) "Refresh" else "Clear search",
                    onAction = { if (query.isBlank()) load() else query = "" }
                )
            }
            else items(filtered, key = { it.id }) { s ->
                WbCard(onClick = {
                    scope.launch {
                        runCatching { api.getSkill(s.id) }
                            .onSuccess { selectedSkill = it; argsText = "" }
                            .onFailure { onToast(it.message ?: "Failed") }
                    }
                }) {
                    Text(s.command.ifBlank { s.name }, color = Zinc100, fontSize = WbType.Body, fontWeight = WbType.Strong, fontFamily = FontFamily.Monospace)
                    Spacer(modifier = Modifier.height(WbSpace.xs))
                    Text(s.description, color = Zinc400, fontSize = WbType.Caption, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}

// ---- Make ----

@Composable
fun MakeScreen(
    api: WorkbenchApi,
    onToast: (String) -> Unit
) {
    val scope = rememberCoroutineScope()
    var sources by remember { mutableStateOf<List<MakeSource>>(emptyList()) }
    var selectedSource by remember { mutableStateOf<MakeSource?>(null) }
    var targets by remember { mutableStateOf<List<MakeTarget>>(emptyList()) }
    var jobs by remember { mutableStateOf<List<MakeJob>>(emptyList()) }
    var activeJob by remember { mutableStateOf<MakeJob?>(null) }

    LaunchedEffect(api.baseUrl) {
        runCatching {
            sources = api.makeSources()
            selectedSource = sources.firstOrNull()
            jobs = api.makeJobs()
        }
    }

    LaunchedEffect(selectedSource?.id) {
        val src = selectedSource ?: return@LaunchedEffect
        targets = runCatching { api.makeTargets(src.id) }.getOrDefault(emptyList())
    }

    LaunchedEffect(activeJob?.id) {
        val jid = activeJob?.id ?: return@LaunchedEffect
        while (true) {
            val fresh = runCatching { api.makeJob(jid) }.getOrNull()
            if (fresh != null) {
                activeJob = fresh
                if (fresh.status != "running") break
            }
            delay(1500)
        }
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize().padding(horizontal = WbSpace.lg),
        verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
    ) {
        item {
            Spacer(modifier = Modifier.height(WbSpace.xs))
            Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
            ) {
                sources.forEach { s ->
                    FilterChipPill(s.name, s.id == selectedSource?.id) { selectedSource = s }
                }
            }
        }

        activeJob?.let { job ->
            item {
                WbCard {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text("make ${job.target}", color = Zinc100, fontSize = WbType.Body, fontWeight = WbType.Strong, fontFamily = FontFamily.Monospace)
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                            StatusPill(job.status)
                            if (job.status == "running") {
                                IconButton(onClick = {
                                    scope.launch { runCatching { api.cancelMakeJob(job.id) } }
                                }, modifier = Modifier.size(48.dp)) {
                                    Icon(Icons.Default.Close, contentDescription = "Cancel", tint = Rose400, modifier = Modifier.size(16.dp))
                                }
                            }
                        }
                    }
                    Spacer(modifier = Modifier.height(WbSpace.sm))
                    MonoBlock(job.output?.takeLast(3000)?.ifBlank { "Running…" } ?: "Running…")
                }
            }
        }

        item { SectionLabel("Targets (${targets.size})") }
        if (targets.isEmpty()) item {
            EmptyBox(
                "No make targets",
                "Targets from the selected source's Makefile appear here.",
                icon = Icons.Default.PlayArrow
            )
        }
        items(targets, key = { "target-${it.name}" }) { t ->
            WbCard(onClick = {
                val src = selectedSource ?: return@WbCard
                scope.launch {
                    runCatching { api.runMake(src.id, t.name) }
                        .onSuccess { job ->
                            activeJob = job
                            jobs = (listOf(job) + jobs).distinctBy { it.id }
                            onToast("Running make ${t.name}")
                        }
                        .onFailure { onToast(it.message ?: "Failed") }
                }
            }) {
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(t.name, color = Zinc100, fontSize = WbType.Body, fontFamily = FontFamily.Monospace, fontWeight = WbType.Strong)
                        t.description?.takeIf { it.isNotBlank() }?.let {
                            Text(it, color = Zinc400, fontSize = WbType.Caption)
                        }
                    }
                    Icon(Icons.Default.PlayArrow, contentDescription = "Run", tint = Indigo500)
                }
            }
        }

        if (jobs.isNotEmpty()) {
            item { SectionLabel("Recent jobs") }
            items(jobs.take(10), key = { "job-${it.id}" }) { j ->
                WbCard(onClick = { activeJob = j }) {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text("${j.sourceName} · ${j.target}", color = Zinc100, fontSize = WbType.Body, fontFamily = FontFamily.Monospace, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                        Spacer(modifier = Modifier.width(WbSpace.sm))
                        StatusPill(j.status)
                    }
                }
            }
        }
        item { Spacer(modifier = Modifier.height(WbSpace.lg)) }
    }
}

// ---- VibeXP ----

private fun JsonObject.strField(vararg keys: String): String {
    for (k in keys) {
        val el = this[k] ?: continue
        if (el is JsonPrimitive) {
            val s = el.contentOrNull?.trim()
            if (!s.isNullOrEmpty() && s != "null") return s
        }
    }
    return ""
}

private fun vibexpItemKey(kind: String, obj: JsonObject): String =
    if (kind == "memory" || kind == "feed") obj.strField("id", "slug")
    else obj.strField("slug", "id")

private fun vibexpItemTitle(obj: JsonObject): String =
    obj.strField("title", "name", "slug", "id").ifBlank { "Entry" }

private fun vibexpItemBody(obj: JsonObject): String =
    obj.strField("text", "content", "body", "excerpt", "summary", "description")

@Composable
fun VibexpScreen(
    api: WorkbenchApi,
    selectedProjectId: String? = null,
    onSelectProject: (String?) -> Unit = {}
) {
    val scope = rememberCoroutineScope()
    var status by remember { mutableStateOf<VibexpStatus?>(null) }
    var wbProjects by remember { mutableStateOf<List<ProjectRecord>>(emptyList()) }
    var wbProjectId by remember(selectedProjectId) { mutableStateOf(selectedProjectId.orEmpty()) }
    var teams by remember { mutableStateOf<List<JsonObject>>(emptyList()) }
    var selectedTeam by remember { mutableStateOf("") }
    var vxProjects by remember { mutableStateOf<List<JsonObject>>(emptyList()) }
    var selectedVxProject by remember { mutableStateOf("") }
    var vxScope by remember { mutableStateOf<VibexpScope?>(null) }
    var kind by remember { mutableStateOf("memory") }
    var query by remember { mutableStateOf("") }
    var itemsList by remember { mutableStateOf<List<JsonObject>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var refreshTick by remember { mutableStateOf(0) }
    var openItem by remember { mutableStateOf<Pair<String, String>?>(null) }
    var activePicker by remember { mutableStateOf<String?>(null) } // "wb" | "team" | "vx"

    LaunchedEffect(api.baseUrl) {
        status = runCatching { api.vibexpStatus() }.getOrNull()
        wbProjects = runCatching { api.listProjects() }.getOrDefault(emptyList())
        teams = runCatching { api.vibexpTeams().items }.getOrDefault(emptyList())
        if (selectedTeam.isBlank() && teams.isNotEmpty()) {
            selectedTeam = teams.first().strField("id", "slug")
        }
        loading = false
    }

    // Resolve VibeXP scope whenever the Workbench project changes
    LaunchedEffect(api.baseUrl, wbProjectId, status?.authenticated, refreshTick) {
        if (wbProjectId.isBlank() || status?.authenticated != true) {
            vxScope = null
            return@LaunchedEffect
        }
        val sc = runCatching { api.vibexpScope(wbProjectId, refresh = refreshTick > 0) }.getOrNull()
        vxScope = sc
        if (!sc?.teamId.isNullOrBlank()) {
            selectedTeam = sc!!.teamId!!
            selectedVxProject = sc.projectId.orEmpty()
        }
    }

    // Load VibeXP projects for the selected team
    LaunchedEffect(api.baseUrl, selectedTeam) {
        if (selectedTeam.isBlank()) {
            vxProjects = emptyList()
            return@LaunchedEffect
        }
        vxProjects = runCatching { api.vibexpProjects(selectedTeam).items }.getOrDefault(emptyList())
    }

    // Load list or search results
    LaunchedEffect(api.baseUrl, selectedTeam, selectedVxProject, kind, query, refreshTick) {
        if (selectedTeam.isBlank()) return@LaunchedEffect
        if (query.isNotBlank()) delay(250)
        loading = true
        val projFilter = if (kind == "feed" && query.isBlank()) null else selectedVxProject.ifBlank { null }
        runCatching {
            if (query.isNotBlank()) api.vibexpSearch(selectedTeam, query.trim(), projFilter).items
            else api.vibexpList(kind, selectedTeam, projFilter).items
        }.onSuccess {
            itemsList = it
            error = null
        }.onFailure {
            error = it.message ?: "Failed to load VibeXP items"
        }
        loading = false
    }

    openItem?.let { (itemKind, itemId) ->
        VibexpDetailView(
            api = api,
            kind = itemKind,
            id = itemId,
            team = selectedTeam,
            project = selectedVxProject.ifBlank { null },
            onBack = { openItem = null }
        )
        return
    }

    val wbProjectName = remember(wbProjectId, wbProjects) {
        if (wbProjectId.isBlank()) "No project (team-wide)"
        else wbProjects.firstOrNull { it.id == wbProjectId }?.name ?: "Project"
    }
    val teamName = remember(selectedTeam, teams) {
        teams.firstOrNull { it.strField("id", "slug") == selectedTeam }?.strField("name", "slug", "id")
            ?.ifBlank { "Team" } ?: "Select team"
    }
    val vxProjectName = remember(selectedVxProject, vxProjects) {
        if (selectedVxProject.isBlank()) "All projects"
        else vxProjects.firstOrNull { it.strField("id") == selectedVxProject }?.strField("name", "slug", "id")
            ?.ifBlank { "All projects" } ?: "All projects"
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize().padding(horizontal = WbSpace.lg),
        verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
    ) {
        item { Spacer(modifier = Modifier.height(WbSpace.xs)) }

        status?.let { st ->
            item {
                WbCard {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(st.name ?: st.email ?: "VibeXP", color = Zinc100, fontSize = WbType.Body, fontWeight = WbType.Strong)
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            StatusPill(if (st.authenticated) "connected" else "disconnected", if (st.authenticated) Emerald400 else Rose400)
                            IconButton(onClick = { refreshTick++ }, modifier = Modifier.size(48.dp)) {
                                Icon(Icons.Default.Refresh, contentDescription = "Refresh", tint = Zinc400, modifier = Modifier.size(16.dp))
                            }
                        }
                    }
                }
            }
        }

        // Workbench Project + VibeXP Team & Project selectors
        item {
            Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                VibexpPickerButton(
                    label = "Workbench project",
                    value = wbProjectName,
                    onClick = { activePicker = "wb" },
                    modifier = Modifier.fillMaxWidth()
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                ) {
                    VibexpPickerButton(
                        label = "Team",
                        value = teamName,
                        onClick = { activePicker = "team" },
                        modifier = Modifier.weight(1f)
                    )
                    VibexpPickerButton(
                        label = "VibeXP project",
                        value = vxProjectName,
                        onClick = { activePicker = "vx" },
                        modifier = Modifier.weight(1f)
                    )
                }
                if (vxScope != null && vxScope!!.teamId.isNullOrBlank() && wbProjectId.isNotBlank()) {
                    WbCard(borderColor = Amber400.copy(alpha = 0.5f)) {
                        Text(
                            text = if (vxScope!!.reason == "no-github-repo")
                                "This project has no GitHub remote, so it can't be matched to a VibeXP project."
                            else
                                "No VibeXP project matches ${vxScope!!.githubRepo ?: "this repo"}. Showing the team.",
                            color = Amber400,
                            fontSize = WbType.Caption
                        )
                    }
                }
            }
        }

        item {
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                placeholder = { Text("Search VibeXP knowledge…", fontSize = WbType.Body) },
                leadingIcon = {
                    Icon(Icons.Default.Search, contentDescription = null, tint = Zinc500, modifier = Modifier.size(18.dp))
                },
                trailingIcon = if (query.isNotEmpty()) {
                    {
                        IconButton(onClick = { query = "" }) {
                            Icon(Icons.Default.Close, contentDescription = "Clear", tint = Zinc400, modifier = Modifier.size(16.dp))
                        }
                    }
                } else null,
                singleLine = true,
                colors = wbTextFieldColors(),
                modifier = Modifier.fillMaxWidth()
            )
        }

        item {
            Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
            ) {
                listOf(
                    "memory" to "Memories",
                    "artifact" to "Artifacts",
                    "blueprint" to "Blueprints",
                    "prompt" to "Prompts",
                    "feed" to "Feed"
                ).forEach { (k, label) ->
                    FilterChipPill(label, kind == k) { kind = k }
                }
            }
        }

        if (error != null) item { ErrorBanner(error!!, onRetry = { refreshTick++ }) }
        if (loading) item { LoadingBox("Loading VibeXP…") }
        else if (itemsList.isEmpty()) item {
            EmptyBox(
                if (query.isBlank()) "Nothing here yet" else "No results",
                if (query.isBlank()) "Memories, artifacts, blueprints and prompts for this team and project appear here." else "Try a different search term.",
                icon = Icons.Default.Search,
                actionLabel = if (query.isBlank()) "Refresh" else "Clear search",
                onAction = { if (query.isBlank()) refreshTick++ else query = "" }
            )
        }
        else {
            items(itemsList.take(50)) { obj ->
                val itemKind = obj.strField("type", "kind").ifBlank { kind }
                val key = vibexpItemKey(itemKind, obj)
                val title = vibexpItemTitle(obj)
                val preview = vibexpItemBody(obj).replace(Regex("\\s+"), " ").trim()
                val updated = obj.strField("updated_at", "created_at").take(10)
                WbCard(onClick = {
                    if (key.isNotBlank()) openItem = itemKind to key
                }) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.Top
                    ) {
                        Text(
                            text = title,
                            color = Zinc100,
                            fontSize = WbType.Body,
                            fontWeight = WbType.Strong,
                            modifier = Modifier.weight(1f)
                        )
                        if (updated.isNotBlank()) {
                            Spacer(modifier = Modifier.width(WbSpace.sm))
                            Text(updated, color = Zinc500, fontSize = WbType.Caption, fontFamily = FontFamily.Monospace)
                        }
                    }
                    if (preview.isNotBlank()) {
                        Spacer(modifier = Modifier.height(WbSpace.xs))
                        Text(
                            text = preview,
                            color = Zinc400,
                            fontSize = WbType.Caption,
                            lineHeight = WbType.CaptionLine,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }
        }
        item { Spacer(modifier = Modifier.height(WbSpace.lg)) }
    }

    // Searchable Picker Dialog for Workbench Project / Team / VibeXP Project
    if (activePicker != null) {
        val pickerTitle = when (activePicker) {
            "wb" -> "Workbench project"
            "team" -> "VibeXP team"
            else -> "VibeXP project"
        }
        val options: List<Triple<String, String, String?>> = when (activePicker) {
            "wb" -> buildList {
                add(Triple("", "No project (team-wide)", null))
                wbProjects.forEach { p -> add(Triple(p.id, p.name, p.githubRepo ?: p.path)) }
            }
            "team" -> teams.map { t ->
                Triple(t.strField("id", "slug"), t.strField("name", "slug", "id"), t.strField("slug").ifBlank { null })
            }
            else -> buildList {
                add(Triple("", "All projects", null))
                vxProjects.forEach { p ->
                    add(Triple(p.strField("id"), p.strField("name", "slug", "id"), p.strField("git_url").ifBlank { null }))
                }
            }
        }
        val currentVal = when (activePicker) {
            "wb" -> wbProjectId
            "team" -> selectedTeam
            else -> selectedVxProject
        }
        VibexpSearchablePickerDialog(
            title = pickerTitle,
            options = options,
            selectedValue = currentVal,
            onDismiss = { activePicker = null },
            onSelect = { chosen ->
                when (activePicker) {
                    "wb" -> {
                        wbProjectId = chosen
                        if (chosen.isNotBlank()) onSelectProject(chosen)
                        else selectedVxProject = ""
                    }
                    "team" -> {
                        selectedTeam = chosen
                        selectedVxProject = ""
                    }
                    "vx" -> {
                        selectedVxProject = chosen
                    }
                }
                activePicker = null
            }
        )
    }
}

@Composable
private fun VibexpPickerButton(
    label: String,
    value: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    Row(
        modifier = modifier
            .clip(WbRadius.Small)
            .background(Zinc900)
            .border(1.dp, Zinc800, WbRadius.Small)
            .minimumInteractiveComponentSize()
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = WbSpace.md, vertical = WbSpace.sm),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(label, color = Zinc500, fontSize = WbType.Caption)
            Text(
                text = value,
                color = Zinc100,
                fontSize = WbType.Body,
                fontWeight = WbType.Regular,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
        Icon(Icons.Default.ExpandMore, contentDescription = null, tint = Zinc400, modifier = Modifier.size(18.dp))
    }
}

@Composable
private fun VibexpSearchablePickerDialog(
    title: String,
    options: List<Triple<String, String, String?>>,
    selectedValue: String,
    onDismiss: () -> Unit,
    onSelect: (String) -> Unit
) {
    var search by remember { mutableStateOf("") }
    val filtered = remember(search, options) {
        val q = search.trim().lowercase()
        if (q.isEmpty()) options
        else options.filter { (_, label, hint) ->
            label.lowercase().contains(q) || (hint?.lowercase()?.contains(q) == true)
        }
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Surface(
            modifier = Modifier
                .fillMaxWidth(0.92f)
                .clip(WbRadius.Large)
                .border(1.dp, Zinc800, WbRadius.Large),
            color = Zinc900
        ) {
            Column(
                modifier = Modifier.padding(WbSpace.lg),
                verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(title, color = Zinc100, fontSize = WbType.Heading, fontWeight = WbType.Strong, modifier = Modifier.semantics { heading() })
                    IconButton(onClick = onDismiss, modifier = Modifier.size(48.dp)) {
                        Icon(Icons.Default.Close, contentDescription = "Close", tint = Zinc400, modifier = Modifier.size(18.dp))
                    }
                }
                if (options.size > 5) {
                    OutlinedTextField(
                        value = search,
                        onValueChange = { search = it },
                        placeholder = { Text("Search…", fontSize = WbType.Caption) },
                        leadingIcon = { Icon(Icons.Default.Search, contentDescription = null, tint = Zinc500, modifier = Modifier.size(16.dp)) },
                        singleLine = true,
                        colors = wbTextFieldColors(),
                        modifier = Modifier.fillMaxWidth()
                    )
                }
                LazyColumn(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 360.dp),
                    verticalArrangement = Arrangement.spacedBy(WbSpace.xxs)
                ) {
                    if (filtered.isEmpty()) {
                        item {
                            Text("No matches", color = Zinc500, fontSize = WbType.Caption, modifier = Modifier.padding(WbSpace.sm))
                        }
                    } else {
                        items(filtered, key = { it.first + "|" + it.second }) { (value, label, hint) ->
                            val selected = value == selectedValue
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(WbRadius.Small)
                                    .background(if (selected) Indigo500.copy(alpha = 0.16f) else Color.Transparent)
                                    .minimumInteractiveComponentSize()
                                    .clickable(role = Role.Button) { onSelect(value) }
                                    .padding(horizontal = WbSpace.sm, vertical = WbSpace.sm),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = label,
                                        color = if (selected) Indigo400 else Zinc100,
                                        fontSize = WbType.Body,
                                        fontWeight = if (selected) WbType.Strong else WbType.Regular,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                    if (!hint.isNullOrBlank()) {
                                        Text(
                                            text = hint,
                                            color = Zinc500,
                                            fontSize = WbType.Caption,
                                            fontFamily = FontFamily.Monospace,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis
                                        )
                                    }
                                }
                                if (selected) {
                                    Icon(Icons.Default.CheckCircle, contentDescription = "Selected", tint = Indigo400, modifier = Modifier.size(16.dp))
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun VibexpDetailView(
    api: WorkbenchApi,
    kind: String,
    id: String,
    team: String,
    project: String?,
    onBack: () -> Unit
) {
    BackHandler { onBack() }

    val isFeed = kind == "feed"
    var detail by remember { mutableStateOf<JsonObject?>(null) }
    var feedItems by remember { mutableStateOf<List<JsonObject>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(api.baseUrl, kind, id, team, project) {
        loading = true
        runCatching {
            if (isFeed) {
                feedItems = api.vibexpFeedItems(id, team).items
            } else {
                detail = api.vibexpGet(kind, id, team, project)
            }
            error = null
        }.onFailure {
            error = it.message ?: "Failed to load entry"
        }
        loading = false
    }

    val bodyObj = remember(detail) {
        val d = detail ?: return@remember null
        val nested = d["memory"] ?: d["artifact"] ?: d["blueprint"] ?: d["prompt"] ?: d["data"]
        (nested as? JsonObject) ?: d
    }

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = WbSpace.sm, vertical = WbSpace.sm),
            verticalAlignment = Alignment.CenterVertically
        ) {
            IconButton(onClick = onBack) {
                Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = Zinc100)
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(kind, color = Zinc500, fontSize = WbType.Caption, fontFamily = FontFamily.Monospace)
                Text(
                    text = bodyObj?.let { vibexpItemTitle(it) } ?: id,
                    color = Zinc100,
                    fontSize = WbType.Heading,
                    fontWeight = WbType.Strong,
                    modifier = Modifier.semantics { heading() },
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }

        LazyColumn(
            modifier = Modifier.weight(1f).padding(horizontal = WbSpace.lg),
            verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
        ) {
            if (loading) item { LoadingBox("Loading…") }
            if (error != null) item { ErrorBanner(error!!) }

            if (isFeed && !loading) {
                if (feedItems.isEmpty()) item { EmptyBox("No items in feed") }
                else {
                    items(feedItems) { fi ->
                        WbCard {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text(vibexpItemTitle(fi), color = Zinc100, fontSize = WbType.Body, fontWeight = WbType.Strong, modifier = Modifier.weight(1f))
                                Text(fi.strField("created_at").take(16).replace("T", " "), color = Zinc500, fontSize = WbType.Caption)
                            }
                            val b = vibexpItemBody(fi)
                            if (b.isNotBlank()) {
                                Spacer(modifier = Modifier.height(WbSpace.sm))
                                MarkdownText(markdown = b, fontSize = WbType.Caption, lineHeight = WbType.CaptionLine)
                            }
                        }
                    }
                }
            } else if (!isFeed && bodyObj != null) {
                item {
                    val statusStr = bodyObj.strField("status")
                    val updated = bodyObj.strField("updated_at").take(10)
                    val labels = (bodyObj["labels"] as? JsonArray)
                        ?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
                        .orEmpty()
                    if (statusStr.isNotBlank() || labels.isNotEmpty() || updated.isNotBlank()) {
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
                            verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
                        ) {
                            if (statusStr.isNotBlank()) StatusPill(statusStr)
                            labels.forEach { lbl ->
                                Box(
                                    modifier = Modifier
                                        .clip(WbRadius.Small)
                                        .background(Zinc800)
                                        .padding(horizontal = WbSpace.sm, vertical = WbSpace.xs)
                                ) {
                                    Text(lbl, color = Zinc200, fontSize = WbType.Caption)
                                }
                            }
                            if (updated.isNotBlank()) {
                                Text(
                                    text = "updated $updated",
                                    color = Zinc500,
                                    fontSize = WbType.Caption,
                                    modifier = Modifier.align(Alignment.CenterVertically)
                                )
                            }
                        }
                    }
                }
                item {
                    WbCard {
                        val content = vibexpItemBody(bodyObj)
                        if (content.isNotBlank()) {
                            MarkdownText(markdown = content, fontSize = WbType.Body, lineHeight = WbType.BodyLine)
                        } else {
                            Text("No content.", color = Zinc500, fontSize = WbType.Caption)
                        }
                    }
                }
            }
            item { Spacer(modifier = Modifier.height(WbSpace.lg)) }
        }
    }
}

// ---- Settings ----

@Composable
@OptIn(ExperimentalLayoutApi::class)
fun SettingsScreen(
    api: WorkbenchApi,
    onToast: (String) -> Unit
) {
    val scope = rememberCoroutineScope()
    var settings by remember { mutableStateOf<WorkbenchSettings?>(null) }
    var jev by remember { mutableStateOf<JevUsage?>(null) }
    var dictationStatus by remember { mutableStateOf<DictationStatusResponse?>(null) }
    var dictationKeyInput by remember { mutableStateOf("") }
    var keytermsText by remember { mutableStateOf("") }
    var savingKey by remember { mutableStateOf(false) }
    var testingDictation by remember { mutableStateOf(false) }
    var testResult by remember { mutableStateOf<Pair<Boolean, String>?>(null) }
    var loading by remember { mutableStateOf(true) }
    var error by remember { mutableStateOf<String?>(null) }
    var saving by remember { mutableStateOf(false) }
    var allAgents by remember { mutableStateOf<List<AgentInfo>>(emptyList()) }
    var customEnabled by remember { mutableStateOf(false) }
    var customBaseUrl by remember { mutableStateOf("") }
    var customModel by remember { mutableStateOf("") }
    var customKey by remember { mutableStateOf("") }
    var customModels by remember { mutableStateOf<List<String>>(emptyList()) }
    var customMsg by remember { mutableStateOf<String?>(null) }

    fun load() {
        scope.launch {
            loading = true
            runCatching { api.getSettings() }
                .onSuccess {
                    settings = it
                    keytermsText = it.dictation.keyterms.joinToString(", ")
                    error = null
                }
                .onFailure { error = it.message ?: "Failed to load settings" }
            allAgents = runCatching { api.listAgents(all = true) }.getOrNull() ?: emptyList()
            runCatching { api.hermesStatus() }.onSuccess { hs ->
                customEnabled = hs.custom.enabled
                customBaseUrl = hs.custom.baseUrl ?: ""
                customModel = hs.custom.model ?: ""
            }
            jev = runCatching { api.jevUsage() }.getOrNull()
            dictationStatus = runCatching { api.getDictationStatus() }.getOrNull()
            dictationStatus?.mode?.let { com.workbench.mobile.audio.DictationManager.setCachedMode(it) }
            loading = false
        }
    }

    LaunchedEffect(api.baseUrl) { load() }

    val s = settings
    if (s == null) {
        if (loading) {
            LoadingBox("Loading settings…")
        } else {
            Column(modifier = Modifier.padding(WbSpace.lg), verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                AppearanceSection()
                ErrorBanner(error ?: "Failed to load settings", onRetry = { load() })
                Button(onClick = { load() }, colors = ButtonDefaults.buttonColors(containerColor = Indigo500)) {
                    Text("Retry", fontSize = WbType.Body)
                }
            }
        }
        return
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize().padding(horizontal = WbSpace.lg),
        verticalArrangement = Arrangement.spacedBy(WbSpace.md)
    ) {
        item { Spacer(modifier = Modifier.height(WbSpace.xs)) }
        item { AppearanceSection() }
        item {
            SectionLabel("Defaults")
            WbCard {
                Text("Default engine", color = Zinc400, fontSize = WbType.Caption)
                Spacer(modifier = Modifier.height(WbSpace.sm))
                Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                    FilterChipPill("claude", s.defaultEngine == "claude") { settings = s.copy(defaultEngine = "claude") }
                    FilterChipPill("agy", s.defaultEngine == "agy") { settings = s.copy(defaultEngine = "agy") }
                    FilterChipPill("qwen", s.defaultEngine == "qwen") { settings = s.copy(defaultEngine = "qwen") }
                }
                Spacer(modifier = Modifier.height(WbSpace.md))
                Text("Permission mode", color = Zinc400, fontSize = WbType.Caption)
                Spacer(modifier = Modifier.height(WbSpace.sm))
                FlowRow(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm), verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                    listOf("accept-edits", "auto", "plan", "bypass").forEach { pm ->
                        FilterChipPill(pm, s.defaultPermissionMode == pm) { settings = s.copy(defaultPermissionMode = pm) }
                    }
                }
            }
        }
        item {
            SectionLabel("Automation")
            WbCard {
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text("Jev AI hints", color = Zinc100, fontSize = WbType.Body)
                    Switch(checked = s.jevEnabled, onCheckedChange = { settings = s.copy(jevEnabled = it) })
                }
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text("Auto-end idle sessions", color = Zinc100, fontSize = WbType.Body)
                    Switch(checked = s.autoEndIdleSessions, onCheckedChange = { settings = s.copy(autoEndIdleSessions = it) })
                }
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text("Idle nudge", color = Zinc100, fontSize = WbType.Body)
                    Switch(checked = s.idleNudgeEnabled, onCheckedChange = { settings = s.copy(idleNudgeEnabled = it) })
                }
            }
        }
        item {
            SectionLabel("Agents")
            WbCard {
                Text("Turned-off agents disappear from pickers and are rejected for new launches (existing runs still resume).", color = Zinc400, fontSize = WbType.Caption)
                Spacer(modifier = Modifier.height(WbSpace.sm))
                allAgents.forEach { a ->
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Text("${a.label} (${a.id})", color = Zinc100, fontSize = WbType.Body)
                        Switch(
                            checked = !s.disabledAgents.contains(a.id),
                            onCheckedChange = { enabled ->
                                settings = if (enabled) s.copy(disabledAgents = s.disabledAgents - a.id)
                                else s.copy(disabledAgents = (s.disabledAgents + a.id).distinct())
                            }
                        )
                    }
                }
            }
        }
        item {
            SectionLabel("Front door custom endpoint")
            WbCard {
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text("Use custom endpoint only", color = Zinc100, fontSize = WbType.Body)
                    Switch(checked = customEnabled, onCheckedChange = { customEnabled = it })
                }
                Spacer(modifier = Modifier.height(WbSpace.sm))
                OutlinedTextField(value = customBaseUrl, onValueChange = { customBaseUrl = it }, label = { Text("Base URL") }, singleLine = true)
                Spacer(modifier = Modifier.height(WbSpace.sm))
                OutlinedTextField(value = customModel, onValueChange = { customModel = it }, label = { Text("Model") }, singleLine = true)
                Spacer(modifier = Modifier.height(WbSpace.sm))
                OutlinedTextField(value = customKey, onValueChange = { customKey = it }, label = { Text("API key (optional)") }, singleLine = true, visualTransformation = PasswordVisualTransformation())
                Spacer(modifier = Modifier.height(WbSpace.sm))
                Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                    TextButton(onClick = {
                        scope.launch {
                            runCatching { api.hermesCustomModels(customBaseUrl.trim().ifBlank { null }) }
                                .onSuccess { customModels = it; customMsg = "Fetched ${it.size} models" }
                                .onFailure { customMsg = it.message ?: "Fetch failed" }
                        }
                    }) { Text("Fetch models", fontSize = WbType.Caption) }
                    TextButton(onClick = {
                        scope.launch {
                            runCatching { api.hermesUpdateCustom(customEnabled, customBaseUrl.trim(), customModel.trim(), customKey.trim().ifBlank { null }) }
                                .onSuccess { hs -> customEnabled = hs.custom.enabled; customBaseUrl = hs.custom.baseUrl ?: customBaseUrl; customModel = hs.custom.model ?: customModel; customKey = ""; customMsg = if (hs.custom.active) "Custom endpoint active" else "Saved" }
                                .onFailure { customMsg = it.message ?: "Save failed" }
                        }
                    }) { Text("Save endpoint", fontSize = WbType.Caption) }
                }
                if (customModels.isNotEmpty()) {
                    Spacer(modifier = Modifier.height(WbSpace.sm))
                    Text(customModels.joinToString(", "), color = Zinc400, fontSize = WbType.Caption)
                }
                customMsg?.let { Spacer(modifier = Modifier.height(WbSpace.sm)); Text(it, color = Zinc400, fontSize = WbType.Caption) }
            }
        }
        item {
            SectionLabel("Voice dictation")
            val d = s.dictation
            val keyInfo = dictationStatus?.keys?.get(d.provider)
            WbCard {
                Text("Provider", color = Zinc400, fontSize = WbType.Caption)
                Spacer(modifier = Modifier.height(WbSpace.sm))
                Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                    FilterChipPill("Deepgram", d.provider == "deepgram") {
                        settings = s.copy(
                            dictation = d.copy(
                                provider = "deepgram",
                                model = "nova-3",
                                baseUrl = ""
                            )
                        )
                        testResult = null
                    }
                    FilterChipPill("OpenAI-Compat", d.provider == "openai_compatible") {
                        settings = s.copy(
                            dictation = d.copy(
                                provider = "openai_compatible",
                                model = "gpt-4o-transcribe",
                                baseUrl = "https://api.openai.com/v1"
                            )
                        )
                        testResult = null
                    }
                }
                Spacer(modifier = Modifier.height(WbSpace.sm))
                val isOpenAiCompat = d.provider == "openai_compatible"
                val effectiveMode = if (isOpenAiCompat) "batch" else d.mode
                Text("Mode", color = Zinc400, fontSize = WbType.Caption)
                Spacer(modifier = Modifier.height(WbSpace.sm))
                Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                    FilterChipPill("Stream (live)", effectiveMode == "streaming") {
                        if (!isOpenAiCompat) {
                            settings = s.copy(dictation = d.copy(mode = "streaming"))
                            testResult = null
                        }
                    }
                    FilterChipPill("One request (after stop)", effectiveMode == "batch") {
                        if (!isOpenAiCompat) {
                            settings = s.copy(dictation = d.copy(mode = "batch"))
                            testResult = null
                        }
                    }
                }
                if (isOpenAiCompat) {
                    Spacer(modifier = Modifier.height(WbSpace.xs))
                    Text(
                        text = "OpenAI-compatible endpoints only support one-request mode.",
                        color = Zinc500,
                        fontSize = WbType.Caption
                    )
                }
                Spacer(modifier = Modifier.height(WbSpace.sm))
                OutlinedTextField(
                    value = d.model,
                    onValueChange = { settings = s.copy(dictation = d.copy(model = it)) },
                    label = { Text("Model", fontSize = WbType.Caption) },
                    singleLine = true,
                    colors = wbTextFieldColors(),
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(modifier = Modifier.height(WbSpace.sm))
                OutlinedTextField(
                    value = d.language,
                    onValueChange = { settings = s.copy(dictation = d.copy(language = it)) },
                    label = { Text("Language (en, multi, or ISO)", fontSize = WbType.Caption) },
                    singleLine = true,
                    colors = wbTextFieldColors(),
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(modifier = Modifier.height(WbSpace.sm))
                OutlinedTextField(
                    value = d.baseUrl,
                    onValueChange = { settings = s.copy(dictation = d.copy(baseUrl = it)) },
                    label = { Text(if (d.provider == "deepgram") "Base URL (optional)" else "Base URL", fontSize = WbType.Caption) },
                    singleLine = true,
                    colors = wbTextFieldColors(),
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(modifier = Modifier.height(WbSpace.sm))
                OutlinedTextField(
                    value = keytermsText,
                    onValueChange = { txt ->
                        keytermsText = txt
                        settings = s.copy(
                            dictation = d.copy(
                                keyterms = txt.split(",").map { it.trim() }.filter { it.isNotEmpty() }
                            )
                        )
                    },
                    label = { Text("Keyterms (comma-separated)", fontSize = WbType.Caption) },
                    singleLine = true,
                    colors = wbTextFieldColors(),
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(modifier = Modifier.height(WbSpace.sm))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("Smart formatting", color = Zinc100, fontSize = WbType.Body)
                    Switch(
                        checked = d.smartFormat,
                        onCheckedChange = { settings = s.copy(dictation = d.copy(smartFormat = it)) }
                    )
                }
                Spacer(modifier = Modifier.height(WbSpace.sm))
                Text(
                    text = if (keyInfo?.configured == true)
                        "API Key: Configured (${keyInfo.source}: ${keyInfo.hint})"
                    else
                        "API Key: Not configured",
                    color = if (keyInfo?.configured == true) Emerald400 else Amber400,
                    fontSize = WbType.Caption,
                    fontFamily = FontFamily.Monospace
                )
                Spacer(modifier = Modifier.height(WbSpace.sm))
                OutlinedTextField(
                    value = dictationKeyInput,
                    onValueChange = { dictationKeyInput = it },
                    label = { Text("API Key (stored on server, 0600)", fontSize = WbType.Caption) },
                    singleLine = true,
                    visualTransformation = PasswordVisualTransformation(),
                    colors = wbTextFieldColors(),
                    modifier = Modifier.fillMaxWidth()
                )
                Spacer(modifier = Modifier.height(WbSpace.sm))
                Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                    OutlinedButton(
                        onClick = {
                            savingKey = true
                            testResult = null
                            scope.launch {
                                runCatching { api.updateDictationSecret(d.provider, dictationKeyInput.trim()) }
                                    .onSuccess {
                                        dictationStatus = it
                                        dictationKeyInput = ""
                                        onToast("API key saved")
                                    }
                                    .onFailure { onToast(it.message ?: "Failed to save key") }
                                savingKey = false
                            }
                        },
                        enabled = !savingKey && dictationKeyInput.isNotBlank()
                    ) { Text("Save key", fontSize = WbType.Caption) }
                    if (keyInfo?.source == "config") {
                        OutlinedButton(
                            onClick = {
                                savingKey = true
                                scope.launch {
                                    runCatching { api.updateDictationSecret(d.provider, null) }
                                        .onSuccess {
                                            dictationStatus = it
                                            onToast("Stored API key cleared")
                                        }
                                        .onFailure { onToast(it.message ?: "Failed to clear key") }
                                    savingKey = false
                                }
                            },
                            enabled = !savingKey
                        ) { Text("Clear", fontSize = WbType.Caption) }
                    }
                    OutlinedButton(
                        onClick = {
                            testingDictation = true
                            testResult = null
                            scope.launch {
                                runCatching {
                                    api.testDictation(
                                        provider = d.provider,
                                        mode = d.mode,
                                        model = d.model,
                                        baseUrl = d.baseUrl,
                                        language = d.language,
                                        smartFormat = d.smartFormat,
                                        keyterms = d.keyterms,
                                        apiKey = dictationKeyInput.trim().ifBlank { null }
                                    )
                                }.onSuccess { res ->
                                    testResult = if (res.ok) true to (res.message ?: "Connected")
                                    else false to (res.error ?: "Connection failed")
                                }.onFailure {
                                    testResult = false to (it.message ?: "Test failed")
                                }
                                testingDictation = false
                            }
                        },
                        enabled = !testingDictation
                    ) { Text(if (testingDictation) "Testing…" else "Test", fontSize = WbType.Caption) }
                }
                testResult?.let { (ok, msg) ->
                    Spacer(modifier = Modifier.height(WbSpace.sm))
                    Text(
                        text = msg,
                        color = if (ok) Emerald400 else Rose400,
                        fontSize = WbType.Caption
                    )
                }
            }
        }
        item {
            Button(
                onClick = {
                    saving = true
                    scope.launch {
                        runCatching {
                            val updated = api.updateSettings(s)
                            if (dictationKeyInput.isNotBlank()) {
                                dictationStatus = api.updateDictationSecret(
                                    updated.dictation.provider,
                                    dictationKeyInput.trim()
                                )
                                dictationKeyInput = ""
                            } else {
                                dictationStatus = runCatching { api.getDictationStatus() }.getOrNull()
                            }
                            dictationStatus?.mode?.let {
                                com.workbench.mobile.audio.DictationManager.setCachedMode(it)
                            }
                            updated
                        }
                            .onSuccess { settings = it; onToast("Settings saved") }
                            .onFailure { onToast(it.message ?: "Save failed") }
                        saving = false
                    }
                },
                enabled = !saving,
                modifier = Modifier.fillMaxWidth(),
                shape = WbRadius.Small,
                colors = ButtonDefaults.buttonColors(containerColor = Indigo500)
            ) { Text(if (saving) "Saving…" else "Save settings") }
        }
        item { AppUpdatesSection(api = api, onToast = onToast) }
        jev?.let { j ->
            item {
                SectionLabel("Jev 24h usage")
                val safeCost = if (kotlin.math.abs(j.costUsd24h) < 0.00005) 0.0 else j.costUsd24h
                WbCard {
                    Text(
                        "Calls: ${"%,d".format(j.calls24h)} (cached ${"%,d".format(j.cached24h)}) · Errors: ${j.errors24h}",
                        color = Zinc100,
                        fontSize = WbType.Caption
                    )
                    Text(
                        "Tokens: ${"%,d".format(j.tokens24h)} · Cost: $${"%.4f".format(safeCost)}",
                        color = Zinc400,
                        fontSize = WbType.Caption,
                        fontFamily = FontFamily.Monospace
                    )
                }
            }
        }
        item { Spacer(modifier = Modifier.height(WbSpace.lg)) }
    }
}


@Composable
@OptIn(ExperimentalLayoutApi::class)
private fun AppearanceSection() {
    val appearance = com.workbench.mobile.ui.LocalAppearance.current ?: return
    SectionLabel("Appearance")
    WbCard {
        Text("Theme", color = Zinc400, fontSize = WbType.Caption)
        Spacer(modifier = Modifier.height(WbSpace.sm))
        val modes = com.workbench.mobile.ui.ThemeMode.entries
        com.workbench.mobile.ui.WbSegmentedControl(
            options = modes.map { it.label },
            selectedIndex = modes.indexOf(appearance.mode).coerceAtLeast(0),
            onSelect = { idx -> appearance.onMode(modes[idx]) }
        )
        if (appearance.dynamicSupported) {
            Spacer(modifier = Modifier.height(WbSpace.sm))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("Dynamic color", color = Zinc100, fontSize = WbType.Body)
                    Text("Use Material You colors from your wallpaper", color = Zinc400, fontSize = WbType.Caption)
                }
                Switch(checked = appearance.dynamicColor, onCheckedChange = { appearance.onDynamicColor(it) })
            }
        }
    }
}

@Composable
private fun AppUpdatesSection(api: WorkbenchApi, onToast: (String) -> Unit) {
    val ctx = androidx.compose.ui.platform.LocalContext.current
    val scope = rememberCoroutineScope()
    val st by com.workbench.mobile.update.UpdateManager.state.collectAsState()
    var canInstall by remember { mutableStateOf(com.workbench.mobile.update.UpdateManager.canRequestInstalls(ctx)) }
    val lifecycleOwner = androidx.lifecycle.compose.LocalLifecycleOwner.current
    androidx.compose.runtime.DisposableEffect(lifecycleOwner) {
        val obs = androidx.lifecycle.LifecycleEventObserver { _, e ->
            if (e == androidx.lifecycle.Lifecycle.Event.ON_RESUME) {
                canInstall = com.workbench.mobile.update.UpdateManager.canRequestInstalls(ctx)
            }
        }
        lifecycleOwner.lifecycle.addObserver(obs)
        onDispose { lifecycleOwner.lifecycle.removeObserver(obs) }
    }
    SectionLabel("App updates")
    WbCard {
        val um = com.workbench.mobile.update.UpdateManager
        Text(
            "Installed: v${um.installedVersionName(ctx)} (${um.installedVersionCode(ctx)})",
            color = Zinc100, fontSize = WbType.Caption
        )
        Text(
            "Latest: " + (st.latestName?.let { "v$it (${st.latestCode})" } ?: "unknown"),
            color = Zinc400, fontSize = WbType.Caption
        )
        Text(
            "Last check: " + if (st.lastCheckMs > 0L) {
                java.text.DateFormat.getDateTimeInstance(java.text.DateFormat.MEDIUM, java.text.DateFormat.SHORT)
                    .format(java.util.Date(st.lastCheckMs))
            } else "never",
            color = Zinc400, fontSize = WbType.Caption
        )
        if (st.status.isNotBlank()) {
            Text(
                st.status,
                color = if (st.status.startsWith("Failed") || st.status.startsWith("Update failed")) Rose400 else Zinc200,
                fontSize = WbType.Caption
            )
        }
        Spacer(modifier = Modifier.height(WbSpace.sm))
        if (st.readyToInstall) {
            Button(
                onClick = { com.workbench.mobile.ui.restartNowAction(ctx, scope) },
                modifier = Modifier.fillMaxWidth(),
                shape = WbRadius.Small,
                colors = ButtonDefaults.buttonColors(containerColor = Indigo500)
            ) { Text("Restart now to install v${st.pendingVersionName.orEmpty()}") }
            Spacer(modifier = Modifier.height(WbSpace.sm))
        } else if (st.exhausted) {
            Button(
                onClick = { scope.launch { com.workbench.mobile.update.UpdateManager.retry(ctx, api.baseUrl, api.token) } },
                modifier = Modifier.fillMaxWidth(),
                shape = WbRadius.Small,
                colors = ButtonDefaults.buttonColors(containerColor = Indigo500)
            ) { Text("Retry") }
            Spacer(modifier = Modifier.height(WbSpace.sm))
        }
        if (!canInstall) {
            OutlinedButton(
                onClick = {
                    ctx.startActivity(
                        android.content.Intent(
                            android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            android.net.Uri.parse("package:${ctx.packageName}")
                        )
                    )
                },
                modifier = Modifier.fillMaxWidth()
            ) { Text("Allow installing updates", fontSize = WbType.Caption) }
            Spacer(modifier = Modifier.height(WbSpace.sm))
        }
        Button(
            onClick = {
                scope.launch {
                    com.workbench.mobile.update.UpdateManager.check(
                        ctx, manual = true, baseUrl = api.baseUrl, token = api.token
                    )
                    val after = com.workbench.mobile.update.UpdateManager.state.value
                    onToast(
                        if (after.readyToInstall) "Update v${after.pendingVersionName.orEmpty()} ready. Tap Restart now."
                        else after.status
                    )
                }
            },
            enabled = !st.working,
            modifier = Modifier.fillMaxWidth(),
            shape = WbRadius.Small,
            colors = ButtonDefaults.buttonColors(containerColor = if (st.readyToInstall || st.exhausted) com.workbench.mobile.ui.Zinc700 else Indigo500)
        ) { Text(if (st.working) "Working…" else "Check for updates") }
    }
}
