package com.workbench.mobile.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.workbench.mobile.api.EndDonePreviewItem
import com.workbench.mobile.api.WorkbenchApi
import com.workbench.mobile.ui.Amber400
import com.workbench.mobile.ui.Emerald400
import com.workbench.mobile.ui.ErrorBanner
import com.workbench.mobile.ui.Indigo400
import com.workbench.mobile.ui.Indigo500
import com.workbench.mobile.ui.LoadingBox
import com.workbench.mobile.ui.Rose400
import com.workbench.mobile.ui.Zinc100
import com.workbench.mobile.ui.Zinc400
import com.workbench.mobile.ui.Zinc500
import com.workbench.mobile.ui.Zinc900
import com.workbench.mobile.ui.WbSpace
import com.workbench.mobile.ui.WbType
import kotlinx.coroutines.launch

/**
 * "End done sessions": jev judges every idle/done session first; the user can flip any verdict;
 * nothing ends until Confirm. Mirrors web/src/components/EndDoneModal.tsx.
 */
@Composable
fun EndDoneDialog(
    api: WorkbenchApi,
    onDismiss: () -> Unit,
    onEnded: (Int) -> Unit,
    onToast: (String) -> Unit
) {
    val scope = rememberCoroutineScope()
    var items by remember { mutableStateOf<List<EndDonePreviewItem>?>(null) }
    var selected by remember { mutableStateOf<Set<String>>(emptySet()) }
    var error by remember { mutableStateOf<String?>(null) }
    var submitting by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        try {
            val res = api.endDonePreview().runs
            items = res
            selected = res.filter { it.done }.map { it.runId }.toSet()
        } catch (e: Exception) {
            error = e.message ?: "Failed to judge sessions"
        }
    }

    AlertDialog(
        onDismissRequest = { if (!submitting) onDismiss() },
        containerColor = Zinc900,
        title = { Text("End finished sessions", color = Zinc100, fontSize = WbType.Heading, fontWeight = WbType.Strong) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
                when {
                    error != null -> ErrorBanner(error!!)
                    items == null -> LoadingBox("jev is checking idle sessions…")
                    items!!.isEmpty() -> Text("No idle or finished sessions to end. Sessions that go idle or finish will show up here.", color = Zinc400, fontSize = WbType.Body)
                    else -> {
                        Text(
                            "jev's picks are ticked. Tap a row to change it; nothing ends until you confirm.",
                            color = Zinc400,
                            fontSize = WbType.Caption
                        )
                        LazyColumn(
                            modifier = Modifier.heightIn(max = 420.dp),
                            verticalArrangement = Arrangement.spacedBy(WbSpace.xs)
                        ) {
                            items(items!!, key = { it.runId }) { item ->
                                val checked = item.runId in selected
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable(enabled = !submitting, role = Role.Checkbox) {
                                            selected = if (checked) selected - item.runId else selected + item.runId
                                        }
                                        .heightIn(min = 48.dp)
                                        .padding(vertical = WbSpace.xs),
                                    verticalAlignment = Alignment.Top
                                ) {
                                    Checkbox(
                                        checked = checked,
                                        onCheckedChange = null,
                                        colors = CheckboxDefaults.colors(checkedColor = Indigo500, uncheckedColor = Zinc500)
                                    )
                                    Column(modifier = Modifier.weight(1f).padding(start = WbSpace.sm, top = WbSpace.xxs)) {
                                        Text(
                                            text = item.title.ifBlank { item.runId.take(8) },
                                            color = Zinc100,
                                            fontSize = WbType.Body,
                                            fontWeight = WbType.Strong,
                                            maxLines = 2,
                                            overflow = TextOverflow.Ellipsis
                                        )
                                        val verdict = if (item.done) "done" else "not done"
                                        val pct = (item.confidence * 100).toInt().coerceIn(0, 100)
                                        Text(
                                            text = "jev: $verdict · $pct%",
                                            color = if (item.done) Emerald400 else Amber400,
                                            fontSize = WbType.Caption,
                                            fontWeight = WbType.Strong
                                        )
                                        if (item.reason.isNotBlank()) {
                                            Text(
                                                text = item.reason,
                                                color = Zinc400,
                                                fontSize = WbType.Caption,
                                                maxLines = 3,
                                                overflow = TextOverflow.Ellipsis
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            val count = selected.size
            TextButton(
                enabled = !submitting && count > 0,
                onClick = {
                    val list = items.orEmpty().filter { it.runId in selected }
                    scope.launch {
                        submitting = true
                        try {
                            val res = api.endDone(list.map { it.runId to it.reason.ifBlank { "Ended from mobile" } })
                            val failed = res.results.filter { !it.ended }
                            if (failed.isNotEmpty()) {
                                onToast("Ended ${res.ended}; ${failed.size} failed: ${failed.first().message}")
                            } else {
                                onToast("Ended ${res.ended} session${if (res.ended == 1) "" else "s"}")
                            }
                            onEnded(res.ended)
                        } catch (e: Exception) {
                            error = e.message ?: "Failed to end sessions"
                            submitting = false
                        }
                    }
                }
            ) {
                Text(
                    if (submitting) "Ending…" else "End $count",
                    color = if (count > 0 && !submitting) Rose400 else Zinc500,
                    fontWeight = WbType.Strong
                )
            }
        },
        dismissButton = {
            TextButton(enabled = !submitting, onClick = onDismiss) {
                Text("Cancel", color = Indigo400)
            }
        }
    )
}
