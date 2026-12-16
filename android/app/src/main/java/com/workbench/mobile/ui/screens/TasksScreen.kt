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
import androidx.compose.foundation.layout.PaddingValues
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
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.CheckBox
import androidx.compose.material.icons.filled.CheckBoxOutlineBlank
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.workbench.mobile.api.ProjectRecord
import com.workbench.mobile.api.TskReminder
import com.workbench.mobile.api.TskTask
import com.workbench.mobile.api.WorkbenchApi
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
import com.workbench.mobile.ui.Rose400
import com.workbench.mobile.ui.SectionLabel
import com.workbench.mobile.ui.Sky400
import com.workbench.mobile.ui.StatusPill
import com.workbench.mobile.ui.WbCard
import com.workbench.mobile.ui.Zinc100
import com.workbench.mobile.ui.Zinc200
import com.workbench.mobile.ui.Zinc400
import com.workbench.mobile.ui.Zinc500
import com.workbench.mobile.ui.Zinc700
import com.workbench.mobile.ui.Zinc800
import com.workbench.mobile.ui.Zinc900
import com.workbench.mobile.ui.Zinc950
import com.workbench.mobile.ui.VoiceOutlinedTextField
import com.workbench.mobile.ui.wbTextFieldColors
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private fun tskStatusColor(status: String): Color = when (status.lowercase()) {
    "open" -> Zinc400
    "ready" -> Indigo400
    "started" -> Emerald400
    "blocked" -> Amber400
    "review" -> Sky400
    "done" -> Zinc500
    else -> Zinc400
}

private fun tskProjectLabel(project: String?): String {
    val p = project?.trim().orEmpty()
    if (p.isEmpty()) return "desk"
    return p.substringAfterLast('/').ifBlank { p }
}

private fun tskSummary(task: TskTask): String? = when (task.status.lowercase()) {
    "blocked" -> task.block?.why?.takeIf { it.isNotBlank() } ?: task.block?.needs?.takeIf { it.isNotBlank() }
    "review" -> task.review?.done?.takeIf { it.isNotBlank() }
    else -> task.notes?.lineSequence()?.firstOrNull { it.isNotBlank() }?.trim()
}

@Composable
fun TasksScreen(
    api: WorkbenchApi,
    selectedProjectId: String? = null,
    onToast: (String) -> Unit
) {
    val scope = rememberCoroutineScope()
    var filter by remember { mutableStateOf("all") }
    var tasks by remember(api.baseUrl) { mutableStateOf(api.peekCache<List<TskTask>>("/api/tsk/tasks?scope=all").orEmpty()) }
    var doneTasks by remember(api.baseUrl) { mutableStateOf(api.peekCache<List<TskTask>>("/api/tsk/tasks?scope=done").orEmpty()) }
    var doneLoaded by remember(api.baseUrl) { mutableStateOf(doneTasks.isNotEmpty()) }
    var repoProjects by remember(api.baseUrl) {
        mutableStateOf(api.peekCache<List<ProjectRecord>>("/api/projects").orEmpty().filter { it.kind == "repo" })
    }
    var selectedTask by remember { mutableStateOf<TskTask?>(null) }
    var loading by remember(api.baseUrl) { mutableStateOf(tasks.isEmpty()) }
    var error by remember { mutableStateOf<String?>(null) }
    var showCreate by remember { mutableStateOf(false) }

    fun load(includeDone: Boolean = filter == "done") {
        scope.launch {
            loading = true
            runCatching { api.listTskTasks("all") }
                .onSuccess { tasks = it; error = null }
                .onFailure { error = it.message }
            if (includeDone) {
                runCatching { api.listTskTasks("done") }
                    .onSuccess { doneTasks = it; doneLoaded = true }
            }
            loading = false
        }
    }

    LaunchedEffect(api.baseUrl) {
        load(includeDone = false)
        runCatching { api.listProjects() }
            .onSuccess { list -> repoProjects = list.filter { it.kind == "repo" } }
    }

    LaunchedEffect(filter) {
        if (filter == "done" && !doneLoaded) {
            load(includeDone = true)
        }
    }

    if (selectedTask != null) {
        TaskDetailView(
            api = api,
            initialTask = selectedTask!!,
            onBack = { selectedTask = null; load() },
            onToast = onToast
        )
        return
    }

    val liveTasks = remember(tasks) { tasks.filter { it.status != "done" } }
    val filtered = remember(filter, liveTasks, doneTasks) {
        when (filter) {
            "active" -> liveTasks.filter { it.status in listOf("started", "ready", "open") }
            "blocked" -> liveTasks.filter { it.status == "blocked" }
            "review" -> liveTasks.filter { it.status == "review" }
            "done" -> doneTasks
            else -> liveTasks
        }
    }
    val existingThreads = remember(tasks) {
        tasks.mapNotNull { it.thread?.trim()?.takeIf { t -> t.isNotEmpty() } }.distinct().sorted()
    }

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = WbSpace.lg, vertical = WbSpace.sm),
            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(
                modifier = Modifier
                    .weight(1f)
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
            ) {
                FilterChipPill("All (${liveTasks.size})", filter == "all") { filter = "all" }
                FilterChipPill("Active", filter == "active") { filter = "active" }
                FilterChipPill("Blocked", filter == "blocked") { filter = "blocked" }
                FilterChipPill("Review", filter == "review") { filter = "review" }
                FilterChipPill(
                    if (doneLoaded) "Done (${doneTasks.size})" else "Done",
                    filter == "done"
                ) { filter = "done" }
            }
            IconButton(
                onClick = { load(includeDone = filter == "done" || doneLoaded) },
                modifier = Modifier.size(48.dp)
            ) {
                Icon(Icons.Default.Refresh, contentDescription = "Refresh", tint = Zinc400, modifier = Modifier.size(18.dp))
            }
            Button(
                onClick = { showCreate = true },
                shape = WbRadius.Small,
                contentPadding = PaddingValues(horizontal = WbSpace.sm, vertical = WbSpace.sm),
                colors = ButtonDefaults.buttonColors(containerColor = Indigo500),
                modifier = Modifier.heightIn(min = 48.dp)
            ) {
                Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(15.dp))
                Spacer(modifier = Modifier.width(WbSpace.xs))
                Text("New task", fontSize = WbType.Body, fontWeight = WbType.Strong)
            }
        }

        LazyColumn(
            modifier = Modifier
                .weight(1f)
                .padding(horizontal = WbSpace.lg),
            verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
        ) {
            if (error != null) item { ErrorBanner(error!!, onRetry = { load(includeDone = filter == "done" || doneLoaded) }) }
            if (loading && filtered.isEmpty()) item { LoadingBox("Loading tasks…") }
            else if (filtered.isEmpty()) item {
                EmptyBox(
                    "No tasks here",
                    "Tasks you or agents create show up in this list.",
                    icon = Icons.Default.CheckCircle,
                    actionLabel = "New task",
                    onAction = { showCreate = true }
                )
            }
            else {
                items(filtered, key = { it.number }) { task ->
                    val summary = tskSummary(task)
                    WbCard(onClick = { selectedTask = task }) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.Top
                        ) {
                            Row(
                                modifier = Modifier.weight(1f),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = "T${task.number}",
                                    color = Indigo400,
                                    fontSize = WbType.Caption,
                                    fontFamily = FontFamily.Monospace,
                                    fontWeight = WbType.Strong
                                )
                                Spacer(modifier = Modifier.width(WbSpace.sm))
                                Text(
                                    text = task.title,
                                    color = Zinc100,
                                    fontSize = WbType.Body,
                                    fontWeight = WbType.Strong,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f)
                                )
                            }
                            Spacer(modifier = Modifier.width(WbSpace.sm))
                            StatusPill(task.status, color = tskStatusColor(task.status))
                        }
                        if (!summary.isNullOrBlank()) {
                            Spacer(modifier = Modifier.height(WbSpace.xs))
                            Text(
                                text = summary,
                                color = Zinc400,
                                fontSize = WbType.Caption,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                        Spacer(modifier = Modifier.height(WbSpace.xs))
                        val meta = buildList {
                            add(tskProjectLabel(task.project))
                            task.thread?.takeIf { it.isNotBlank() }?.let { add("#$it") }
                            task.assignee?.takeIf { it.isNotBlank() }?.let { add("@$it") }
                            val total = task.stepsTotal ?: task.steps?.size ?: 0
                            if (total > 0) add("steps ${task.stepsDone ?: 0}/$total")
                            task.due?.takeIf { it.isNotBlank() }?.let { add("due $it") }
                        }.joinToString(" · ")
                        Text(
                            text = meta,
                            color = Zinc500,
                            fontSize = WbType.Caption,
                            fontFamily = FontFamily.Monospace
                        )
                    }
                }
            }
            item { Spacer(modifier = Modifier.height(WbSpace.lg)) }
        }
    }

    if (showCreate) {
        val defaultProjectPath = remember(selectedProjectId, repoProjects) {
            repoProjects.firstOrNull { it.id == selectedProjectId }?.path.orEmpty()
        }
        NewTaskDialog(
            api = api,
            repoProjects = repoProjects,
            initialProjectPath = defaultProjectPath,
            existingThreads = existingThreads,
            onDismiss = { showCreate = false },
            onCreated = {
                showCreate = false
                onToast("Task created")
                load()
            }
        )
    }
}

@Composable
private fun NewTaskDialog(
    api: WorkbenchApi,
    repoProjects: List<ProjectRecord>,
    initialProjectPath: String = "",
    existingThreads: List<String>,
    onDismiss: () -> Unit,
    onCreated: () -> Unit
) {
    val scope = rememberCoroutineScope()
    var title by remember { mutableStateOf("") }
    var notes by remember { mutableStateOf("") }
    var selectedProjectPath by remember { mutableStateOf(initialProjectPath) }
    var thread by remember { mutableStateOf("") }
    var projectTouched by remember { mutableStateOf(false) }
    var threadTouched by remember { mutableStateOf(false) }
    var suggestedLabels by remember { mutableStateOf<List<String>>(emptyList()) }
    var showProjectPicker by remember { mutableStateOf(false) }
    var projectQuery by remember { mutableStateOf("") }
    var creating by remember { mutableStateOf(false) }
    var submitError by remember { mutableStateOf<String?>(null) }

    // Ask jev for project/thread suggestions once title stops changing for 600ms
    LaunchedEffect(title) {
        val trimmed = title.trim()
        if (trimmed.length < 4) return@LaunchedEffect
        delay(600)
        runCatching { api.suggestTskTask(trimmed, notes.trim().ifBlank { null }) }
            .onSuccess { sg ->
                if (sg == null) return@onSuccess
                val labels = mutableListOf<String>()
                if (!sg.project.isNullOrBlank() && !projectTouched && repoProjects.any { it.path == sg.project }) {
                    selectedProjectPath = sg.project
                    labels.add("project")
                }
                if (!sg.thread.isNullOrBlank() && !threadTouched) {
                    thread = sg.thread
                    labels.add("thread")
                }
                if (labels.isNotEmpty()) suggestedLabels = labels
            }
    }

    val selectedProjectName = remember(selectedProjectPath, repoProjects) {
        if (selectedProjectPath.isBlank()) "Desk (no project)"
        else repoProjects.firstOrNull { it.path == selectedProjectPath }?.name ?: tskProjectLabel(selectedProjectPath)
    }

    Dialog(
        onDismissRequest = { if (!creating) onDismiss() },
        properties = DialogProperties(usePlatformDefaultWidth = false)
    ) {
        Surface(
            modifier = Modifier
                .fillMaxWidth(0.94f)
                .clip(WbRadius.Large)
                .border(1.dp, Zinc800, WbRadius.Large),
            color = Zinc900
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(WbSpace.lg),
                verticalArrangement = Arrangement.spacedBy(WbSpace.md)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "New task",
                        color = Zinc100,
                        fontSize = WbType.Heading,
                        fontWeight = WbType.Strong,
                        modifier = Modifier.semantics { heading() }
                    )
                    IconButton(
                        onClick = { if (!creating) onDismiss() },
                        modifier = Modifier.size(48.dp)
                    ) {
                        Icon(Icons.Default.Close, contentDescription = "Close", tint = Zinc400, modifier = Modifier.size(18.dp))
                    }
                }

                if (submitError != null) {
                    ErrorBanner(submitError!!)
                }

                VoiceOutlinedTextField(
                    value = title,
                    onValueChange = { title = it; submitError = null },
                    placeholder = { Text("Task title", fontSize = WbType.Body) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )

                VoiceOutlinedTextField(
                    value = notes,
                    onValueChange = { notes = it },
                    placeholder = { Text("Notes (optional)", fontSize = WbType.Body) },
                    minLines = 3,
                    maxLines = 6,
                    modifier = Modifier.fillMaxWidth()
                )

                // Project picker
                Column(verticalArrangement = Arrangement.spacedBy(WbSpace.xs)) {
                    Text("Project", color = Zinc400, fontSize = WbType.Caption, fontWeight = WbType.Regular)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(WbRadius.Small)
                            .background(Zinc950)
                            .border(1.dp, if (showProjectPicker) Indigo500 else Zinc800, WbRadius.Small)
                            .minimumInteractiveComponentSize()
                            .clickable(role = Role.Button) { showProjectPicker = !showProjectPicker }
                            .padding(horizontal = WbSpace.md, vertical = WbSpace.md),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = selectedProjectName,
                                color = Zinc100,
                                fontSize = WbType.Body,
                                fontWeight = WbType.Regular,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            if (selectedProjectPath.isNotBlank()) {
                                Text(
                                    text = selectedProjectPath,
                                    color = Zinc500,
                                    fontSize = WbType.Caption,
                                    fontFamily = FontFamily.Monospace,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                        }
                        Icon(
                            Icons.Default.ExpandMore,
                            contentDescription = null,
                            tint = Zinc400,
                            modifier = Modifier.size(18.dp)
                        )
                    }

                    if (showProjectPicker) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(WbRadius.Small)
                                .background(Zinc950)
                                .border(1.dp, Zinc800, WbRadius.Small)
                                .padding(WbSpace.sm),
                            verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
                        ) {
                            OutlinedTextField(
                                value = projectQuery,
                                onValueChange = { projectQuery = it },
                                placeholder = { Text("Search projects…", fontSize = WbType.Caption) },
                                leadingIcon = {
                                    Icon(Icons.Default.Search, contentDescription = null, tint = Zinc500, modifier = Modifier.size(16.dp))
                                },
                                singleLine = true,
                                colors = wbTextFieldColors(),
                                modifier = Modifier.fillMaxWidth()
                            )
                            val q = projectQuery.trim().lowercase()
                            val filteredProjects = remember(q, repoProjects) {
                                if (q.isEmpty()) repoProjects
                                else repoProjects.filter {
                                    it.name.lowercase().contains(q) || it.path.lowercase().contains(q)
                                }
                            }
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(max = 180.dp)
                                    .verticalScroll(rememberScrollState()),
                                verticalArrangement = Arrangement.spacedBy(WbSpace.xxs)
                            ) {
                                if (q.isEmpty() || "desk".contains(q)) {
                                    ProjectOptionRow(
                                        name = "Desk (no project)",
                                        path = null,
                                        selected = selectedProjectPath.isBlank(),
                                        onClick = {
                                            selectedProjectPath = ""
                                            projectTouched = true
                                            suggestedLabels = suggestedLabels.filterNot { it == "project" }
                                            showProjectPicker = false
                                            projectQuery = ""
                                        }
                                    )
                                }
                                filteredProjects.forEach { proj ->
                                    ProjectOptionRow(
                                        name = proj.name,
                                        path = proj.path,
                                        selected = selectedProjectPath == proj.path,
                                        onClick = {
                                            selectedProjectPath = proj.path
                                            projectTouched = true
                                            suggestedLabels = suggestedLabels.filterNot { it == "project" }
                                            showProjectPicker = false
                                            projectQuery = ""
                                        }
                                    )
                                }
                            }
                        }
                    }
                }

                // Thread field + existing thread quick chips
                Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                    OutlinedTextField(
                        value = thread,
                        onValueChange = {
                            thread = it
                            threadTouched = true
                            suggestedLabels = suggestedLabels.filterNot { l -> l == "thread" }
                        },
                        placeholder = { Text("Thread (optional)", fontSize = WbType.Body) },
                        prefix = { Text("#", color = Zinc500, fontSize = WbType.Body) },
                        singleLine = true,
                        colors = wbTextFieldColors(),
                        modifier = Modifier.fillMaxWidth()
                    )
                    if (existingThreads.isNotEmpty()) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                        ) {
                            existingThreads.take(8).forEach { t ->
                                FilterChipPill("#$t", thread == t) {
                                    thread = if (thread == t) "" else t
                                    threadTouched = true
                                    suggestedLabels = suggestedLabels.filterNot { l -> l == "thread" }
                                }
                            }
                        }
                    }
                }

                if (suggestedLabels.isNotEmpty()) {
                    Text(
                        text = "Suggested by jev: ${suggestedLabels.joinToString(" + ")}",
                        color = Indigo400,
                        fontSize = WbType.Caption,
                        fontStyle = FontStyle.Italic
                    )
                }

                HorizontalDivider(color = Zinc800)

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.End,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    TextButton(
                        onClick = { if (!creating) onDismiss() },
                        enabled = !creating
                    ) {
                        Text("Cancel", color = Zinc400, fontSize = WbType.Body)
                    }
                    Spacer(modifier = Modifier.width(WbSpace.sm))
                    Button(
                        onClick = {
                            if (creating || title.isBlank()) return@Button
                            creating = true
                            submitError = null
                            scope.launch {
                                runCatching {
                                    api.createTskTask(
                                        title = title.trim(),
                                        notes = notes.trim().ifBlank { null },
                                        project = selectedProjectPath.ifBlank { null },
                                        desk = selectedProjectPath.isBlank(),
                                        thread = thread.trim().ifBlank { null }
                                    )
                                }.onSuccess {
                                    creating = false
                                    onCreated()
                                }.onFailure {
                                    creating = false
                                    submitError = it.message ?: "Failed to create task"
                                }
                            }
                        },
                        enabled = !creating && title.isNotBlank(),
                        shape = WbRadius.Small,
                        colors = ButtonDefaults.buttonColors(containerColor = Indigo500)
                    ) {
                        Text(if (creating) "Creating…" else "Create", fontSize = WbType.Body, fontWeight = WbType.Strong)
                    }
                }
            }
        }
    }
}

@Composable
private fun ProjectOptionRow(
    name: String,
    path: String?,
    selected: Boolean,
    onClick: () -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(WbRadius.Small)
            .background(if (selected) Indigo500.copy(alpha = 0.16f) else Color.Transparent)
            .minimumInteractiveComponentSize()
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = WbSpace.sm, vertical = WbSpace.sm),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = name,
                color = if (selected) Indigo400 else Zinc100,
                fontSize = WbType.Body,
                fontWeight = if (selected) WbType.Strong else WbType.Regular,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            if (!path.isNullOrBlank()) {
                Text(
                    text = path,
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

@Composable
private fun TaskDetailView(
    api: WorkbenchApi,
    initialTask: TskTask,
    onBack: () -> Unit,
    onToast: (String) -> Unit
) {
    BackHandler { onBack() }

    val scope = rememberCoroutineScope()
    val number = initialTask.number
    var task by remember { mutableStateOf<TskTask>(initialTask) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var newStep by remember { mutableStateOf("") }
    var reply by remember { mutableStateOf("") }
    var sendToAgent by remember { mutableStateOf(true) }
    var reminders by remember { mutableStateOf<List<TskReminder>>(emptyList()) }
    var reminderNote by remember { mutableStateOf("") }
    var composerOpen by remember { mutableStateOf(false) }

    fun load() {
        scope.launch {
            runCatching { api.getTskTask(number) }
                .onSuccess { task = it; error = null }
                .onFailure { error = it.message ?: "Failed to load task" }
            runCatching { api.listTskReminders(number) }.onSuccess { reminders = it }
        }
    }

    fun act(successMsg: String? = null, block: suspend () -> Unit) {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            runCatching { block() }
                .onSuccess {
                    if (successMsg != null) onToast(successMsg)
                    load()
                }
                .onFailure { error = it.message ?: "Action failed" }
            busy = false
        }
    }

    LaunchedEffect(api.baseUrl, number) { load() }

    val t = task
    val block = if (t.status == "blocked") t.block else null
    val review = if (t.status == "review") t.review else null

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = WbSpace.sm, vertical = WbSpace.sm),
            verticalAlignment = Alignment.CenterVertically
        ) {
            IconButton(onClick = onBack) {
                Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back", tint = Zinc100)
            }
            Column(modifier = Modifier.weight(1f)) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = "T$number",
                        color = Indigo400,
                        fontSize = WbType.Caption,
                        fontFamily = FontFamily.Monospace,
                        fontWeight = WbType.Strong
                    )
                    StatusPill(t.status, color = tskStatusColor(t.status))
                    Text(
                        text = tskProjectLabel(t.project),
                        color = Zinc500,
                        fontSize = WbType.Caption,
                        fontFamily = FontFamily.Monospace
                    )
                    t.thread?.takeIf { it.isNotBlank() }?.let {
                        Text("#$it", color = Zinc500, fontSize = WbType.Caption, fontFamily = FontFamily.Monospace)
                    }
                }
                Text(
                    text = t.title,
                    color = Zinc100,
                    fontSize = WbType.Body,
                    fontWeight = WbType.Strong,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
            }
            Spacer(modifier = Modifier.width(WbSpace.sm))
            OutlinedButton(
                enabled = !busy,
                contentPadding = PaddingValues(horizontal = WbSpace.sm, vertical = WbSpace.xs),
                onClick = { act("Dispatched T$number") { api.dispatchTskTask(number) } }
            ) {
                Icon(Icons.Default.PlayArrow, contentDescription = null, modifier = Modifier.size(14.dp))
                Spacer(modifier = Modifier.width(WbSpace.xs))
                Text("Dispatch", fontSize = WbType.Body)
            }
        }

        LazyColumn(
            modifier = Modifier
                .weight(1f)
                .padding(horizontal = WbSpace.lg),
            verticalArrangement = Arrangement.spacedBy(WbSpace.md)
        ) {
            if (error != null) item { ErrorBanner(error!!, onRetry = { load() }) }

            item {
                SectionLabel("Status")
                Row(
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                ) {
                    listOf("open", "ready", "started", "blocked", "review", "done").forEach { st ->
                        FilterChipPill(st, t.status == st) {
                            act("Status → $st") { api.updateTskStatus(number, st) }
                        }
                    }
                }
            }

            if (block != null) {
                item {
                    WbCard(borderColor = Amber400.copy(alpha = 0.6f)) {
                        Text(
                            text = "BLOCKED" + (block.on?.let { " · WAITS ON $it" } ?: ""),
                            color = Amber400,
                            fontSize = WbType.Caption,
                            fontWeight = WbType.Strong
                        )
                        block.why?.takeIf { it.isNotBlank() }?.let {
                            Spacer(modifier = Modifier.height(WbSpace.xs))
                            Text(it, color = Zinc100, fontSize = WbType.Body)
                        }
                        block.needs?.takeIf { it.isNotBlank() }?.let {
                            Spacer(modifier = Modifier.height(WbSpace.xs))
                            Text("Needs: $it", color = Zinc400, fontSize = WbType.Caption)
                        }
                        block.replies.orEmpty().forEach { r ->
                            Spacer(modifier = Modifier.height(WbSpace.sm))
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(WbRadius.Small)
                                    .background(Zinc950)
                                    .border(1.dp, Zinc800, WbRadius.Small)
                                    .padding(horizontal = WbSpace.sm, vertical = WbSpace.sm)
                            ) {
                                Text("${r.by}: ${r.text}", color = Zinc200, fontSize = WbType.Caption)
                            }
                        }
                        if (!block.options.isNullOrEmpty()) {
                            Spacer(modifier = Modifier.height(WbSpace.sm))
                            Row(
                                modifier = Modifier.horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                            ) {
                                block.options.forEach { opt ->
                                    OutlinedButton(
                                        enabled = !busy,
                                        contentPadding = PaddingValues(horizontal = WbSpace.sm, vertical = WbSpace.xs),
                                        onClick = {
                                            act("Answered & resumed") {
                                                api.replyTskTask(number, opt, send = sendToAgent, resume = true)
                                            }
                                        }
                                    ) {
                                        Text(opt, color = Amber400, fontSize = WbType.Caption)
                                    }
                                }
                            }
                        }
                    }
                }
            }

            if (review != null) {
                item {
                    WbCard(borderColor = Sky400.copy(alpha = 0.6f)) {
                        Text(
                            text = "REVIEW ROUND ${review.round ?: 1}" + (review.on?.let { " · ON $it" } ?: ""),
                            color = Sky400,
                            fontSize = WbType.Caption,
                            fontWeight = WbType.Strong
                        )
                        review.done?.takeIf { it.isNotBlank() }?.let {
                            Spacer(modifier = Modifier.height(WbSpace.xs))
                            Text(it, color = Zinc100, fontSize = WbType.Body)
                        }
                        review.checks.orEmpty().forEachIndexed { idx, chk ->
                            Spacer(modifier = Modifier.height(WbSpace.sm))
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(WbRadius.Small)
                                    .background(Zinc950)
                                    .border(1.dp, Zinc800, WbRadius.Small)
                                    .padding(WbSpace.sm),
                                verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    val dotColor = when (chk.state) {
                                        "passed" -> Emerald400
                                        "failed" -> Rose400
                                        else -> Zinc500
                                    }
                                    StatusPill(chk.state, color = dotColor)
                                    Spacer(modifier = Modifier.width(WbSpace.sm))
                                    Text(chk.text, color = Zinc200, fontSize = WbType.Caption, modifier = Modifier.weight(1f))
                                }
                                Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                                    listOf("passed", "failed", "open").forEach { st ->
                                        FilterChipPill(st, chk.state == st) {
                                            if (!busy && chk.state != st) {
                                                act("Check #${idx + 1} → $st") {
                                                    api.setTskCheck(number, idx + 1, st)
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        review.next?.takeIf { it.isNotBlank() }?.let {
                            Spacer(modifier = Modifier.height(WbSpace.sm))
                            Text("Next: $it", color = Zinc400, fontSize = WbType.Caption)
                        }
                        review.feedback.orEmpty().forEach { fb ->
                            Spacer(modifier = Modifier.height(WbSpace.sm))
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(WbRadius.Small)
                                    .background(Zinc950)
                                    .border(1.dp, Zinc800, WbRadius.Small)
                                    .padding(horizontal = WbSpace.sm, vertical = WbSpace.sm)
                            ) {
                                Text("${fb.by}: ${fb.text}", color = Zinc200, fontSize = WbType.Caption)
                            }
                        }
                        Spacer(modifier = Modifier.height(WbSpace.sm))
                        Button(
                            enabled = !busy,
                            onClick = { act("Approved (done)") { api.updateTskStatus(number, "done") } },
                            shape = WbRadius.Small,
                            colors = ButtonDefaults.buttonColors(containerColor = Emerald400, contentColor = Zinc950)
                        ) {
                            Text("Approve (done)", fontSize = WbType.Caption, fontWeight = WbType.Strong)
                        }
                    }
                }
            }

            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Box(modifier = Modifier.weight(1f)) { SectionLabel("Reminders") }
                    if (!composerOpen) {
                        TextButton(enabled = t.status != "done", onClick = { composerOpen = true }) {
                            Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(14.dp))
                            Spacer(modifier = Modifier.width(WbSpace.xs))
                            Text("Remind me", fontSize = WbType.Caption)
                        }
                    }
                }
                reminders.forEach { r ->
                    val due = r.state == "due"
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(WbRadius.Small)
                            .background(if (due) Amber400.copy(alpha = 0.10f) else Color.Transparent)
                            .padding(start = WbSpace.sm),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        if (due) {
                            Text(
                                "Due",
                                color = Amber400,
                                fontSize = WbType.Caption,
                                fontWeight = WbType.Strong,
                                modifier = Modifier
                                    .clip(WbRadius.Small)
                                    .background(Amber400.copy(alpha = 0.2f))
                                    .padding(horizontal = WbSpace.sm, vertical = WbSpace.xxs)
                            )
                        } else {
                            Text(reminderTimeLabel(r.remindAt), color = Zinc100, fontSize = WbType.Caption, fontWeight = WbType.Regular)
                        }
                        Spacer(modifier = Modifier.width(WbSpace.sm))
                        Text(
                            text = r.note.ifBlank { if (due) reminderTimeLabel(r.remindAt) else "" } +
                                if (r.state == "snoozed") " (snoozed)" else "",
                            color = if (due) Zinc100 else Zinc400,
                            fontSize = WbType.Caption,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f)
                        )
                        if (due) {
                            TextButton(enabled = !busy, onClick = { act("Snoozed 1h") { api.snoozeAttention("reminder:${r.id}", 60) } }) {
                                Text("Snooze", fontSize = WbType.Caption, color = Zinc400)
                            }
                            TextButton(enabled = !busy, onClick = { act("Reminder done") { api.dismissAttention("reminder:${r.id}") } }) {
                                Text("Done", fontSize = WbType.Caption, color = Zinc400)
                            }
                        } else {
                            IconButton(enabled = !busy, onClick = { act("Reminder deleted") { api.deleteTskReminder(r.id) } }) {
                                Icon(Icons.Default.Delete, contentDescription = "Delete reminder", tint = Zinc500, modifier = Modifier.size(18.dp))
                            }
                        }
                    }
                }
                if (reminders.isEmpty() && !composerOpen) {
                    Text(
                        if (t.status == "done") "Done tasks can't get new reminders."
                        else "None set. When one is due you get a desktop and phone alert.",
                        color = Zinc500,
                        fontSize = WbType.Caption
                    )
                }
                if (composerOpen) {
                    Spacer(modifier = Modifier.height(WbSpace.sm))
                    WbCard {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            OutlinedTextField(
                                value = reminderNote,
                                onValueChange = { reminderNote = it.take(300) },
                                placeholder = { Text("What should it say? (optional)", fontSize = WbType.Caption) },
                                singleLine = true,
                                modifier = Modifier.weight(1f)
                            )
                            IconButton(onClick = { composerOpen = false; reminderNote = "" }) {
                                Icon(Icons.Default.Close, contentDescription = "Cancel", tint = Zinc400)
                            }
                        }
                        Spacer(modifier = Modifier.height(WbSpace.sm))
                        Row(
                            modifier = Modifier.horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
                        ) {
                            reminderPresets().forEach { (label, at) ->
                                OutlinedButton(
                                    enabled = !busy,
                                    contentPadding = PaddingValues(horizontal = WbSpace.sm, vertical = WbSpace.xs),
                                    onClick = {
                                        val note = reminderNote.trim()
                                        act("Reminder set") {
                                            api.createTskReminder(number, at(), note)
                                            reminderNote = ""
                                            composerOpen = false
                                        }
                                    }
                                ) { Text(label, fontSize = WbType.Caption) }
                            }
                        }
                    }
                }
            }

            if (!t.notes.isNullOrBlank()) {
                item {
                    WbCard {
                        Text("Notes", color = Zinc400, fontSize = WbType.Caption, fontWeight = WbType.Strong)
                        Spacer(modifier = Modifier.height(WbSpace.xs))
                        MarkdownText(markdown = t.notes)
                    }
                }
            }

            item {
                SectionLabel("Steps")
                WbCard {
                    t.steps.orEmpty().forEach { step ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .wbTapTarget()
                                .clickable(enabled = !busy, role = Role.Checkbox) {
                                    act { api.updateTskStep(number, "toggle", step.shortId) }
                                }
                                .padding(vertical = WbSpace.xs),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Icon(
                                if (step.done) Icons.Default.CheckBox else Icons.Default.CheckBoxOutlineBlank,
                                contentDescription = if (step.done) "Step done" else "Step not done",
                                tint = if (step.done) Emerald400 else Zinc400,
                                modifier = Modifier.size(18.dp)
                            )
                            Spacer(modifier = Modifier.width(WbSpace.sm))
                            Text(
                                text = step.text,
                                color = if (step.done) Zinc500 else Zinc100,
                                fontSize = WbType.Body,
                                textDecoration = if (step.done) TextDecoration.LineThrough else TextDecoration.None
                            )
                        }
                    }
                    Spacer(modifier = Modifier.height(WbSpace.sm))
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(WbSpace.sm),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        VoiceOutlinedTextField(
                            value = newStep,
                            onValueChange = { newStep = it },
                            placeholder = { Text("Add step…", fontSize = WbType.Caption) },
                            singleLine = true,
                            modifier = Modifier.weight(1f)
                        )
                        Button(
                            onClick = {
                                val text = newStep.trim()
                                if (text.isBlank()) return@Button
                                act {
                                    api.updateTskStep(number, "add", text)
                                    newStep = ""
                                }
                            },
                            enabled = !busy && newStep.isNotBlank(),
                            shape = WbRadius.Small,
                            colors = ButtonDefaults.buttonColors(containerColor = Indigo500)
                        ) { Text("Add", fontSize = WbType.Caption) }
                    }
                }
            }

            item {
                SectionLabel("Reply")
                WbCard {
                    VoiceOutlinedTextField(
                        value = reply,
                        onValueChange = { reply = it },
                        placeholder = {
                            Text(
                                if (block != null) "Answer the question…"
                                else if (review != null) "Feedback for the agent…"
                                else "Send reply to task…",
                                fontSize = WbType.Caption
                            )
                        },
                        minLines = 2,
                        modifier = Modifier.fillMaxWidth()
                    )
                    Spacer(modifier = Modifier.height(WbSpace.sm))
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.clickable(role = Role.Checkbox) { sendToAgent = !sendToAgent }
                    ) {
                        Checkbox(
                            checked = sendToAgent,
                            onCheckedChange = { sendToAgent = it },
                            colors = CheckboxDefaults.colors(checkedColor = Indigo500, uncheckedColor = Zinc500)
                        )
                        Text("Send to running agent", color = Zinc400, fontSize = WbType.Caption)
                    }
                    Spacer(modifier = Modifier.height(WbSpace.xs))
                    Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                        Button(
                            onClick = {
                                val text = reply.trim()
                                if (text.isBlank()) return@Button
                                act("Reply sent") {
                                    api.replyTskTask(number, text, send = sendToAgent, resume = false)
                                    reply = ""
                                }
                            },
                            enabled = !busy && reply.isNotBlank(),
                            shape = WbRadius.Small,
                            colors = ButtonDefaults.buttonColors(containerColor = Indigo500)
                        ) { Text("Send reply", fontSize = WbType.Body) }

                        if (block != null || review != null) {
                            OutlinedButton(
                                onClick = {
                                    val text = reply.trim()
                                    if (text.isBlank()) return@OutlinedButton
                                    act("Replied & resumed") {
                                        api.replyTskTask(number, text, send = sendToAgent, resume = true)
                                        reply = ""
                                    }
                                },
                                enabled = !busy && reply.isNotBlank(),
                                shape = WbRadius.Small
                            ) { Text("Reply & Resume", fontSize = WbType.Caption, color = Emerald400) }
                        }
                    }
                }
            }
            item { Spacer(modifier = Modifier.height(WbSpace.lg)) }
        }
    }
}

/** Quick reminder picks as (label, RFC 3339 time). "This evening" only before 17:00. */
private fun reminderPresets(): List<Pair<String, () -> String>> {
    val zone = java.time.ZoneId.systemDefault()
    // OffsetDateTime.toString() drops ":00" seconds, which RFC 3339 needs.
    val fmt = java.time.format.DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ssXXX")
    fun at(days: Long, hour: Int): () -> String = {
        java.time.LocalDate.now(zone).plusDays(days).atTime(hour, 0).atZone(zone).format(fmt)
    }
    return buildList {
        fun inRounded(h: Long): () -> String = {
            val t = java.time.ZonedDateTime.now(zone).plusHours(h).withSecond(0).withNano(0)
            val up = (15 - t.minute % 15) % 15
            t.plusMinutes(up.toLong()).format(fmt)
        }
        add("In 1 hour" to inRounded(1))
        add("In 3 hours" to inRounded(3))
        if (java.time.LocalTime.now(zone).hour < 17) add("This evening" to at(0, 18))
        add("Tomorrow 09:00" to at(1, 9))
        val dow = java.time.LocalDate.now(zone).dayOfWeek.value // Mon=1
        add("Next Monday" to at((8 - dow).toLong(), 9))
    }
}

/** "Today 18:00", "Tomorrow 09:00" or "Mon 21 Dec 09:00" in local time. */
private fun reminderTimeLabel(iso: String): String = runCatching {
    val zone = java.time.ZoneId.systemDefault()
    val t = java.time.OffsetDateTime.parse(iso).atZoneSameInstant(zone)
    val days = java.time.temporal.ChronoUnit.DAYS.between(java.time.LocalDate.now(zone), t.toLocalDate())
    val clock = t.format(java.time.format.DateTimeFormatter.ofPattern("HH:mm"))
    when (days) {
        0L -> "Today $clock"
        1L -> "Tomorrow $clock"
        -1L -> "Yesterday $clock"
        else -> t.format(java.time.format.DateTimeFormatter.ofPattern("EEE d MMM HH:mm"))
    }
}.getOrDefault(iso)
