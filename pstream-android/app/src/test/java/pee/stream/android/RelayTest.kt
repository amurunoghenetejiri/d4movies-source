package pee.stream.android

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RelayTest {
    @Test
    fun joinsBaseAndPath() {
        assertEquals("https://a.to/x/y", Relay.fullUrl("/y", "https://a.to/x", null))
        assertEquals("https://a.to/y", Relay.fullUrl("a.to/y", "", null))
        assertEquals("http://a.to/y", Relay.fullUrl("http://a.to/y", "", null))
    }

    @Test
    fun encodesBodies() {
        assertNull(Relay.body(null, "string"))
        val form = Relay.body(JSONObject().put("a", "1 2").put("b", "&"), "URLSearchParams")!!
        assertEquals("a=1+2&b=%26", String(form.first))
        assertTrue(form.second!!.startsWith("application/x-www-form-urlencoded"))
        assertEquals("q=1", String(Relay.body("q=1", "URLSearchParams")!!.first))
        val json = Relay.body(JSONObject().put("k", 1), "object")!!
        assertEquals("{\"k\":1}", String(json.first))
        assertEquals("application/json", json.second)
        val multi = Relay.body(JSONArray().put(JSONArray().put("f").put("v")), "FormData")!!
        val text = String(multi.first)
        val boundary = multi.second!!.substringAfter("boundary=")
        assertTrue(text.startsWith("--$boundary\r\nContent-Disposition: form-data; name=\"f\"\r\n\r\nv\r\n"))
        assertTrue(text.endsWith("--$boundary--\r\n"))
    }

    @Test
    fun rulesMatchDomainsOrPattern() {
        val rule = Relay.Rule(listOf("cdn.to"), Regex("seg\\.ts$"), emptyMap(), emptyMap())
        assertTrue(rule.matches("https://x.cdn.to/a", "x.cdn.to"))
        assertTrue(rule.matches("https://b.io/seg.ts", "b.io"))
        assertFalse(rule.matches("https://b.io/a.m3u8", "b.io"))
    }
}
