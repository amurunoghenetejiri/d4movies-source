package pee.stream.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PlaylistTest {
    private val master = """
        #EXTM3U
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="English",LANGUAGE="en",DEFAULT=YES,URI="audio/en.m3u8"
        #EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="Deutsch",LANGUAGE="de",URI="subs/de.m3u8"
        #EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,AUDIO="a",SUBTITLES="s"
        low/index.m3u8
        #EXT-X-STREAM-INF:BANDWIDTH=5000000,AVERAGE-BANDWIDTH=4000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",AUDIO="a",SUBTITLES="s"
        high/index.m3u8
    """.trimIndent()

    @Test
    fun keepsEmbeddedAndSeparateAudioInTheSameGroup() {
        val mixed = master.replace("#EXTM3U", "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Original\"")
        val (variants, tracks) = Playlist.parseMaster(mixed, "https://cdn.example/master.m3u8")
        val group = Playlist.pick(variants)!!.audio
        val audio = tracks.filter { it.type == "AUDIO" && it.group == group }
        assertEquals(listOf(null, "https://cdn.example/audio/en.m3u8"), audio.map { it.uri })
    }

    @Test
    fun parsesMasterAndPicksTop() {
        val (variants, renditions) = Playlist.parseMaster(master, "https://cdn.to/v/master.m3u8")
        assertEquals(2, variants.size)
        assertEquals(2, renditions.size)
        val top = Playlist.pick(variants)!!
        assertEquals(1080, top.height)
        assertEquals("https://cdn.to/v/high/index.m3u8", top.url)
        assertEquals(360, Playlist.pick(variants, 720)!!.height)
        assertEquals("https://cdn.to/v/audio/en.m3u8", renditions[0].uri)
        assertTrue(renditions[0].default)
        assertEquals(
            "#EXT-X-STREAM-INF:BANDWIDTH=5000000,AVERAGE-BANDWIDTH=4000000,RESOLUTION=1920x1080,CODECS=\"avc1.640028,mp4a.40.2\",AUDIO=\"a\"",
            Playlist.variantLine(top.attributes, audio = true, subtitles = false),
        )
    }

    @Test
    fun rewritesMediaPlaylist() {
        val text = """
            #EXTM3U
            #EXT-X-KEY:METHOD=AES-128,URI="key.bin"
            #EXT-X-MAP:URI="init.mp4"
            #EXTINF:4.0,
            seg1.ts?x=1
            #EXTINF:6.5,
            https://other.to/seg2.ts
            #EXT-X-ENDLIST
        """.trimIndent()
        var n = 0
        val media = Playlist.rewrite(text, "https://cdn.to/a/list.m3u8") { _, folder, ext -> "$folder/${n++}$ext" }
        assertEquals(10.5, media.duration, 0.001)
        assertEquals(4, media.assets.size)
        assertTrue(media.text.contains("#EXT-X-KEY:METHOD=AES-128,URI=\"k/0.bin\""))
        assertTrue(media.text.contains("#EXT-X-MAP:URI=\"s/1.mp4\""))
        assertTrue(media.text.contains("\ns/2.ts\n"))
        assertEquals("https://cdn.to/a/seg1.ts?x=1", media.assets[2].url)
        assertEquals("https://other.to/seg2.ts", media.assets[3].url)
    }

    @Test
    fun ranges() {
        assertEquals(0L..99L, Downloads.range("bytes=0-99", 1000))
        assertEquals(900L..999L, Downloads.range("bytes=900-", 1000))
        assertEquals(990L..999L, Downloads.range("bytes=-10", 1000))
        assertNull(Downloads.range("bytes=2000-", 1000))
        assertNull(Downloads.range(null, 1000))
    }

    @Test
    fun containers() {
        val mkv = byteArrayOf(0x1a, 0x45, 0xdf.toByte(), 0xa3.toByte()) + ByteArray(20)
        assertEquals("mkv", Downloads.container(mkv))
        assertEquals("mp4", Downloads.container("\u0000\u0000\u0000\u0018ftypisom".toByteArray(Charsets.ISO_8859_1)))
        assertNull(Downloads.container(ByteArray(4)))
        assertEquals("a-b-c", Downloads.sanitise("A b/C"))
    }
}
