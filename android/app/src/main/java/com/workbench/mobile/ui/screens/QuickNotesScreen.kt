package com.workbench.mobile.ui.screens

import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Archive
import androidx.compose.material.icons.filled.CheckBox
import androidx.compose.material.icons.filled.CheckBoxOutlineBlank
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.PushPin
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Restore
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.workbench.mobile.api.QuickNote
import com.workbench.mobile.api.WorkbenchApi
import com.workbench.mobile.ui.Amber400
import com.workbench.mobile.ui.Emerald400
import com.workbench.mobile.ui.EmptyBox
import com.workbench.mobile.ui.ErrorBanner
import com.workbench.mobile.ui.FilterChipPill
import com.workbench.mobile.ui.Indigo400
import com.workbench.mobile.ui.Indigo500
import com.workbench.mobile.ui.Indigo600
import com.workbench.mobile.ui.LoadingBox
import com.workbench.mobile.ui.Rose400
import com.workbench.mobile.ui.WbCard
import com.workbench.mobile.ui.Zinc100
import com.workbench.mobile.ui.Zinc400
import com.workbench.mobile.ui.Zinc500
import com.workbench.mobile.ui.Zinc700
import com.workbench.mobile.ui.Zinc800
import com.workbench.mobile.ui.Zinc900
import com.workbench.mobile.ui.Zinc950
import com.workbench.mobile.ui.buildInlineMarkdown
import com.workbench.mobile.ui.VoiceOutlinedTextField
import com.workbench.mobile.ui.wbTextFieldColors
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private val NOTE_COLORS get() = listOf(
    "none" to Zinc500,
    "indigo" to Indigo500,
    "amber" to Amber400,
    "emerald" to Emerald400,
    "rose" to Rose400
)

private fun noteAccent(color: String): Color = when (color) {
    "indigo" -> Indigo500
    "amber" -> Amber400
    "emerald" -> Emerald400
    "rose" -> Rose400
    else -> Zinc800
}

@Composable
fun QuickNotesScreen(
    api: WorkbenchApi,
    onToast: (String) -> Unit,
    pendingTitle: String? = null,
    pendingBody: String? = null,
    pendingOpenCreate: Boolean = false,
    onConsumePending: () -> Unit = {}
) {
    val scope = rememberCoroutineScope()
    var view by remember { mutableStateOf("all") }
    var search by remember { mutableStateOf("") }
    var notes by remember(api.baseUrl) { mutableStateOf(api.peekCache<List<QuickNote>>("/api/quick-notes?view=all").orEmpty()) }
    var loading by remember(api.baseUrl) { mutableStateOf(notes.isEmpty()) }
    var error by remember { mutableStateOf<String?>(null) }

    var editingNote by remember { mutableStateOf<QuickNote?>(null) }
    var showCreate by remember { mutableStateOf(false) }
    var prefillTitle by remember { mutableStateOf("") }
    var prefillBody by remember { mutableStateOf("") }

    LaunchedEffect(pendingOpenCreate, pendingTitle, pendingBody) {
        if (pendingOpenCreate || !pendingTitle.isNullOrBlank() || !pendingBody.isNullOrBlank()) {
            prefillTitle = pendingTitle.orEmpty()
            prefillBody = pendingBody.orEmpty()
            editingNote = null
            showCreate = true
            onConsumePending()
        }
    }

    suspend fun fetchNotes() {
        loading = true
        runCatching { api.listQuickNotes(view = view, q = search) }
            .onSuccess { notes = it; error = null }
            .onFailure { error = it.message }
        loading = false
    }

    fun load() {
        scope.launch { fetchNotes() }
    }

    LaunchedEffect(api.baseUrl, view, search) {
        if (search.isNotBlank()) delay(250)
        fetchNotes()
    }

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            OutlinedTextField(
                value = search,
                onValueChange = { search = it },
                placeholder = { Text("Search quick notes…", fontSize = 13.sp, color = Zinc500) },
                leadingIcon = { Icon(Icons.Default.Search, contentDescription = null, tint = Zinc500, modifier = Modifier.size(16.dp)) },
                trailingIcon = if (search.isNotEmpty()) {
                    {
                        IconButton(onClick = { search = "" }, modifier = Modifier.size(48.dp)) {
                            Icon(Icons.Default.Close, contentDescription = "Clear", tint = Zinc400, modifier = Modifier.size(15.dp))
                        }
                    }
                } else null,
                singleLine = true,
                colors = wbTextFieldColors(),
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier.weight(1f)
            )
            Button(
                onClick = { showCreate = true },
                shape = RoundedCornerShape(10.dp),
                colors = ButtonDefaults.buttonColors(containerColor = Indigo600),
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp)
            ) {
                Icon(Icons.Default.Add, contentDescription = "New note", modifier = Modifier.size(18.dp))
            }
            IconButton(onClick = { load() }, modifier = Modifier.size(48.dp)) {
                Icon(Icons.Default.Refresh, contentDescription = "Refresh", tint = Zinc400, modifier = Modifier.size(18.dp))
            }
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 2.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            FilterChipPill("All", view == "all") { view = "all" }
            FilterChipPill("Pinned", view == "pinned") { view = "pinned" }
            FilterChipPill("Archived", view == "archived") { view = "archived" }
            FilterChipPill("Trash", view == "trash") { view = "trash" }
        }

        LazyColumn(
            modifier = Modifier
                .weight(1f)
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            if (error != null) item { ErrorBanner(error!!) }
            if (loading && notes.isEmpty()) item { LoadingBox("Loading quick notes…") }
            else if (notes.isEmpty()) item { EmptyBox("No quick notes", "Tap + to capture a note or checklist.") }
            else {
                items(notes, key = { it.id }) { note ->
                    QuickNoteCard(
                        note = note,
                        onEdit = { editingNote = note },
                        onTogglePin = {
                            scope.launch {
                                runCatching { api.updateQuickNote(note.id, pinned = !note.pinned) }
                                    .onSuccess { load() }
                                    .onFailure { onToast(it.message ?: "Update failed") }
                            }
                        },
                        onArchive = {
                            scope.launch {
                                runCatching { api.updateQuickNote(note.id, archived = !note.archived) }
                                    .onSuccess { load() }
                                    .onFailure { onToast(it.message ?: "Archive failed") }
                            }
                        },
                        onTrashOrRestore = {
                            scope.launch {
                                runCatching {
                                    if (note.trashedAt != null) api.restoreQuickNote(note.id)
                                    else api.trashQuickNote(note.id)
                                }
                                    .onSuccess { load() }
                                    .onFailure { onToast(it.message ?: "Action failed") }
                            }
                        },
                        onToggleCheckbox = { idx ->
                            scope.launch {
                                runCatching { api.toggleQuickNoteCheckbox(note.id, idx) }
                                    .onSuccess { load() }
                                    .onFailure { onToast(it.message ?: "Checkbox update failed") }
                            }
                        }
                    )
                }
            }
            item { Spacer(modifier = Modifier.height(16.dp)) }
        }
    }

    if (showCreate || editingNote != null) {
        NoteEditorDialog(
            initial = editingNote,
            prefillTitle = if (editingNote == null) prefillTitle else "",
            prefillBody = if (editingNote == null) prefillBody else "",
            onDismiss = {
                showCreate = false
                editingNote = null
                prefillTitle = ""
                prefillBody = ""
            },
            onSave = { title, body, color, pinned ->
                scope.launch {
                    val target = editingNote
                    runCatching {
                        if (target == null) {
                            api.createQuickNote(title, body, color, pinned)
                        } else {
                            api.updateQuickNote(target.id, title = title, body = body, color = color, pinned = pinned)
                        }
                    }.onSuccess {
                        showCreate = false
                        editingNote = null
                        onToast(if (target == null) "Note created" else "Note saved")
                        load()
                    }.onFailure { onToast(it.message ?: "Save failed") }
                }
            },
            onExportObsidian = editingNote?.let { n ->
                {
                    scope.launch {
                        runCatching { api.exportQuickNoteObsidian(n.id) }
                            .onSuccess { onToast("Exported to Obsidian") }
                            .onFailure { onToast(it.message ?: "Export failed") }
                    }
                }
            }
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun QuickNoteCard(
    note: QuickNote,
    onEdit: () -> Unit,
    onTogglePin: () -> Unit,
    onArchive: () -> Unit,
    onTrashOrRestore: () -> Unit,
    onToggleCheckbox: (Int) -> Unit
) {
    val lines = remember(note.body) { note.body.lines() }
    var cbIndex = 0
    val accent = noteAccent(note.color)

    WbCard(
        borderColor = if (note.color != "none") accent.copy(alpha = 0.65f) else Zinc800,
        onClick = onEdit
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(7.dp),
                modifier = Modifier.weight(1f)
            ) {
                if (note.color != "none") {
                    Box(modifier = Modifier.size(8.dp).clip(CircleShape).background(accent))
                }
                Text(
                    text = note.title.ifBlank { "Untitled" },
                    color = Zinc100,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold
                )
            }
            Row {
                IconButton(onClick = onTogglePin, modifier = Modifier.size(48.dp)) {
                    Icon(
                        Icons.Default.PushPin,
                        contentDescription = "Pin",
                        tint = if (note.pinned) Amber400 else Zinc400,
                        modifier = Modifier.size(16.dp)
                    )
                }
                IconButton(onClick = onArchive, modifier = Modifier.size(48.dp)) {
                    Icon(Icons.Default.Archive, contentDescription = "Archive", tint = Zinc400, modifier = Modifier.size(16.dp))
                }
                IconButton(onClick = onTrashOrRestore, modifier = Modifier.size(48.dp)) {
                    Icon(
                        if (note.trashedAt != null) Icons.Default.Restore else Icons.Default.Delete,
                        contentDescription = "Trash",
                        tint = Zinc400,
                        modifier = Modifier.size(16.dp)
                    )
                }
            }
        }

        Spacer(modifier = Modifier.height(4.dp))
        lines.take(8).forEach { line ->
            val trimmed = line.trimStart()
            if (trimmed.startsWith("- [ ] ") || trimmed.startsWith("- [x] ") || trimmed.startsWith("- [X] ")) {
                val idx = cbIndex++
                val checked = !trimmed.startsWith("- [ ] ")
                val text = trimmed.drop(6)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .minimumInteractiveComponentSize()
                        .clickable { onToggleCheckbox(idx) }
                        .padding(vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(
                        if (checked) Icons.Default.CheckBox else Icons.Default.CheckBoxOutlineBlank,
                        contentDescription = if (checked) "Checked" else "Unchecked",
                        tint = if (checked) Emerald400 else Zinc400,
                        modifier = Modifier.size(16.dp)
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(
                        text = buildInlineMarkdown(text, if (checked) Zinc500 else Zinc100),
                        fontSize = 12.sp,
                        textDecoration = if (checked) TextDecoration.LineThrough else TextDecoration.None
                    )
                }
            } else if (line.isNotBlank()) {
                Text(
                    text = buildInlineMarkdown(line, Zinc400),
                    fontSize = 12.sp,
                    lineHeight = 17.sp
                )
            }
        }

        if (note.tags.isNotEmpty()) {
            Spacer(modifier = Modifier.height(6.dp))
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(5.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                note.tags.forEach { tag ->
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(Indigo500.copy(alpha = 0.14f))
                            .border(1.dp, Indigo500.copy(alpha = 0.3f), RoundedCornerShape(999.dp))
                            .padding(horizontal = 7.dp, vertical = 2.dp)
                    ) {
                        Text("#$tag", color = Indigo400, fontSize = 10.sp)
                    }
                }
            }
        }
    }
}

@Composable
private fun NoteEditorDialog(
    initial: QuickNote?,
    prefillTitle: String = "",
    prefillBody: String = "",
    onDismiss: () -> Unit,
    onSave: (String, String, String, Boolean) -> Unit,
    onExportObsidian: (() -> Unit)?
) {
    var title by remember(initial?.id, prefillTitle) { mutableStateOf(initial?.title ?: prefillTitle) }
    var body by remember(initial?.id, prefillBody) { mutableStateOf(initial?.body ?: prefillBody) }
    var color by remember(initial?.id) { mutableStateOf(initial?.color ?: "none") }
    var pinned by remember(initial?.id) { mutableStateOf(initial?.pinned ?: false) }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth(0.92f)
                .clip(RoundedCornerShape(16.dp))
                .background(Zinc900)
                .border(1.dp, if (color != "none") noteAccent(color).copy(alpha = 0.6f) else Zinc800, RoundedCornerShape(16.dp))
        ) {
            // Header
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = if (initial == null) "New Quick Note" else "Edit Quick Note",
                    color = Zinc100,
                    fontSize = 16.sp,
                    fontWeight = FontWeight.SemiBold
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    IconButton(onClick = { pinned = !pinned }, modifier = Modifier.size(48.dp)) {
                        Icon(
                            Icons.Default.PushPin,
                            contentDescription = "Pin",
                            tint = if (pinned) Amber400 else Zinc500,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                    IconButton(onClick = onDismiss, modifier = Modifier.size(48.dp)) {
                        Icon(Icons.Default.Close, contentDescription = "Close", tint = Zinc400, modifier = Modifier.size(18.dp))
                    }
                }
            }
            HorizontalDivider(color = Zinc800)

            // Body
            Column(
                modifier = Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                VoiceOutlinedTextField(
                    value = title,
                    onValueChange = { title = it },
                    placeholder = { Text("Title (optional)", fontSize = 13.sp, color = Zinc500) },
                    singleLine = true,
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier.fillMaxWidth()
                )
                VoiceOutlinedTextField(
                    value = body,
                    onValueChange = { body = it },
                    placeholder = { Text("Write note or - [ ] checklist…", fontSize = 13.sp, color = Zinc500) },
                    minLines = 5,
                    maxLines = 9,
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier.fillMaxWidth()
                )

                // Quick insert checklist helper + Color swatches
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Row(
                        modifier = Modifier
                            .weight(1f)
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        NOTE_COLORS.forEach { (name, swatch) ->
                            val selected = color == name
                            Row(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(999.dp))
                                    .background(if (selected) swatch.copy(alpha = 0.2f) else Zinc950)
                                    .border(
                                        width = if (selected) 1.5.dp else 1.dp,
                                        color = if (selected) swatch else Zinc800,
                                        shape = RoundedCornerShape(999.dp)
                                    )
                                    .minimumInteractiveComponentSize()
                                    .clickable { color = name }
                                    .padding(horizontal = 9.dp, vertical = 5.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(5.dp)
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(9.dp)
                                        .clip(CircleShape)
                                        .background(if (name == "none") Color.Transparent else swatch)
                                        .border(1.dp, swatch, CircleShape)
                                )
                                Text(
                                    text = name,
                                    color = if (selected) Zinc100 else Zinc400,
                                    fontSize = 11.sp,
                                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal
                                )
                            }
                        }
                    }
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    OutlinedButton(
                        onClick = {
                            body = if (body.isBlank() || body.endsWith("\n")) "$body- [ ] " else "$body\n- [ ] "
                        },
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                        modifier = Modifier.heightIn(min = 48.dp)
                    ) {
                        Icon(Icons.Default.CheckBoxOutlineBlank, contentDescription = null, modifier = Modifier.size(13.dp))
                        Spacer(modifier = Modifier.width(4.dp))
                        Text("Checklist item", fontSize = 11.sp)
                    }
                    if (onExportObsidian != null) {
                        TextButton(onClick = onExportObsidian) {
                            Text("Export to Obsidian", color = Indigo400, fontSize = 12.sp)
                        }
                    }
                }
            }

            HorizontalDivider(color = Zinc800)

            // Footer
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.End,
                verticalAlignment = Alignment.CenterVertically
            ) {
                TextButton(onClick = onDismiss) { Text("Cancel", color = Zinc400) }
                Spacer(modifier = Modifier.width(8.dp))
                Button(
                    onClick = { onSave(title.trim(), body, color, pinned) },
                    enabled = title.isNotBlank() || body.isNotBlank(),
                    colors = ButtonDefaults.buttonColors(containerColor = Indigo600)
                ) { Text("Save") }
            }
        }
    }
}
