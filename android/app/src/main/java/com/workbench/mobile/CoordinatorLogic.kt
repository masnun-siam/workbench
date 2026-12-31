package com.workbench.mobile

import com.workbench.mobile.api.AgentInfo
import com.workbench.mobile.api.CoordinatorBlockedAgent
import com.workbench.mobile.api.CoordinatorIssue
import com.workbench.mobile.api.CoordinatorRefine
import com.workbench.mobile.api.CoordinatorRunConfig
import com.workbench.mobile.api.CoordinatorRunSummary
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** The roles of a coordinator run that can each have their own agent. */
enum class CoordinatorRole { PARENT, IMPLEMENT, GRIND, REFINE }

/** Owner decisions on one issue (`POST …/issues/{n}/action`). */
enum class CoordinatorIssueAction(val id: String, val label: String) {
    RELAUNCH("relaunch", "Relaunch"),
    LEAVE("leave", "Leave"),
    GRIND_RELAUNCH("grind-relaunch", "Relaunch grind"),
    MERGE_RETRY("merge-retry", "Retry merge"),
    MERGE_GATE("merge-gate", "Merge gate…"),
    MERGE_ANYWAY("merge-anyway", "Merge anyway"),
    MERGE_LEAVE("merge-leave", "Don't auto-merge")
}

/** The settings of a run that can be changed while it exists. */
data class CoordinatorSettings(
    val max: Int? = null,
    /** off, simple or full. */
    val grind: String = "off",
    /** off or a merge gate. */
    val autoMerge: String = "off",
    /** off, on or rr. */
    val pushQueue: String = "off",
    val refine: Boolean = false,
    val parentEngine: String = "claude",
    /** "same" follows the coordinator. */
    val implementEngine: String = CoordinatorLogic.SAME_AGENT,
    val grindEngine: String = CoordinatorLogic.SAME_AGENT,
    val refineEngine: String = CoordinatorLogic.SAME_AGENT,
    val note: String = ""
)

object CoordinatorLogic {
    const val SAME_AGENT = "same"
    val MERGE_GATES = listOf("both", "approval", "either", "grind", "none")

    /** Used until `/api/agents` loads, or when it fails. */
    val FALLBACK_AGENTS = listOf(
        AgentInfo("claude", "Claude"),
        AgentInfo("agy", "Agy"),
        AgentInfo("qwen", "Qwen")
    )

    /** The agent behind an engine id: `claude` for every cc-profile account. */
    fun baseEngine(engine: String): String = if (engine.startsWith("claude:")) "claude" else engine

    fun agentLabel(id: String, agents: List<AgentInfo>): String =
        agents.firstOrNull { it.id == id }?.label?.takeIf { it.isNotBlank() }
            ?: if (id.startsWith("claude:")) "Claude · ${id.removePrefix("claude:")}" else id

    /**
     * Agent ids a role can run on. Only implement panes can run something other than Claude, and only
     * what the server's `engines` list names.
     */
    fun roleAgents(role: CoordinatorRole, agents: List<AgentInfo>, engines: List<String>): List<String> {
        val claude = (listOf("claude") + agents.map { it.id }.filter { baseEngine(it) == "claude" }).distinct()
        if (role != CoordinatorRole.IMPLEMENT) return claude
        val usable = claude.filter { it == "claude" || it in engines }
        return if ("qwen" in engines) usable + "qwen" else usable
    }

    /** The actions coordinator.sh accepts for the issue's current state. */
    fun issueActions(issue: CoordinatorIssue): List<CoordinatorIssueAction> {
        val status = issue.status.orEmpty()
        val prOpen = issue.pr != null && issue.prInfo?.merged != true &&
            issue.prInfo?.state?.uppercase() !in setOf("MERGED", "CLOSED")
        return when {
            status == "stopped_hold" || status == "stopped" ->
                listOf(CoordinatorIssueAction.RELAUNCH, CoordinatorIssueAction.LEAVE)
            status == "grind_hold" -> listOf(
                CoordinatorIssueAction.GRIND_RELAUNCH,
                CoordinatorIssueAction.MERGE_ANYWAY,
                CoordinatorIssueAction.LEAVE
            )
            status == "done" || status == "finished" -> emptyList()
            !issue.mergeFailed.isNullOrBlank() -> listOf(
                CoordinatorIssueAction.MERGE_RETRY,
                CoordinatorIssueAction.MERGE_GATE,
                CoordinatorIssueAction.MERGE_LEAVE
            )
            prOpen && (issue.section == "merge" || issue.section == "no_pane") -> listOf(
                CoordinatorIssueAction.MERGE_GATE,
                CoordinatorIssueAction.MERGE_ANYWAY,
                CoordinatorIssueAction.MERGE_LEAVE
            )
            else -> emptyList()
        }
    }

    /** The agent to name on an issue card: only when it is not the coordinator's. */
    fun issueAgent(issue: CoordinatorIssue, parent: String): String? {
        val grinding = issue.section == "grinding" || issue.status == "grind_hold"
        val engine = if (grinding) issue.grind?.engine else issue.engine
        return otherAgent(engine, parent)
    }

    fun otherAgent(engine: String?, parent: String): String? =
        engine?.takeIf { it.isNotBlank() && it != parent }

    fun activeRefines(refines: List<CoordinatorRefine>): List<CoordinatorRefine> =
        refines.filter { it.status == "open" || it.status == "failed" }

    /** One banner per agent: a product run can report the same one from several repos. */
    fun blockedBanners(blocked: List<CoordinatorBlockedAgent>): List<CoordinatorBlockedAgent> =
        blocked.distinctBy { it.agent }

    /** Agents a blocked one can be replaced with: ones every role that runs on it accepts. */
    fun switchTargets(
        blocked: String,
        allBlocked: List<CoordinatorBlockedAgent>,
        config: CoordinatorRunConfig,
        agents: List<AgentInfo>,
        engines: List<String>
    ): List<String> {
        val implementOnly = config.implementAgent == blocked &&
            config.grindAgent != blocked && config.refineAgent != blocked
        val role = if (implementOnly) CoordinatorRole.IMPLEMENT else CoordinatorRole.GRIND
        val unusable = allBlocked.map { it.agent }.toSet() + blocked
        return roleAgents(role, agents, engines).filter { it !in unusable }
    }

    /**
     * The run dir an issue's action goes to. A product run's issues belong to its child runs, which
     * are ordinary runs at `…/runs/<repo dir>/<id>`.
     */
    fun actionTarget(run: CoordinatorRunSummary, tag: String): Pair<String, String> {
        val parts = run.children.firstOrNull { tag.isNotEmpty() && it.name == tag }
            ?.path?.trimEnd('/')?.split('/').orEmpty()
        return if (parts.size >= 2) parts[parts.size - 2] to parts.last() else run.repoDir to run.id
    }

    fun settingsOf(run: CoordinatorRunSummary): CoordinatorSettings {
        val c = run.config
        fun role(name: String, engine: String) = if (name in c.ownEngines) engine else SAME_AGENT
        return CoordinatorSettings(
            max = run.maxSlots,
            grind = if (c.grind) c.grindMode?.takeIf { it.isNotBlank() } ?: "simple" else "off",
            autoMerge = if (c.autoMerge) c.mergeGate?.takeIf { it.isNotBlank() } ?: "both" else "off",
            pushQueue = when {
                !c.pushQueue -> "off"
                c.roundRobin -> "rr"
                else -> "on"
            },
            refine = c.refine,
            parentEngine = c.parentEngine,
            implementEngine = role("implement", c.implementAgent),
            grindEngine = role("grind", c.grindAgent),
            refineEngine = role("refine", c.refineAgent),
            note = c.note.orEmpty()
        )
    }

    /** The settings request body: only what differs. An empty object means nothing changed. */
    fun settingsPatch(from: CoordinatorSettings, to: CoordinatorSettings): JsonObject = buildJsonObject {
        if (to.max != null && to.max != from.max) put("max", to.max)
        if (to.grind != from.grind) put("grind", to.grind)
        if (to.autoMerge != from.autoMerge) put("auto_merge", to.autoMerge)
        if (to.pushQueue != from.pushQueue) put("push_queue", to.pushQueue)
        if (to.refine != from.refine) put("refine", to.refine)
        if (to.parentEngine != from.parentEngine) put("parent_engine", to.parentEngine)
        if (to.implementEngine != from.implementEngine) put("implement_engine", to.implementEngine)
        if (to.grindEngine != from.grindEngine) put("grind_engine", to.grindEngine)
        if (to.refineEngine != from.refineEngine) put("refine_engine", to.refineEngine)
        if (to.note.trim() != from.note.trim()) put("note", to.note.trim())
    }

    fun turnsAutoMergeOn(from: CoordinatorSettings, to: CoordinatorSettings): Boolean =
        from.autoMerge == "off" && to.autoMerge != "off"
}
