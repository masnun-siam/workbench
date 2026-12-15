package com.workbench.mobile

import com.workbench.mobile.AskChatLogic.Item
import com.workbench.mobile.api.RunEventRecord
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AskChatLogicTest {
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }
    private fun ev(seq: Long, type: String, payload: String) = RunEventRecord(id = seq, seq = seq, eventType = type, payloadJson = payload)

    @Test
    fun deltasMergeIntoOneAnswerAndResultAddsBadge() {
        val items = AskChatLogic.buildItems(
            listOf(
                ev(1, "user_message", """{"text":"hi"}"""),
                ev(2, "assistant_delta", """{"text":"Hel"}"""),
                ev(3, "assistant_delta", """{"text":"lo"}"""),
                ev(4, "result", """{"model_used":"openrouter/nemotron-ultra:free","provider_used":"openrouter","ttft_ms":1500}"""),
            ),
            json
        )
        assertEquals(2, items.size)
        val a = items[1] as Item.Assistant
        assertEquals("Hello", a.text)
        assertEquals("nemotron-ultra · openrouter · 1.5s", a.modelBadge)
    }

    @Test
    fun toolUsesGroupAndPickUpResults() {
        val items = AskChatLogic.buildItems(
            listOf(
                ev(1, "tool_use", """{"tools":[{"id":"t1","name":"mcp__workbench__prs_list","input":{}}]}"""),
                ev(2, "tool_use", """{"tools":[{"id":"t2","name":"slack_read","input":{"q":1}}]}"""),
                ev(3, "tool_result", """{"results":[{"tool_use_id":"t1","content":[{"type":"text","text":"ok"}]},{"tool_use_id":"t2","content":"boom","is_error":true}]}"""),
                ev(4, "thinking", """{"text":"hidden"}"""),
            ),
            json
        )
        assertEquals(1, items.size)
        val steps = (items[0] as Item.Tools).steps
        assertEquals(listOf("ok", "boom"), steps.map { it.result })
        assertFalse(steps[0].isError)
        assertTrue(steps[1].isError)
        assertEquals("Prs list", AskChatLogic.humanizeToolName(steps[0].name))
        assertEquals("Slack waiting", AskChatLogic.humanizeToolName("mcp_workbench_slack_waiting"))
    }

    @Test
    fun runningToolHasNoResult() {
        val items = AskChatLogic.buildItems(listOf(ev(1, "tool_use", """{"tools":[{"id":"x","name":"a"}]}""")), json)
        assertFalse((items[0] as Item.Tools).steps[0].done)
    }

    @Test
    fun errorResultBecomesErrorItem() {
        val items = AskChatLogic.buildItems(listOf(ev(1, "result", """{"is_error":true,"result":"rate limited"}""")), json)
        assertEquals("rate limited", (items[0] as Item.Error).text)
    }

    @Test
    fun parsesExplicitActionsFence() {
        val md = "Done.\n\n```workbench-actions\n[{\"label\":\"Open run\",\"kind\":\"navigate\",\"href\":\"/?tab=runs&run=1\"},{\"label\":\"More\",\"kind\":\"prompt\",\"prompt\":\"more\"}]\n```"
        val (clean, actions) = AskChatLogic.parseActions(md, json)
        assertEquals("Done.", clean)
        assertEquals(listOf("navigate", "prompt"), actions.map { it.kind })
    }

    @Test
    fun plainJsonFenceWithOtherKeysIsKept() {
        val md = "```json\n[{\"label\":\"x\",\"kind\":\"prompt\",\"prompt\":\"y\",\"extra\":1}]\n```"
        val (clean, actions) = AskChatLogic.parseActions(md, json)
        assertTrue(actions.isEmpty())
        assertEquals(md, clean)
    }

    @Test
    fun codeFencesInOtherLanguagesAreKept() {
        val md = "```kotlin\nval a = 1\n```"
        assertEquals(md, AskChatLogic.parseActions(md, json).first)
    }

    @Test
    fun slashMatching() {
        val r = AskChatLogic.BUILTIN_RECIPES
        assertTrue(AskChatLogic.slashMatches("/pr", r).any { it.command == "/pr-triage" })
        assertTrue(AskChatLogic.slashMatches("/pr x", r).isEmpty())
        assertTrue(AskChatLogic.slashMatches("hello", r).isEmpty())
    }

    @Test
    fun skillsAddRecipesWithoutDuplicates() {
        val all = AskChatLogic.recipesWithSkills(listOf("attention" to "dup", "weekly_review" to ""))
        assertEquals(1, all.count { it.command == "/attention" })
        assertEquals("weekly review", all.last().label)
    }

    @Test
    fun riskLevels() {
        assertNull(AskChatLogic.risk(null).level)
        assertEquals(AskChatLogic.RiskTone.MEDIUM, AskChatLogic.risk(2.2).tone)
        assertTrue(AskChatLogic.risk(3.6).confirmTwice)
        assertEquals(4, AskChatLogic.risk(9.0).level)
    }

    @Test
    fun previousUserTextFindsTheQuestion() {
        val items = listOf(Item.User("u1", "why?"), Item.Tools("t", emptyList()), Item.Assistant("a", "because"))
        assertEquals("why?", AskChatLogic.previousUserText(items, 2))
    }

    @Test
    fun enginePrefsNormalize() {
        assertEquals("hermes", FrontdoorSession.normalizeEngine(null))
        assertEquals("claude", FrontdoorSession.normalizeEngine("claude"))
        assertEquals("auto", FrontdoorSession.normalizeModel("gpt"))
    }
}
