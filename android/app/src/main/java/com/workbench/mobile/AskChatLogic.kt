package com.workbench.mobile

import com.workbench.mobile.api.RunEventRecord
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonPrimitive

/**
 * Pure rules for the front-door chat (Ask tab), ported from web `FrontdoorChat.tsx` so both
 * clients show a conversation the same way. No Android dependency: unit tested on the JVM.
 */
object AskChatLogic {

    data class ToolStep(
        val id: String?,
        val name: String,
        val input: String,
        /** Null while the tool is still running. */
        val result: String?,
        val isError: Boolean
    ) {
        val done: Boolean get() = result != null
    }

    sealed class Item {
        abstract val key: String
        data class User(
            override val key: String,
            val text: String,
            val attachmentUrls: List<String> = emptyList(),
            val modelNote: String? = null
        ) : Item()
        data class Assistant(override val key: String, val text: String, val modelBadge: String? = null) : Item()
        data class Tools(override val key: String, val steps: List<ToolStep>) : Item()
        data class Status(override val key: String, val text: String) : Item()
        data class Error(override val key: String, val text: String) : Item()
    }

    data class Action(val label: String, val kind: String, val href: String? = null, val prompt: String? = null)

    data class Recipe(val command: String, val label: String, val description: String, val prompt: String)

    val BUILTIN_RECIPES = listOf(
        Recipe("/morning-brief", "Morning brief", "Open PRs, active runs, alerts and today's tasks",
            "Run my morning-brief: summarize open PRs, active or stuck runs, attention alerts, and today's tasks."),
        Recipe("/attention", "Needs attention", "What needs you right now, by urgency",
            "Check attention_list (with refresh=true) and tell me what needs my attention right now, grouped by urgency."),
        Recipe("/pr-triage", "PRs needing me", "CI failures, review comments, merge-ready",
            "Triage my open PRs: check CI failures, unresolved review comments, and what's ready to merge."),
        Recipe("/slack-catchup", "Slack catchup", "Recent activity and messages needing a reply",
            "Catch me up on recent Slack activity and anything that needs my reply."),
        Recipe("/waiting", "Anyone waiting in Slack?", "Who needs a reply from you (last 24h)",
            "Is anyone waiting on me in Slack?"),
        Recipe("/task-capture", "Capture a task", "Create a new task", "Add a task: "),
        Recipe("/schedule", "Schedule a brief", "Create or list scheduled routines", "Schedule a front-door routine: "),
        Recipe("/docs", "Look up docs", "Search library and API docs", "Look up docs using web_docs: "),
        Recipe("/code", "Search code", "Find open-source code examples", "Search open-source code using web_code: "),
    )

    private val NOISE = setOf("stream_event", "rate_limit_event", "tool_progress", "system", "thinking", "step_update", "init")

    private fun obj(json: Json, raw: String): JsonObject =
        runCatching { json.decodeFromString<JsonObject>(raw) }.getOrNull() ?: JsonObject(emptyMap())

    private fun JsonObject.str(key: String): String? = (this[key] as? JsonPrimitive)?.contentOrNull

    /** "mcp__workbench__prs_list" → "Prs list". */
    fun humanizeToolName(name: String): String {
        // Claude: mcp__workbench__prs_list. Hermes: mcp_workbench_prs_list.
        val bare = name.replace(Regex("^mcp__[^_]+(?:_[^_]+)*?__"), "").removePrefix("mcp__").removePrefix("mcp_workbench_")
        val spaced = bare.replace(Regex("[_-]+"), " ").trim()
        return if (spaced.isEmpty()) name else spaced.replaceFirstChar { it.uppercase() }
    }

    fun formatModelBadge(p: JsonObject): String? {
        val model = p.str("model_used")?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val parts = mutableListOf(model.removeSuffix(":free").substringAfterLast('/').ifEmpty { model })
        p.str("provider_used")?.trim()?.takeIf { it.isNotEmpty() }?.let { parts.add(it) }
        p.str("tier")?.trim()?.takeIf { it.isNotEmpty() }?.let { parts.add(it) }
        (p["ttft_ms"] as? JsonPrimitive)?.doubleOrNull?.takeIf { it > 0 && it.isFinite() }?.let {
            parts.add(if (it >= 1000) "%.1fs".format(it / 1000) else "${it.toLong()}ms")
        }
        return parts.joinToString(" · ")
    }

    /** Text of a tool_result `content` (string, or an array of blocks); image blocks become a marker. */
    fun toolResultText(content: JsonElement?): String = when (content) {
        null -> ""
        is JsonPrimitive -> content.contentOrNull.orEmpty()
        is JsonArray -> content.joinToString("\n") { c ->
            when (c) {
                is JsonPrimitive -> c.contentOrNull.orEmpty()
                is JsonObject -> c.str("text") ?: if (c.str("type") == "image") "[image]" else c.toString()
                else -> c.toString()
            }
        }
        else -> content.toString()
    }

    fun buildItems(events: List<RunEventRecord>, json: Json): List<Item> {
        data class Res(val text: String, val isError: Boolean)
        val results = HashMap<String, Res>()
        for (ev in events) {
            if (ev.eventType != "tool_result") continue
            val list = obj(json, ev.payloadJson)["results"] as? JsonArray ?: continue
            for (r in list) {
                val ro = r as? JsonObject ?: continue
                val id = ro.str("tool_use_id") ?: continue
                results[id] = Res(toolResultText(ro["content"]), (ro["is_error"] as? JsonPrimitive)?.booleanOrNull == true)
            }
        }
        val out = mutableListOf<Item>()
        for (ev in events.sortedBy { it.seq }) {
            if (ev.eventType in NOISE) continue
            val p = obj(json, ev.payloadJson)
            when (ev.eventType) {
                "user_message" -> {
                    val atts = (p["attachments"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonObject)?.str("url") }
                    out.add(Item.User("u${ev.seq}", p.str("text").orEmpty(), atts,
                        p.str("model_reason")?.takeIf { it.isNotBlank() }))
                }
                "assistant", "assistant_delta" -> {
                    val text = p.str("text").orEmpty()
                    if (text.isBlank() && ev.eventType == "assistant") continue
                    val badge = formatModelBadge(p)
                    val last = out.lastOrNull()
                    if (ev.eventType == "assistant_delta" && last is Item.Assistant) {
                        out[out.lastIndex] = last.copy(text = last.text + text, modelBadge = badge ?: last.modelBadge)
                    } else if (text.isNotEmpty()) {
                        out.add(Item.Assistant("a${ev.seq}", text, badge))
                    }
                }
                "tool_use" -> {
                    p.str("text")?.takeIf { it.isNotBlank() }?.let { out.add(Item.Assistant("a${ev.seq}", it)) }
                    val steps = (p["tools"] as? JsonArray).orEmpty().mapNotNull { t ->
                        val to = t as? JsonObject ?: return@mapNotNull null
                        val id = to.str("id")
                        val r = id?.let { results[it] }
                        ToolStep(id, to.str("name") ?: "tool", to["input"]?.toString() ?: "{}", r?.text, r?.isError == true)
                    }
                    if (steps.isEmpty()) continue
                    val last = out.lastOrNull()
                    if (last is Item.Tools) out[out.lastIndex] = last.copy(steps = last.steps + steps)
                    else out.add(Item.Tools("t${ev.seq}", steps))
                }
                "status" -> p.str("text")?.trim()?.takeIf { it.isNotEmpty() }?.let { out.add(Item.Status("s${ev.seq}", it)) }
                "result" -> {
                    if ((p["is_error"] as? JsonPrimitive)?.booleanOrNull == true) {
                        out.add(Item.Error("r${ev.seq}", p.str("result") ?: p.str("error") ?: "The agent turn failed."))
                    } else {
                        val badge = formatModelBadge(p) ?: continue
                        for (i in out.indices.reversed()) {
                            val it = out[i]
                            if (it is Item.User) break
                            if (it is Item.Assistant) {
                                if (it.modelBadge == null) out[i] = it.copy(modelBadge = badge)
                                break
                            }
                        }
                    }
                }
                "error" -> out.add(Item.Error("x${ev.seq}", p.str("message") ?: p.str("text") ?: p.str("error") ?: "Error"))
            }
        }
        return out
    }

    /** The user message a reply answers, for Retry. */
    fun previousUserText(items: List<Item>, index: Int): String? {
        for (i in index - 1 downTo 0) {
            val it = items[i]
            if (it is Item.User) return it.text.takeIf { t -> t.isNotBlank() }
        }
        return null
    }

    private val FENCE = Regex("```([a-zA-Z0-9_-]*(?:[ \\t]+[a-zA-Z0-9_-]*)?)?[ \\t]*\\r?\\n([\\s\\S]*?)```")
    private val ALLOWED_KEYS = setOf("label", "kind", "href", "prompt")

    private fun parseAction(el: JsonElement, strict: Boolean): Action? {
        val o = el as? JsonObject ?: return null
        if (strict && o.keys.any { it !in ALLOWED_KEYS }) return null
        val label = o.str("label")?.trim().orEmpty()
        val kind = o.str("kind")?.takeIf { it == "navigate" || it == "prompt" || it == "prefill" }
        if (label.isEmpty() || kind == null) return null
        val href = o.str("href")?.trim()?.takeIf { it.isNotEmpty() }
        val prompt = o.str("prompt")?.trim()?.takeIf { it.isNotEmpty() }
        if (kind == "navigate" && href == null) return null
        if (kind != "navigate" && prompt == null) return null
        return Action(label, kind, href, prompt)
    }

    /** Pulls `workbench-actions` JSON fences out of an answer; same rules as web `parseWorkbenchActions`. */
    fun parseActions(markdown: String, json: Json): Pair<String, List<Action>> {
        val actions = mutableListOf<Action>()
        val clean = FENCE.replace(markdown) { m ->
            val full = m.value
            val tag = m.groupValues[1].trim().lowercase().replace(Regex("\\s+"), " ")
            val explicit = tag == "workbench-actions" || tag == "workbench-actions json" || tag == "json workbench-actions"
            val fallback = tag == "" || tag == "json"
            if (!explicit && !fallback) return@replace full
            val parsed = runCatching { json.parseToJsonElement(m.groupValues[2].trim()) }.getOrNull() ?: return@replace full
            val list = when {
                parsed is JsonArray -> parsed
                explicit && parsed is JsonObject && parsed["actions"] is JsonArray -> parsed["actions"] as JsonArray
                else -> return@replace full
            }
            if (list.isEmpty()) return@replace full
            val extracted = mutableListOf<Action>()
            for (el in list) {
                val a = parseAction(el, strict = fallback)
                if (a == null) { if (fallback) return@replace full else continue }
                extracted.add(a)
            }
            if (extracted.isEmpty()) return@replace full
            actions.addAll(extracted)
            ""
        }.trim()
        return clean to actions
    }

    /** Recipes matching a `/` query typed alone in the composer; empty when not a slash query. */
    fun slashMatches(input: String, recipes: List<Recipe>): List<Recipe> {
        if (!input.startsWith("/") || input.contains('\n') || input.contains(' ')) return emptyList()
        val q = input.lowercase()
        return recipes.filter { it.command.lowercase().startsWith(q) || it.label.lowercase().contains(q.drop(1)) }
    }

    fun recipesWithSkills(skills: List<Pair<String, String>>): List<Recipe> {
        val seen = BUILTIN_RECIPES.map { it.command }.toSet()
        return BUILTIN_RECIPES + skills.filter { it.first.isNotBlank() && "/${it.first}" !in seen }.map { (name, desc) ->
            Recipe("/$name", name.replace(Regex("[-_]+"), " "), desc.ifBlank { "Run the $name skill" }, "Run the $name skill")
        }
    }

    enum class RiskTone { NONE, LOW, MEDIUM, HIGH }

    private val RISK_LABELS = listOf("Harmless", "Local, easy to undo", "Visible to others", "Hard to reverse", "Production / everyone")

    data class Risk(val level: Int?, val label: String, val tone: RiskTone, val confirmTwice: Boolean)

    fun risk(level: Double?): Risk {
        if (level == null || !level.isFinite()) return Risk(null, "", RiskTone.NONE, false)
        val r = Math.round(level).toInt().coerceIn(0, 4)
        val tone = when { r >= 3 -> RiskTone.HIGH; r == 2 -> RiskTone.MEDIUM; else -> RiskTone.LOW }
        return Risk(r, RISK_LABELS[r], tone, r >= 3)
    }
}
