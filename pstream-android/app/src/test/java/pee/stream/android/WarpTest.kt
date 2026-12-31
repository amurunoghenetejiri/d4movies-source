package pee.stream.android

import com.wireguard.config.Config
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class WarpTest {
    private val key = "aGVsbG8gd29ybGQgaGVsbG8gd29ybGQgaGVsbG8gd28="

    private fun answer(endpoint: String) = JSONObject(
        """{"id":"x","token":"t","config":{"peers":[{"public_key":"$key","endpoint":$endpoint}],
        "interface":{"addresses":{"v4":"172.16.0.2","v6":"2606:4700:110:8a36::1"}}}}""",
    )

    @Test
    fun picksTheEndpoint() {
        assertEquals("162.159.192.1:2408", Warp.endpoint(answer("""{"host":"engage.cloudflareclient.com:2408","v4":"162.159.192.1:0"}""").getJSONObject("config").getJSONArray("peers").getJSONObject(0)))
        assertEquals("162.159.192.1:500", Warp.endpoint(JSONObject("""{"endpoint":{"v4":"162.159.192.1:0","ports":[500]}}""")))
        assertEquals("162.159.192.1:2408", Warp.endpoint(JSONObject("""{"endpoint":{"v4":"162.159.192.1"}}""")))
        assertEquals("[2606:4700:d0::a29f:c001]:2408", Warp.endpoint(JSONObject("""{"endpoint":{"v6":"[2606:4700:d0::a29f:c001]:0"}}""")))
    }

    @Test
    fun buildsAProfileForThisAppOnly() {
        val saved = Warp.saved(answer("""{"host":"engage.cloudflareclient.com:2408"}"""), key)
        val config = Config.parse(Warp.profile(saved, "pee.stream.android").byteInputStream())
        assertEquals(setOf("pee.stream.android"), config.`interface`.includedApplications)
        assertEquals(1280, config.`interface`.mtu.get())
        assertEquals(2, config.`interface`.addresses.size)
        assertEquals("engage.cloudflareclient.com:2408", config.peers[0].endpoint.get().toString())
        assertEquals(key, config.peers[0].publicKey.toBase64())
    }

    @Test
    fun readsDohAnswers() {
        val answer = JSONObject("""{"Answer":[{"type":5,"data":"x.example."},{"type":1,"data":"0.0.0.0"},{"type":1,"data":"162.159.137.105"}]}""")
        assertEquals(listOf("162.159.137.105"), Warp.addresses(answer))
        assertEquals(emptyList<String>(), Warp.addresses(JSONObject("{}")))
    }

    @Test
    fun readsRawResponses() {
        assertEquals(200 to "{\"a\":1}", Warp.response("HTTP/1.1 200 OK\r\nContent-Length: 7\r\n\r\n{\"a\":1}"))
        val body = String("{\"n\":\"é\"}".toByteArray(), Charsets.ISO_8859_1)
        val chunked = "HTTP/1.1 201 Created\r\nTransfer-Encoding: chunked\r\n\r\n4\r\n${body.take(4)}\r\n${Integer.toHexString(body.length - 4)}\r\n${body.drop(4)}\r\n0\r\n\r\n"
        assertEquals(201 to "{\"n\":\"é\"}", Warp.response(chunked))
    }

    @Test
    fun matchesCertificateNames() {
        val host = "api.cloudflareclient.com"
        assertEquals(true, Warp.named(host, listOf("x.example", "*.cloudflareclient.com")))
        assertEquals(true, Warp.named(host, listOf(host)))
        assertEquals(false, Warp.named(host, listOf("*.example.com", "cloudflareclient.com")))
        assertEquals(false, Warp.named("a.api.cloudflareclient.com", listOf("*.cloudflareclient.com")))
    }
}
