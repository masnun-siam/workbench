package com.workbench.mobile.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import com.workbench.mobile.CoordinatorIssueAction
import com.workbench.mobile.CoordinatorLogic
import com.workbench.mobile.CoordinatorRole
import com.workbench.mobile.api.AgentInfo
import com.workbench.mobile.api.CoordinatorActionResponse
import com.workbench.mobile.api.CoordinatorBlockedAgent
import com.workbench.mobile.api.CoordinatorIssue
import com.workbench.mobile.api.CoordinatorRefine
import com.workbench.mobile.api.CoordinatorRunSummary
import com.workbench.mobile.api.WorkbenchApi
import com.workbench.mobile.ui.Amber400
import com.workbench.mobile.ui.FilterChipPill
import com.workbench.mobile.ui.Indigo400
import com.workbench.mobile.ui.Indigo500
import com.workbench.mobile.ui.Indigo600
import com.workbench.mobile.ui.MarkdownText
import com.workbench.mobile.ui.OnAccent
import com.workbench.mobile.ui.Rose400
import com.workbench.mobile.ui.Sky400
import com.workbench.mobile.ui.WbRadius
import com.workbench.mobile.ui.WbSpace
import com.workbench.mobile.ui.WbType
import com.workbench.mobile.ui.Zinc100
import com.workbench.mobile.ui.Zinc200
import com.workbench.mobile.ui.Zinc400
import com.workbench.mobile.ui.Zinc500
import com.workbench.mobile.ui.Zinc800
import com.workbench.mobile.ui.Zinc900
import com.workbench.mobile.ui.Zinc950
import com.workbench.mobile.ui.wbTextFieldColors

/** One control slot (a card, banner or dialog): whether a request runs, its error, and how to start one. */
internal class CoordControls(
    /** Some request is in flight; only one runs at a time. */
    val busy: Boolean,
    /** The request in flight is this slot's. */
    val running: Boolean,
    val error: String?,
    val run: (call: suspend () -> CoordinatorActionResponse, onOk: () -> Unit) -> Unit
)

/** Chips for the agents `/api/agents` lists (launch forms). */
@Composable
internal fun AgentChips(api: WorkbenchApi, selected: String, onSelect: (String) -> Unit) {
    var agents by remember(api.baseUrl) {
        mutableStateOf(api.peekCache<List<AgentInfo>>("/api/agents") ?: CoordinatorLogic.FALLBACK_AGENTS)
    }
    androidx.compose.runtime.LaunchedEffect(api.baseUrl) {
        runCatching { api.listAgents() }.onSuccess { if (it.isNotEmpty()) agents = it }
    }
    agents.forEach { a ->
        FilterChipPill(a.label.ifBlank { a.id }, selected == a.id) { onSelect(a.id) }
    }
}

/** The agent of one role; "Same as coordinator" unless [allowSame] is off. */
@Composable
internal fun AgentChoice(
    label: String,
    selected: String,
    role: CoordinatorRole,
    agents: List<AgentInfo>,
    engines: List<String>,
    allowSame: Boolean = true,
    onSelect: (String) -> Unit
) {
    // The current value stays visible even when the list no longer offers it.
    val ids = (CoordinatorLogic.roleAgents(role, agents, engines) + selected)
        .distinct()
        .filter { it != CoordinatorLogic.SAME_AGENT }
    ChipRow(label) {
        if (allowSame) {
            FilterChipPill("Same as coordinator", selected == CoordinatorLogic.SAME_AGENT) {
                onSelect(CoordinatorLogic.SAME_AGENT)
            }
        }
        ids.forEach { id ->
            FilterChipPill(CoordinatorLogic.agentLabel(id, agents), selected == id) { onSelect(id) }
        }
    }
}

@Composable
private fun ChipRow(label: String, content: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(WbSpace.xs)) {
        Text(label, color = Zinc400, fontSize = WbType.Caption)
        Row(
            modifier = Modifier.horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)
        ) { content() }
    }
}

@Composable
internal fun SettingCheckbox(label: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clickable(role = Role.Checkbox) { onChange(!checked) }
    ) {
        Checkbox(
            checked = checked,
            onCheckedChange = onChange,
            colors = CheckboxDefaults.colors(checkedColor = Indigo500, uncheckedColor = Zinc500)
        )
        Text(label, color = Zinc200, fontSize = WbType.Caption)
    }
}

@Composable
private fun ActionButton(label: String, enabled: Boolean, onClick: () -> Unit) {
    OutlinedButton(onClick = onClick, enabled = enabled, modifier = Modifier.heightIn(min = 48.dp)) {
        Text(label, fontSize = WbType.Caption)
    }
}

@Composable
private fun ControlStatus(controls: CoordControls) {
    if (controls.running) {
        CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 1.5.dp, color = Zinc200)
    }
    controls.error?.let { Text(it, color = Rose400, fontSize = WbType.Caption) }
}

@Composable
private fun ConfirmDialog(title: String, text: String, confirm: String, onConfirm: () -> Unit, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Zinc900,
        title = { DialogTitle(title) },
        text = { Text(text, color = Zinc400, fontSize = WbType.Body) },
        confirmButton = { TextButton(onClick = onConfirm) { Text(confirm, color = Amber400) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel", color = Zinc400) } }
    )
}

@Composable
private fun DialogTitle(text: String) {
    Text(
        text,
        color = Zinc100,
        fontSize = WbType.Heading,
        fontWeight = WbType.Strong,
        modifier = Modifier.semantics { heading() }
    )
}

/** The whole question of a session that waits for the owner, and the box that answers it. */
@Composable
internal fun OwnerReply(
    api: WorkbenchApi,
    run: CoordinatorRunSummary,
    tag: String,
    number: String,
    question: String,
    controls: CoordControls
) {
    var draft by rememberSaveable(tag, number) { mutableStateOf("") }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(WbRadius.Small)
            .background(Zinc950.copy(alpha = 0.8f))
            .border(1.dp, Amber400.copy(alpha = 0.4f), WbRadius.Small)
            .padding(WbSpace.sm),
        verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
    ) {
        MarkdownText(markdown = question, color = Zinc200)
        OutlinedTextField(
            value = draft,
            onValueChange = { draft = it },
            label = { Text("Your answer", fontSize = WbType.Caption) },
            colors = wbTextFieldColors(),
            maxLines = 6,
            modifier = Modifier.fillMaxWidth()
        )
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            Button(
                onClick = {
                    val (repoDir, id) = CoordinatorLogic.actionTarget(run, tag)
                    val text = draft.trim()
                    controls.run({ api.answerCoordinatorIssue(repoDir, id, number, text) }) { draft = "" }
                },
                enabled = !controls.busy && draft.isNotBlank(),
                colors = ButtonDefaults.buttonColors(containerColor = Indigo600, contentColor = OnAccent),
                modifier = Modifier.heightIn(min = 48.dp)
            ) { Text("Reply", fontSize = WbType.Caption) }
        }
    }
}

/** The per-issue actions the script accepts in the issue's state. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun IssueActions(
    api: WorkbenchApi,
    run: CoordinatorRunSummary,
    issue: CoordinatorIssue,
    controls: CoordControls
) {
    val actions = CoordinatorLogic.issueActions(issue)
    var confirmAnyway by remember { mutableStateOf(false) }
    var pickGate by remember { mutableStateOf(false) }

    fun send(action: CoordinatorIssueAction, gate: String? = null) {
        val (repoDir, id) = CoordinatorLogic.actionTarget(run, issue.tag)
        controls.run({ api.coordinatorIssueAction(repoDir, id, issue.number, action.id, gate) }) {}
    }

    if (actions.isNotEmpty()) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
            actions.forEach { action ->
                ActionButton(action.label, !controls.busy) {
                    when (action) {
                        CoordinatorIssueAction.MERGE_ANYWAY -> confirmAnyway = true
                        CoordinatorIssueAction.MERGE_GATE -> pickGate = true
                        else -> send(action)
                    }
                }
            }
        }
    }
    ControlStatus(controls)

    if (confirmAnyway) {
        ConfirmDialog(
            title = "Merge anyway?",
            text = "This skips the merge gate for PR #${issue.pr} (${issue.tag}#${issue.number}). CI must still be green and there must be no conflict.",
            confirm = "Merge anyway",
            onConfirm = { confirmAnyway = false; send(CoordinatorIssueAction.MERGE_ANYWAY) },
            onDismiss = { confirmAnyway = false }
        )
    }
    if (pickGate) {
        AlertDialog(
            onDismissRequest = { pickGate = false },
            containerColor = Zinc900,
            title = { DialogTitle("Merge gate for this PR") },
            text = {
                Column {
                    CoordinatorLogic.MERGE_GATES.forEach { gate ->
                        TextButton(
                            onClick = { pickGate = false; send(CoordinatorIssueAction.MERGE_GATE, gate) },
                            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)
                        ) { Text(if (gate == "none") "No gate" else gate, color = Indigo400) }
                    }
                }
            },
            confirmButton = {},
            dismissButton = { TextButton(onClick = { pickGate = false }) { Text("Cancel", color = Zinc400) } }
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun CoordinatorRefineCard(
    api: WorkbenchApi,
    refine: CoordinatorRefine,
    run: CoordinatorRunSummary,
    agents: List<AgentInfo>,
    controls: CoordControls,
    onOpenSession: (String) -> Unit
) {
    var msgOpen by rememberSaveable(refine.tag, refine.number) { mutableStateOf(false) }
    val failed = refine.status == "failed"
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(WbRadius.Medium)
            .background(if (refine.needsYou) Amber400.copy(alpha = 0.06f) else Zinc900)
            .border(1.dp, if (refine.needsYou) Amber400.copy(alpha = 0.4f) else Zinc800, WbRadius.Medium)
            .padding(WbSpace.md),
        verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
            Text(
                "${refine.tag}#${refine.number}",
                color = Zinc200,
                fontSize = WbType.Caption,
                fontWeight = WbType.Strong,
                fontFamily = FontFamily.Monospace
            )
            Text(refine.title.orEmpty(), color = Zinc100, fontSize = WbType.Body, modifier = Modifier.weight(1f))
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(WbSpace.xs)) {
            CoordPill(if (failed) "refine failed" else "refining", if (failed) Rose400 else Sky400)
            if (!failed && !refine.state.isNullOrBlank()) {
                CoordPill(refine.state, if (refine.state == "waiting") Amber400 else Zinc400)
            }
            CoordinatorLogic.otherAgent(refine.engine, run.config.parentEngine)?.let {
                CoordPill(CoordinatorLogic.agentLabel(it, agents), Indigo400)
            }
            if (refine.agentBlocked) CoordPill("agent blocked", Rose400)
        }
        if (refine.asksOwner) {
            OwnerReply(api, run, refine.tag, refine.number, refine.lastMessage.orEmpty(), controls)
        } else if (!refine.lastMessage.isNullOrBlank()) {
            Text(
                text = refine.lastMessage,
                color = Zinc400,
                fontSize = WbType.Caption,
                maxLines = if (msgOpen) Int.MAX_VALUE else 3,
                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .clickable(role = Role.Button) { msgOpen = !msgOpen }
            )
        }
        Row(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
            if (!failed && !refine.sessionId.isNullOrBlank()) {
                ActionButton("Open", true) { onOpenSession(refine.sessionId) }
            }
            if (failed) {
                ActionButton("Refine again", !controls.busy) {
                    val (repoDir, id) = CoordinatorLogic.actionTarget(run, refine.tag)
                    controls.run({ api.coordinatorIssueAction(repoDir, id, refine.number, "refine-relaunch") }) {}
                }
            }
        }
        ControlStatus(controls)
    }
}

/** An agent that hit its usage limit or lost its login; nothing new launches on it until decided. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun BlockedAgentBanner(
    api: WorkbenchApi,
    run: CoordinatorRunSummary,
    blocked: CoordinatorBlockedAgent,
    agents: List<AgentInfo>,
    engines: List<String>,
    controls: CoordControls
) {
    var picking by remember { mutableStateOf(false) }
    val label = CoordinatorLogic.agentLabel(blocked.agent, agents)

    fun resolve(decision: String, to: String? = null) {
        controls.run({ api.resolveCoordinatorAgent(run.repoDir, run.id, blocked.agent, decision, to) }) {}
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(WbRadius.Medium)
            .background(Rose400.copy(alpha = 0.12f))
            .border(1.dp, Rose400.copy(alpha = 0.35f), WbRadius.Medium)
            .padding(WbSpace.md),
        verticalArrangement = Arrangement.spacedBy(WbSpace.sm)
    ) {
        Text("$label is blocked", color = Rose400, fontSize = WbType.Body, fontWeight = WbType.Strong)
        if (blocked.reason.isNotBlank()) Text(blocked.reason, color = Zinc200, fontSize = WbType.Caption)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(WbSpace.sm)) {
            ActionButton("Continue on…", !controls.busy) { picking = true }
            ActionButton("Stop", !controls.busy) { resolve("stop") }
            ActionButton("Try again", !controls.busy) { resolve("retry") }
        }
        ControlStatus(controls)
    }

    if (picking) {
        val targets = CoordinatorLogic.switchTargets(blocked.agent, run.blockedAgents, run.config, agents, engines)
        AlertDialog(
            onDismissRequest = { picking = false },
            containerColor = Zinc900,
            title = { DialogTitle("Continue on another agent") },
            text = {
                Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                    Text(
                        if (targets.isEmpty()) "No other agent is available."
                        else "The conversation restarts: a new session picks up the same worktree, branch and PR.",
                        color = Amber400,
                        fontSize = WbType.Caption
                    )
                    targets.forEach { id ->
                        TextButton(
                            onClick = { picking = false; resolve("switch", id) },
                            modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)
                        ) { Text(CoordinatorLogic.agentLabel(id, agents), color = Indigo400) }
                    }
                }
            },
            confirmButton = {},
            dismissButton = { TextButton(onClick = { picking = false }) { Text("Cancel", color = Zinc400) } }
        )
    }
}

@Composable
internal fun RunSettingsDialog(
    api: WorkbenchApi,
    run: CoordinatorRunSummary,
    agents: List<AgentInfo>,
    engines: List<String>,
    controls: CoordControls,
    onDismiss: () -> Unit
) {
    // Taken once: polling must not overwrite what the owner is editing.
    val initial = remember { CoordinatorLogic.settingsOf(run) }
    var form by remember { mutableStateOf(initial) }
    var confirmMerge by remember { mutableStateOf(false) }
    val patch = CoordinatorLogic.settingsPatch(initial, form)

    fun save() {
        controls.run({ api.updateCoordinatorSettings(run.repoDir, run.id, patch) }, onDismiss)
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Zinc900,
        title = { DialogTitle("Run settings") },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(WbSpace.md)
            ) {
                ChipRow("Parallel sessions (0 pauses launches)") {
                    ((0..5) + listOfNotNull(initial.max)).distinct().forEach { n ->
                        FilterChipPill("$n", form.max == n) { form = form.copy(max = n) }
                    }
                }
                ChipRow("pr-grind") {
                    listOf("off" to "Off", "simple" to "Simple", "full" to "Full").forEach { (v, l) ->
                        FilterChipPill(l, form.grind == v) { form = form.copy(grind = v) }
                    }
                }
                ChipRow("Auto-merge gate") {
                    (listOf("off") + CoordinatorLogic.MERGE_GATES).forEach { v ->
                        val l = when (v) {
                            "off" -> "Off"
                            "none" -> "No gate"
                            else -> "Gate $v"
                        }
                        FilterChipPill(l, form.autoMerge == v) { form = form.copy(autoMerge = v) }
                    }
                }
                ChipRow("Push queue") {
                    listOf("off" to "Off", "on" to "On", "rr" to "Round-robin").forEach { (v, l) ->
                        FilterChipPill(l, form.pushQueue == v) { form = form.copy(pushQueue = v) }
                    }
                }
                SettingCheckbox("Refine issues first", form.refine) { form = form.copy(refine = it) }
                AgentChoice("Coordinator agent", form.parentEngine, CoordinatorRole.PARENT, agents, engines, allowSame = false) {
                    form = form.copy(parentEngine = it)
                }
                AgentChoice("Implement agent", form.implementEngine, CoordinatorRole.IMPLEMENT, agents, engines) {
                    form = form.copy(implementEngine = it)
                }
                AgentChoice("pr-grind agent", form.grindEngine, CoordinatorRole.GRIND, agents, engines) {
                    form = form.copy(grindEngine = it)
                }
                AgentChoice("Refine agent", form.refineEngine, CoordinatorRole.REFINE, agents, engines) {
                    form = form.copy(refineEngine = it)
                }
                OutlinedTextField(
                    value = form.note,
                    onValueChange = { form = form.copy(note = it) },
                    label = { Text("Owner rules", fontSize = WbType.Caption) },
                    colors = wbTextFieldColors(),
                    minLines = 3,
                    maxLines = 8,
                    modifier = Modifier.fillMaxWidth()
                )
                Text(
                    "Agent changes and owner rules reach new panes only; open panes keep theirs. The rules replace the whole note, and saving them empty clears it.",
                    color = Zinc500,
                    fontSize = WbType.Caption
                )
                ControlStatus(controls)
            }
        },
        confirmButton = {
            TextButton(
                onClick = {
                    if (CoordinatorLogic.turnsAutoMergeOn(initial, form)) confirmMerge = true else save()
                },
                enabled = !controls.busy && patch.isNotEmpty()
            ) { Text("Save") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Close", color = Zinc400) } }
    )

    if (confirmMerge) {
        ConfirmDialog(
            title = "Turn on auto-merge?",
            text = "The coordinator will merge PRs of this run by itself once the gate \"${form.autoMerge}\" is met, CI is green and there is no conflict.",
            confirm = "Turn on",
            onConfirm = { confirmMerge = false; save() },
            onDismiss = { confirmMerge = false }
        )
    }
}
