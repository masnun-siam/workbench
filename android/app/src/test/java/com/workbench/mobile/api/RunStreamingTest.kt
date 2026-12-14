package com.workbench.mobile.api

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RunStreamingTest {
    private val json = WorkbenchApi.SHARED_JSON

    @Test fun dataPayloadOnlyForDataLines() {
        assertEquals("{\"a\":1}", RunStreaming.dataPayload("data: {\"a\":1}"))
        assertEquals("x", RunStreaming.dataPayload("data:x"))
        assertNull(RunStreaming.dataPayload(": keep-alive"))
        assertNull(RunStreaming.dataPayload("data:"))
        assertNull(RunStreaming.dataPayload("event: ping"))
    }

    @Test fun parsesEventAndStatusItems() {
        val ev = RunStreaming.parseItem(
            "{\"run_id\":\"r\",\"kind\":\"event\",\"event\":{\"id\":1,\"run_id\":\"r\",\"seq\":7,\"event_type\":\"assistant\",\"payload_json\":\"{}\",\"created_at\":\"t\"}}",
            json
        )!!
        assertEquals("event", ev.kind)
        assertEquals(7L, ev.event!!.seq)
        val st = RunStreaming.parseItem("{\"run_id\":\"r\",\"kind\":\"status\",\"status\":\"completed\",\"pending_question\":null}", json)!!
        assertEquals("completed", st.status)
        assertTrue(RunStreaming.isTerminal(st.status))
        assertFalse(RunStreaming.isTerminal("running"))
        assertNull(RunStreaming.parseItem("not json", json))
    }

    @Test fun mergeIsIdempotentAndOrdered() {
        fun e(seq: Long) = RunEventRecord(seq = seq)
        val merged = RunStreaming.mergeEvents(listOf(e(1), e(2)), listOf(e(2), e(4), e(3)))
        assertEquals(listOf(1L, 2L, 3L, 4L), merged.map { it.seq })
        assertEquals(merged, RunStreaming.mergeEvents(merged, merged))
    }

    @Test fun backoffDoublesAndCaps() {
        assertEquals(listOf(1000L, 2000L, 4000L, 8000L), (0..3).map { RunStreaming.backoffMs(it) })
        assertEquals(30_000L, RunStreaming.backoffMs(10))
        assertEquals(30_000L, RunStreaming.backoffMs(500))
        assertEquals(1000L, RunStreaming.backoffMs(-3))
    }
}
