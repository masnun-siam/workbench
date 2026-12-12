package com.workbench.mobile.ui.screens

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

@Composable
fun AskScreen(
    api: WorkbenchApi,
    onToast: (String) -> Unit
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

    fun loadChats() {
        scope.launch {
            runCatching { api.frontdoorListChats() }
                .onSuccess { list ->
                    chats = list
                    if (activeChatId == null && list.isNotEmpty()) {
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

    LaunchedEffect(api.baseUrl, activeChatId) {
        val cid = activeChatId ?: return@LaunchedEffect
        while (true) {
            runCatching {
                val run = api.getRun(cid)
                activeChatStatus = run.status
                events = api.getRunEvents(cid)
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

    Column(modifier = Modifier.fillMaxSize()) {
        // Chat selector
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 12.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            OutlinedButton(
                onClick = {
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

        // Composer
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            VoiceOutlinedTextField(
                value = input,
                onValueChange = { input = it },
                placeholder = { Text("Ask anything…", fontSize = 13.sp) },
                maxLines = 4,
                modifier = Modifier.weight(1f)
            )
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
                    if (msg.isEmpty() || sending) return@IconButton
                    sending = true
                    input = ""
                    scope.launch {
                        runCatching {
                            val cid = activeChatId
                            if (cid == null) {
                                val created = api.frontdoorCreateChat(msg, model)
                                activeChatId = created.id
                                activeChatStatus = created.status
                                loadChats()
                            } else {
                                api.frontdoorSend(cid, msg, model)
                                activeChatStatus = "running"
                            }
                        }.onFailure {
                            input = msg
                            onToast(it.message ?: "Send failed")
                        }
                        sending = false
                    }
                },
                enabled = input.isNotBlank() && !sending
            ) {
                Icon(Icons.AutoMirrored.Filled.Send, contentDescription = "Send", tint = Indigo500)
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
                contentDescription = null,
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
                    MarkdownText(markdown = ev.text.take(4000), color = Color.White)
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
