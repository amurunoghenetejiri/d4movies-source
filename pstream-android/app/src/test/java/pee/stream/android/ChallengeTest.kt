package pee.stream.android

import org.junit.Assert.*
import org.junit.Test

class ChallengeTest {
    @Test
    fun matchesDesktopDetectionWithoutOrdinaryForbiddenOrSiteFalsePositives() {
        assertTrue(Challenge.detect(403, mapOf("CF-Mitigated" to "challenge"), ""))
        assertTrue(Challenge.detect(429, mapOf("x-vercel-mitigated" to "challenge"), ""))
        assertTrue(Challenge.detect(202, mapOf("x-amzn-waf-action" to "captcha"), ""))
        assertTrue(Challenge.detect(403, mapOf("server" to "ddos-guard"), ""))
        val html = mapOf("content-type" to "text/html")
        for (marker in listOf("challenges.cloudflare.com", "_cf_chl_opt", "cf-chl-", "ddos-guard", "hcaptcha.com/1/api", "google.com/recaptcha", "sucuri_cloudproxy_js", "awswaf", "Vercel Security Checkpoint")) {
            assertTrue(marker, Challenge.detect(503, html, "<html>$marker</html>"))
            assertFalse(Challenge.detect(200, html, marker))
            assertFalse(Challenge.detect(403, mapOf("content-type" to "application/json"), marker))
        }
        assertFalse(Challenge.detect(403, html, "<h1>Forbidden</h1>"))
        assertFalse(Challenge.detect(403, mapOf("cf-mitigated" to "challenge"), "", own = true))
        assertFalse(Challenge.detect(503, html, " ".repeat(200_000) + "cf-chl-"))
    }

    @Test
    fun cookieMergeKeepsProviderCookiesAndReplacesOldClearance() {
        assertEquals("session=abc; cf_clearance=new; token=a=b", Challenge.mergeCookies("session=abc; cf_clearance=old", "cf_clearance=new; token=a=b"))
        assertEquals(mapOf("cf_clearance" to "new", "__ddg1_" to "ok"), Challenge.clearances("session=secret; cf_clearance=new; __ddg1_=ok"))
        assertTrue(Challenge.inPlace("https://challenges.cloudflare.com/turnstile/v0/"))
        assertTrue(Challenge.inPlace("https://www.google.com/recaptcha/api2/anchor"))
        assertFalse(Challenge.inPlace("https://challenges.cloudflare.com.attacker.test/"))
        assertFalse(Challenge.inPlace("https://www.google.com/search"))
    }
}
