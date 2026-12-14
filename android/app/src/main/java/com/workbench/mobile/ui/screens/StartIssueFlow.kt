package com.workbench.mobile.ui.screens

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.workbench.mobile.GithubIssueRef
import com.workbench.mobile.api.ProjectRecord
import com.workbench.mobile.api.WorkbenchApi
import com.workbench.mobile.matchProjectByRepo
import com.workbench.mobile.ui.FilterChipPill
import com.workbench.mobile.ui.Indigo500
import com.workbench.mobile.ui.Zinc100
import com.workbench.mobile.ui.Zinc400
import com.workbench.mobile.ui.Zinc900
import com.workbench.mobile.ui.wbTextFieldColors
import kotlinx.coroutines.launch

/**
 * Confirm-and-start flow for implement-issue. With [initialRef] (shared GitHub issue URL) it
 * jumps straight to the confirm step; without it (launcher shortcut) it first asks for a
 * project and an issue number.
 */
@Composable
fun StartIssueFlow(
    api: WorkbenchApi,
    projects: List<ProjectRecord>,
    initialRef: GithubIssueRef?,
    onDismiss: () -> Unit,
    onStarted: (runId: String) -> Unit,
    onToast: (String) -> Unit
) {
    val scope = rememberCoroutineScope()
    val matched = initialRef?.let { ref -> matchProjectByRepo(projects, ref) { it.githubRepo } }
    var projectId by remember(initialRef, matched?.id) { mutableStateOf(matched?.id) }
    var numberText by remember(initialRef) { mutableStateOf(initialRef?.number?.toString().orEmpty()) }
    var confirming by remember(initialRef) { mutableStateOf(initialRef != null) }
    var launching by remember { mutableStateOf(false) }

    val number = numberText.trim().toIntOrNull()?.takeIf { it > 0 }
    val project = projects.firstOrNull { it.id == projectId }

    fun start() {
        val p = project ?: return
        val n = number ?: return
        if (launching) return
        launching = true
        scope.launch {
            val repo = initialRef?.slug ?: p.githubRepo
            val title = runCatching { api.issueDetail(p.id, n, repo).title }.getOrNull()
            runCatching {
                api.createRun(
                    prompt = "/blubird:implement-issue $n",
                    projectId = p.id,
                    skillId = "implement-issue",
                    title = if (title.isNullOrBlank()) "#$n" else "#$n $title",
                    issueNumber = n,
                    githubRepo = repo
                )
            }.onSuccess { run ->
                launching = false
                onToast("Started #$n")
                onStarted(run.id)
            }.onFailure {
                launching = false
                onToast(it.message ?: "Failed")
            }
        }
    }

    if (confirming) {
        AlertDialog(
            onDismissRequest = { if (!launching) onDismiss() },
            containerColor = Zinc900,
            titleContentColor = Zinc100,
            textContentColor = Zinc400,
            title = {
                Text(
                    "Start implement-issue #${number ?: "?"} in ${project?.name ?: "…"}",
                    fontSize = 16.sp,
                    fontWeight = FontWeight.SemiBold
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (project == null) {
                        Text(
                            if (projects.isEmpty()) "Projects are still loading."
                            else "No Workbench project has ${initialRef?.slug ?: "this repo"} as its GitHub remote. Pick one:",
                            fontSize = 12.sp
                        )
                        ProjectChips(projects, projectId) { projectId = it }
                    } else {
                        Text(
                            "Runs /blubird:implement-issue ${number ?: "?"} on ${initialRef?.slug ?: project.githubRepo ?: project.path}.",
                            fontSize = 12.sp
                        )
                    }
                }
            },
            confirmButton = {
                Button(
                    onClick = { start() },
                    enabled = !launching && project != null && number != null,
                    colors = ButtonDefaults.buttonColors(containerColor = Indigo500)
                ) { Text(if (launching) "Starting…" else "Start", fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
            },
            dismissButton = {
                TextButton(onClick = onDismiss, enabled = !launching) { Text("Cancel", color = Zinc400) }
            }
        )
    } else {
        AlertDialog(
            onDismissRequest = onDismiss,
            containerColor = Zinc900,
            titleContentColor = Zinc100,
            textContentColor = Zinc400,
            title = { Text("Start issue", fontSize = 16.sp, fontWeight = FontWeight.SemiBold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    ProjectChips(projects, projectId) { projectId = it }
                    OutlinedTextField(
                        value = numberText,
                        onValueChange = { numberText = it.filter(Char::isDigit).take(7) },
                        label = { Text("Issue number") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        colors = wbTextFieldColors(),
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = { confirming = true },
                    enabled = project != null && number != null,
                    colors = ButtonDefaults.buttonColors(containerColor = Indigo500)
                ) { Text("Next", fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
            },
            dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel", color = Zinc400) } }
        )
    }
}

@Composable
private fun ProjectChips(projects: List<ProjectRecord>, selectedId: String?, onSelect: (String) -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        projects.forEach { p ->
            FilterChipPill(p.name.ifBlank { p.path.substringAfterLast('/') }, selectedId == p.id) { onSelect(p.id) }
        }
    }
    if (projects.isEmpty()) Spacer(modifier = Modifier.height(1.dp))
}
