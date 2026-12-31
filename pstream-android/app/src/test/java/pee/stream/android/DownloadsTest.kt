package pee.stream.android

import com.sun.net.httpserver.HttpServer
import java.io.File
import java.net.InetSocketAddress
import java.nio.file.Files
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.*
import org.junit.Test
import org.json.JSONObject

class DownloadsTest {
    @Test
    fun protectedCopiesKeepOnlyLocalPathsAndScopeCookiesToTheRelay() {
        val ticket = "a".repeat(32)
        val root = "https://api.example/torbox?play=$ticket&part=0.m3u8"
        val media = Playlist.rewrite("#EXTM3U\n#EXTINF:4,\n?play=$ticket&part=1.media\n#EXT-X-ENDLIST", root) { _, _, _ -> "s/1.ts" }
        val part = media.assets.single().url
        val site = "https://example"
        assertTrue(Downloads.protectedTarget(part, root, site))
        assertThrows(IllegalArgumentException::class.java) { Downloads.protectedTarget(part, root, "https://other.example") }
        assertThrows(IllegalArgumentException::class.java) { Downloads.protectedTarget(part.replace("api.example", "other.example"), root, site) }
        assertThrows(IllegalArgumentException::class.java) { Downloads.protectedTarget(part.replace(ticket, "b".repeat(32)), root, site) }
        assertFalse(Downloads.protectedTarget("https://cdn.febbox.com/part.ts", "https://cdn.febbox.com/index.m3u8"))
        val record = Downloads.Record("fixture").apply {
            source = JSONObject().put("protectedMedia", true).put("url", root).put("type", "hls")
            assets = media.assets
            status = "downloading"
        }
        assertFalse(media.text.contains(ticket))
        assertFalse(record.disk().toString().contains(ticket))
        assertEquals("paused", Downloads.Record.read(record.disk()).status)
        record.status = "done"
        assertEquals("done", Downloads.Record.read(record.disk()).status)
    }

    @Test
    fun privateSourcesNeverEnterTheOrdinaryDownloaderOrRecordWriter() {
        val sources = listOf(
            JSONObject().put("type", "hls").put("url", "").put("local", JSONObject()),
            JSONObject().put("type", "hls").put("url", "").put("handle", "opaque"),
            JSONObject().put("url", "https://backend.example/torbox?play=synthetic&part=0.mp4"),
            JSONObject().put("url", "https://backend.example/%66ebbox?play=synthetic"),
            JSONObject().put("url", "https://cdn.febbox.com/private.m3u8?key=synthetic"),
            JSONObject().put("url", "https://cdn.torbox.app/private.mp4"),
            JSONObject().put("url", "https://cdn.tb-cdn.io/private.mp4"),
            JSONObject().put("url", "pstream-media://opaque/video.mp4"),
            JSONObject().put("url", "https://site.example/__app/media/opaque"),
            JSONObject().put("url", "https://user:synthetic@cdn.example/video.mp4"),
            JSONObject().put("url", "https://cdn.example/video.mp4").put("headers", JSONObject().put("Cookie", "synthetic")),
            JSONObject().put("url", "https://cdn.example/video.m3u8").put("preferredHeaders", JSONObject().put("AUTHORIZATION", "synthetic")),
        )
        for (source in sources) {
            val error = assertThrows(java.io.IOException::class.java) { Downloads.requirePublic(source) }
            assertEquals("Private downloads are unavailable.", error.message)
            assertThrows(java.io.IOException::class.java) { Downloads.start(JSONObject().put("id", "saved").put("source", source)) }
            assertThrows(java.io.IOException::class.java) { Downloads.probe(JSONObject().put("source", source)) }
            val record = Downloads.Record("saved").apply { this.source = source }
            assertThrows(java.io.IOException::class.java) { record.disk() }
            val restored = Downloads.Record.read(JSONObject().put("id", "saved").put("source", source)
                .put("status", "queued").put("bytes", 123).put("completed", 2))
            assertEquals("paused", restored.status)
            assertEquals("Private downloads are unavailable.", restored.error)
            assertEquals(123L, restored.bytes.get())
            assertEquals(2, restored.completed)
        }
        Downloads.requirePublic(JSONObject().put("url", "https://cdn.example/public.m3u8")
            .put("headers", JSONObject().put("Referer", "https://site.example/")))
    }

    @Test
    fun resumeKeepsPartialPlaybackAndRestartsCompletedOrInvalidPositions() {
        assertEquals(123.5, Downloads.resumePosition(123.5, 600.0), 0.0)
        assertEquals(123.5, Downloads.resumePosition(123.5, 0.0), 0.0)
        for (time in listOf(596.0, 600.0, -1.0, Double.NaN, Double.POSITIVE_INFINITY)) {
            assertEquals(0.0, Downloads.resumePosition(time, 600.0), 0.0)
        }
    }

    @Test
    fun rangesReturnOnlyRequestedBytesAndRejectInvalidOrOverflowingRanges() {
        val file = Files.createTempFile("range", ".mp4").toFile()
        try {
            file.writeBytes(ByteArray(100) { it.toByte() })
            for (header in listOf("bytes=20-29", "bytes=90-", "bytes=-10")) {
                val span = Downloads.range(header, file.length())!!
                val body = Downloads.slice(file, span).use { it.readBytes() }
                assertArrayEquals(file.readBytes().sliceArray(span.first.toInt()..span.last.toInt()), body)
                assertEquals(span.last - span.first + 1, body.size.toLong())
            }
            for (header in listOf("bytes=100-", "bytes=90-80", "bytes=-0", "bytes=99999999999999999999999-", "bytes=1-2,4-5")) {
                assertNull(header, Downloads.range(header, file.length()))
            }
            assertNull(Downloads.range("bytes=0-", 0))
        } finally { file.delete() }
    }

    @Test
    fun rangesSurviveWebViewApplyingTheRangeAgain() {
        val file = Files.createTempFile("range", ".mp4").toFile()
        try {
            file.writeBytes(ByteArray(100) { it.toByte() })
            for (header in listOf("bytes=20-29", "bytes=0-9", "bytes=90-", "bytes=-10")) {
                val span = Downloads.range(header, file.length())!!
                val body = Downloads.slice(file, span).use { stream ->
                    assertEquals(header, span.last + 1, stream.available().toLong())
                    assertEquals(header, span.first, stream.skip(span.first))
                    stream.readBytes()
                }
                assertArrayEquals(header, file.readBytes().sliceArray(span.first.toInt()..span.last.toInt()), body)
            }
        } finally { file.delete() }
    }

    @Test
    fun optionalAssetsRetryAndRecordMissingButRequiredMediaThrows() {
        val requests = AtomicInteger()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/missing") { response ->
            requests.incrementAndGet()
            val body = "missing".toByteArray()
            response.sendResponseHeaders(404, body.size.toLong())
            response.responseBody.use { it.write(body) }
            response.close()
        }
        server.start()
        val dir = Files.createTempDirectory("downloads").toFile()
        try {
            val url = "http://127.0.0.1:${server.address.port}/missing"
            val record = Downloads.Record("saved")
            val cancel = AtomicBoolean()
            assertFalse(Downloads.optional(record, "poster.jpg", cancel) {
                Downloads.save(url, File(dir, "poster.jpg"), emptyMap(), cancel, optional = true)
            })
            assertEquals(3, requests.get())
            assertEquals(setOf("poster.jpg"), record.missing)
            assertEquals(record.missing, Downloads.Record.read(record.disk()).missing)
            assertFalse(File(dir, "poster.jpg").exists())
            assertThrows(Downloads.HttpError::class.java) {
                Downloads.save(url, File(dir, "audio.aac"), emptyMap(), cancel)
            }
            assertEquals(4, requests.get())
            assertTrue(Downloads.optional(record, "poster.jpg", cancel) {})
            assertTrue(record.missing.isEmpty())
            cancel.set(true)
            assertThrows(Downloads.Cancelled::class.java) {
                Downloads.optional(record, "caption.vtt", cancel) { fail("cancelled") }
            }
            assertTrue(record.missing.isEmpty())
        } finally {
            server.stop(0)
            dir.deleteRecursively()
        }
    }
}
