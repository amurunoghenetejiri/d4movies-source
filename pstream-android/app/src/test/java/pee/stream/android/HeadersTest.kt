package pee.stream.android

import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import org.junit.Assert.*
import org.junit.Test

class HeadersTest {
    @Test
    fun domainsMatchOnlyTheHostOrItsSubdomains() {
        val rule = Relay.Rule(listOf("cdn.example"), null, emptyMap(), emptyMap())
        for (host in listOf("cdn.example", "video.cdn.example", "VIDEO.CDN.EXAMPLE")) assertTrue(rule.matches("https://$host/", host))
        for (host in listOf("evilcdn.example", "cdn.example.evil", "")) assertFalse(rule.matches("https://$host/", host))
        assertFalse(Headers.matches("anything", ""))
    }

    @Test
    fun ambientAppHeadersNeverReplaceExplicitSourceHeaders() {
        val site = "https://site.example"
        val ambient = mapOf("Referer" to "$site/watch/private", "Origin" to site, "X-P-Stream-Client" to "android",
            "X-Device-Id" to "device", "X-Requested-With" to "pee.stream.android", "Range" to "bytes=8-15", "If-Range" to "etag")
        val cleaned = Headers.clean("https://cdn.example/video?token=signed", ambient, site, ambient = true)
        assertEquals(mapOf("Range" to "bytes=8-15", "If-Range" to "etag"), cleaned)
        assertEquals(ambient, Headers.clean("$site/api", ambient, site, ambient = true))
        assertEquals(ambient, Headers.clean("https://api.site.example/media", ambient, site, ambient = true))
        assertEquals(cleaned, Headers.clean("https://site.example.evil/video", ambient, site, ambient = true))
        val source = mapOf("referer" to "https://source.example/", "origin" to "https://source.example")
        assertEquals(mapOf("X-Requested-With" to "XMLHttpRequest"), Headers.clean("https://cdn.example/", mapOf("X-Api-Key" to "secret", "X-Requested-With" to "XMLHttpRequest"), site, crossed = true))
        assertEquals(source + cleaned, Headers.merge(cleaned, source))
        assertEquals(source, Headers.clean("https://challenges.cloudflare.com/turnstile", source, site, ambient = true))
        assertEquals(mapOf("referer" to "$site/"), Headers.clean("https://cdn.example/", mapOf("referer" to "$site/"), site))
        assertEquals(mapOf("range" to "bytes=1-2"), Headers.merge(mapOf("Range" to "bytes=0-"), mapOf("range" to "bytes=1-2")))
        assertEquals(mapOf("content-type" to "video/mp4"), Headers.visible(mapOf("set-cookie" to "secret", "Set-Cookie2" to "secret", "content-type" to "video/mp4")))
    }

    @Test
    fun redirectsDropCredentialsEvenWhenRulesMatchBothOriginsAndKeepSignedRanges() {
        val seen = mutableListOf<Map<String, List<String>>>()
        val target = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val source = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val targetUrl = "http://127.0.0.1:${target.address.port}/video?token=signed"
        val start = "http://127.0.0.1:${source.address.port}"
        val id = 987654
        val previous = Downloads.origin
        try {
            target.createContext("/video") { exchange ->
                seen.add(exchange.requestHeaders.toMap())
                assertEquals("token=signed", exchange.requestURI.rawQuery)
                exchange.responseHeaders.add("Content-Range", "bytes 8-15/16")
                exchange.sendResponseHeaders(206, 8)
                exchange.responseBody.use { it.write("12345678".toByteArray()) }
            }
            source.createContext("/same") { exchange ->
                seen.add(exchange.requestHeaders.toMap())
                exchange.responseHeaders.add("Location", "/away")
                exchange.sendResponseHeaders(302, -1)
                exchange.close()
            }
            source.createContext("/away") { exchange ->
                seen.add(exchange.requestHeaders.toMap())
                exchange.responseHeaders.add("Location", targetUrl)
                exchange.sendResponseHeaders(307, -1)
                exchange.close()
            }
            Downloads.origin = "https://site.example"
            Relay.rules[id] = Relay.Rule(listOf("127.0.0.1"), null, mapOf("Authorization" to "rule-secret", "Cookie" to "rule=cookie"), emptyMap())
            target.start()
            source.start()
            val connection = Downloads.open("$start/same", mapOf("aUtHoRiZaTiOn" to "source-secret", "Range" to "bytes=8-15",
                "If-Range" to "etag", "Referer" to "https://source.example/", "X-P-Stream-Client" to "android"))
            try {
                assertEquals(206, connection.responseCode)
                assertEquals(targetUrl, connection.url.toString())
                assertEquals("12345678", connection.inputStream.use { it.bufferedReader().readText() })
            } finally { connection.disconnect() }
            assertEquals(3, seen.size)
            fun header(index: Int, name: String) = seen[index].entries.firstOrNull { it.key.equals(name, true) }?.value?.single()
            assertEquals("source-secret", header(0, "Authorization"))
            assertEquals("source-secret", header(1, "Authorization"))
            assertNull(header(2, "Authorization"))
            assertNull(header(2, "Cookie"))
            for (index in seen.indices) {
                assertEquals("bytes=8-15", header(index, "Range"))
                assertEquals("etag", header(index, "If-Range"))
                assertEquals("https://source.example/", header(index, "Referer"))
                assertNull(header(index, "X-P-Stream-Client"))
            }
        } finally {
            source.stop(0)
            target.stop(0)
            Relay.rules.remove(id)
            Downloads.origin = previous
        }
    }
}
