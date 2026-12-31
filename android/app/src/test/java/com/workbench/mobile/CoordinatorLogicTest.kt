package com.workbench.mobile

import com.workbench.mobile.api.AgentInfo
import com.workbench.mobile.api.CoordinatorBlockedAgent
import com.workbench.mobile.api.CoordinatorChildRun
import com.workbench.mobile.api.CoordinatorGrindInfo
import com.workbench.mobile.api.CoordinatorIssue
import com.workbench.mobile.api.CoordinatorPrInfo
import com.workbench.mobile.api.CoordinatorRefine
import com.workbench.mobile.api.CoordinatorRunConfig
import com.workbench.mobile.api.CoordinatorRunSummary
import com.workbench.mobile.api.WorkbenchApi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CoordinatorLogicTest {
    private val agents = listOf(
        AgentInfo("claude", "Claude Code"),
        AgentInfo("agy", "Agy"),
        AgentInfo("qwen", "Qwen"),
        AgentInfo("claude:box", "Claude · box")
    )
    private val engines = listOf("claude", "qwen", "claude:box")

    private fun actions(issue: CoordinatorIssue) = CoordinatorLogic.issueActions(issue).map { it.id }

    @Test
    fun onlyImplementOffersQwenAndOnlyWhenTheServerListsIt() {
        assertEquals(listOf("claude", "claude:box", "qwen"), CoordinatorLogic.roleAgents(CoordinatorRole.IMPLEMENT, agents, engines))
        for (role in listOf(CoordinatorRole.PARENT, CoordinatorRole.GRIND, CoordinatorRole.REFINE)) {
            assertEquals(listOf("claude", "claude:box"), CoordinatorLogic.roleAgents(role, agents, engines))
        }
        assertEquals(listOf("claude"), CoordinatorLogic.roleAgents(CoordinatorRole.IMPLEMENT, agents, listOf("claude")))
        assertEquals(listOf("claude"), CoordinatorLogic.roleAgents(CoordinatorRole.PARENT, emptyList(), emptyList()))
    }

    @Test
    fun profilesCountAsClaude() {
        assertEquals("claude", CoordinatorLogic.baseEngine("claude:box"))
        assertEquals("qwen", CoordinatorLogic.baseEngine("qwen"))
        assertEquals("Claude · box", CoordinatorLogic.agentLabel("claude:box", emptyList()))
    }

    @Test
    fun actionsFollowTheState() {
        assertEquals(listOf("relaunch", "leave"), actions(CoordinatorIssue(status = "stopped_hold", section = "held")))
        assertEquals(listOf("relaunch", "leave"), actions(CoordinatorIssue(status = "stopped", section = "stopped")))
        assertEquals(
            listOf("grind-relaunch", "merge-anyway", "leave"),
            actions(CoordinatorIssue(status = "grind_hold", section = "held", pr = 4))
        )
        assertEquals(
            listOf("merge-retry", "merge-gate", "merge-leave"),
            actions(CoordinatorIssue(status = "waiting", section = "needs_you", pr = 4, mergeFailed = "refused"))
        )
        for (section in listOf("merge", "no_pane")) {
            assertEquals(
                listOf("merge-gate", "merge-anyway", "merge-leave"),
                actions(CoordinatorIssue(status = "waiting", section = section, pr = 4))
            )
        }
        assertEquals(emptyList<String>(), actions(CoordinatorIssue(status = "running", section = "working", pr = 4)))
        assertEquals(emptyList<String>(), actions(CoordinatorIssue(status = "waiting", section = "merge")))
        assertEquals(
            emptyList<String>(),
            actions(CoordinatorIssue(status = "waiting", section = "merge", pr = 4, prInfo = CoordinatorPrInfo(merged = true)))
        )
        assertEquals(emptyList<String>(), actions(CoordinatorIssue(status = "done", section = "done", pr = 4, mergeFailed = "x")))
    }

    @Test
    fun cardsNameOnlyAnotherAgent() {
        assertEquals(null, CoordinatorLogic.issueAgent(CoordinatorIssue(engine = "claude"), "claude"))
        assertEquals("qwen", CoordinatorLogic.issueAgent(CoordinatorIssue(engine = "qwen"), "claude"))
        val grinding = CoordinatorIssue(section = "grinding", engine = "qwen", grind = CoordinatorGrindInfo(engine = "claude:box"))
        assertEquals("claude:box", CoordinatorLogic.issueAgent(grinding, "claude"))
    }

    @Test
    fun onlyOpenAndFailedRefinesShow() {
        val refines = listOf("open", "done", "failed").map { CoordinatorRefine(number = it, status = it) }
        assertEquals(listOf("open", "failed"), CoordinatorLogic.activeRefines(refines).map { it.number })
    }

    @Test
    fun switchTargetsSkipBlockedAgentsAndKeepQwenToImplement() {
        val blocked = listOf(CoordinatorBlockedAgent(agent = "claude"), CoordinatorBlockedAgent(agent = "claude"))
        assertEquals(1, CoordinatorLogic.blockedBanners(blocked).size)
        val implementOnly = CoordinatorRunConfig(
            parentEngine = "claude:box", implementEngine = "claude", grindEngine = "claude:box", refineEngine = "claude:box"
        )
        assertEquals(listOf("claude:box", "qwen"), CoordinatorLogic.switchTargets("claude", blocked, implementOnly, agents, engines))
        // Every role follows the blocked parent, so qwen would be refused.
        assertEquals(listOf("claude:box"), CoordinatorLogic.switchTargets("claude", blocked, CoordinatorRunConfig(), agents, engines))
        val both = blocked + CoordinatorBlockedAgent(agent = "claude:box")
        assertEquals(emptyList<String>(), CoordinatorLogic.switchTargets("claude", both, CoordinatorRunConfig(), agents, engines))
    }

    @Test
    fun productIssuesActOnTheirChildRun() {
        val run = CoordinatorRunSummary(
            repoDir = "o-docs", id = "p1",
            children = listOf(CoordinatorChildRun("api", "/h/.claude/project-coordinator/runs/o-api/c1"))
        )
        assertEquals("o-api" to "c1", CoordinatorLogic.actionTarget(run, "api"))
        assertEquals("o-docs" to "p1", CoordinatorLogic.actionTarget(run, ""))
    }

    @Test
    fun settingsSendOnlyWhatChanged() {
        val run = CoordinatorRunSummary(
            maxSlots = 3,
            config = CoordinatorRunConfig(
                grind = true, pushQueue = true, roundRobin = true, parentEngine = "claude:box",
                grindEngine = "claude", ownEngines = listOf("grind"), note = "no force push"
            )
        )
        val from = CoordinatorLogic.settingsOf(run)
        assertEquals("simple", from.grind)
        assertEquals("rr", from.pushQueue)
        assertEquals("same", from.implementEngine)
        assertEquals("claude", from.grindEngine)
        assertTrue(CoordinatorLogic.settingsPatch(from, from).isEmpty())
        assertTrue(CoordinatorLogic.settingsPatch(from, from.copy(note = "no force push\n")).isEmpty())

        val to = from.copy(max = 0, autoMerge = "both", grindEngine = "same", note = "")
        assertEquals(
            """{"max":0,"auto_merge":"both","grind_engine":"same","note":""}""",
            CoordinatorLogic.settingsPatch(from, to).toString()
        )
        assertTrue(CoordinatorLogic.turnsAutoMergeOn(from, to))
        assertTrue(!CoordinatorLogic.turnsAutoMergeOn(to, to.copy(autoMerge = "none")))
    }

    @Test
    fun anOlderServerStillParses() {
        val run = WorkbenchApi.SHARED_JSON.decodeFromString<CoordinatorRunSummary>(
            """{"id":"r","config":{"grind":true},"issues":[{"number":"1","grind":{}}]}"""
        )
        assertEquals("claude", run.config.implementAgent)
        assertTrue(run.refines.isEmpty() && run.blockedAgents.isEmpty())
        assertEquals(null, CoordinatorLogic.issueAgent(run.issues[0], run.config.parentEngine))
    }
}
