package pee.stream.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdaterTest {
    @Test
    fun comparesDottedVersions() {
        assertTrue(Updater.newer("3.0.10", "3.0.9"))
        assertTrue(Updater.newer("v3.1", "3.0.9"))
        assertTrue(Updater.newer("3.0.1", "3.0"))
        assertFalse(Updater.newer("3.0.0", "3.0"))
        assertFalse(Updater.newer("2.9.9", "3.0.0"))
        assertFalse(Updater.newer("latest", "3.0.0"))
        assertFalse(Updater.newer("3.0.0-beta", "3.0.0"))
    }

    @Test
    fun feedComesFromTheAccount() {
        assertEquals("https://codeberg.org/api/v1/repos/pee/android/releases/latest", Updater.feed("https://Codeberg.org/pee/"))
        assertNull(Updater.feed("http://codeberg.org/pee"))
        assertNull(Updater.feed("https://codeberg.org/pee/android"))
        assertNull(Updater.feed(""))
    }
}
