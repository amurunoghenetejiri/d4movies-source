package pee.stream.android

import org.junit.Assert.assertEquals
import org.junit.Test

class CaptionsTest {
    @Test
    fun combinesOfflineHlsCaptionsWithoutDuplicateBoundaryCuesAndMapsLocalTimestamps() {
        val first = "WEBVTT\nX-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:900000\n\n00:01.000 --> 00:03.000\nFirst"
        val next = "WEBVTT\nX-TIMESTAMP-MAP=MPEGTS:1800000,LOCAL:00:00:00.000\n\n00:01.000 --> 00:03.000\nNext"
        val cues = Captions.parse(Captions.combine(listOf(first, first, next)))
        assertEquals(2, cues.size)
        assertEquals("First", Captions.at(cues, 2000, 0))
        assertEquals("Next", Captions.at(cues, 12000, 0))
        assertEquals("Next", Captions.at(cues, 13000, 1000))
        assertEquals("", Captions.at(cues, 12000, 2000))
    }

    @Test
    fun srtDelaySeekAndOff() {
        val cues = Captions.parse("1\r\n00:00:01,250 --> 00:00:03,000\r\nHello\r\nworld\r\n\r\n2\r\n00:00:05,000 --> 00:00:06,000\r\nLater")
        assertEquals("Hello\nworld", Captions.at(cues, 1750, 500))
        assertEquals("", Captions.at(cues, 1749, 500))
        assertEquals("Later", Captions.at(cues, 5000, 0))
        assertEquals("Hello\nworld", Captions.at(cues, 1250, 0))
        assertEquals("", Captions.at(cues, 3000, 0))
        assertEquals("", Captions.at(emptyList(), 2000, 0))
        assertEquals("Hello\nworld", Captions.at(cues, 750, -500))
    }

    @Test
    fun vttSettingsOverlapAndMalformed() {
        val cues = Captions.parse("WEBVTT\n\none\n00:01.000 --> 00:03.000 align:start\n<b>One</b>\n\n00:02.000 --> 00:04.000\nTwo\n\nbad --> cue\nIgnored\n\n00:04.000 --> 00:03.000\nIgnored")
        assertEquals(2, cues.size)
        assertEquals("<b>One</b>\nTwo", Captions.at(cues, 2000, 0))
    }
}
