package pee.stream.android

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LanTest {
    @Test
    fun findsThePrivateAddressOnDualStackNetworks() {
        val addresses = listOf("::1", "8.8.8.8", "192.168.1.20").map { java.net.InetAddress.getByName(it) }
        assertTrue(Lan.localAddress(addresses) == "192.168.1.20")
        assertTrue(Lan.localAddress(addresses.take(2)) == null)
    }

    @Test
    fun postsOnlyToThisNetwork() {
        assertTrue(Lan.local("192.168.1.20"))
        assertTrue(Lan.local("10.0.0.5"))
        assertTrue(Lan.local("172.16.4.1"))
        assertFalse(Lan.local("8.8.8.8"))
        assertFalse(Lan.local("127.0.0.1"))
        assertFalse(Lan.local("example.com"))
        assertFalse(Lan.local("192.168.1.20.evil.com"))
        assertFalse(Lan.local("192.168.1.300"))
        assertFalse(Lan.local("192.168.1"))
    }
}
