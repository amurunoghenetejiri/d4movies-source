package pee.stream.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LinksTest {
    @Test
    fun siteFromRentry() {
        val html = """<div class="entry-text"><p>Domain: <a href="https://pee.st">PEE.ST</a></p></div>"""
        assertEquals("https://pee.st", Links.siteFromPage(html))
        assertEquals("", Links.siteFromPage("<p>nothing</p>"))
    }

    @Test
    fun migrationNeedsExactPermanentRedirect() {
        assertTrue(Links.migration("https://new.st", 301, "https://new.st/"))
        assertTrue(Links.migration("https://new.st", 308, "https://NEW.st"))
        assertFalse(Links.migration("https://new.st", 302, "https://new.st/"))
        assertFalse(Links.migration("https://new.st", 301, "https://evil.st/"))
        assertFalse(Links.migration("https://new.st", 301, "http://new.st/"))
        assertFalse(Links.migration("https://new.st", 301, "https://new.st/x"))
        assertFalse(Links.migration("https://new.st", 301, "https://new.st/?a=1"))
        assertFalse(Links.migration("https://new.st", 301, null))
    }

    @Test
    fun cleanKeepsHttpsOnly() {
        assertEquals("https://pee.st", Links.clean(" https://PEE.st/ "))
        assertEquals("", Links.clean("http://pee.st"))
        assertEquals("", Links.clean("javascript:alert(1)"))
        assertEquals("https://pee.st", Links.origin("https://pee.st/media/x?y"))
    }

    @Test
    fun metaTag() {
        val html = """<meta name="pstream:codeberg" content="https://codeberg.org/pee">"""
        assertEquals("https://codeberg.org/pee", Links.meta(html, "codeberg"))
        assertEquals("", Links.meta(html, "discord"))
    }

    @Test
    fun themeColour() {
        assertEquals(0xFF0A141E.toInt(), MainActivity.parseColor("rgb(10, 20, 30)"))
        assertEquals(0xFF0A141E.toInt(), MainActivity.parseColor("#0a141e"))
        assertTrue(MainActivity.luminance(0xFFFFFFFF.toInt()) > 0.5)
        assertNull(MainActivity.parseColor("transparent"))
    }
}
