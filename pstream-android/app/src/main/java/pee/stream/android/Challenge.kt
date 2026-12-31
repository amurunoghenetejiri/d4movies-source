package pee.stream.android

object Challenge {
    const val widget = """(() => {
        const frames = [...document.querySelectorAll('iframe[src]')].filter(frame => {
            const {hostname, protocol, pathname} = new URL(frame.src, location.href);
            if (protocol !== 'https:') return false;
            return hostname === 'challenges.cloudflare.com' ||
                (['google.com','www.google.com','recaptcha.net','www.recaptcha.net'].includes(hostname) && pathname.startsWith('/recaptcha/')) ||
                hostname === 'newassets.hcaptcha.com';
        });
        const visible = frames.filter(frame => {
            const r = frame.getBoundingClientRect();
            const style = getComputedStyle(frame);
            return r.width >= 100 && r.height >= 40 && style.visibility === 'visible' && style.opacity !== '0';
        });
        if (!visible.length) return frames.length ? 0 : -1;
        if (!document.getElementById('verification-view')) {
            const style = document.createElement('style');
            style.id = 'verification-view';
            style.textContent = 'html,body{background:white!important;overflow:hidden!important}body,body *{visibility:hidden!important}iframe[data-verification-view]{visibility:visible!important;position:fixed!important;left:50%!important;top:50%!important;transform:translate(-50%,-50%)!important;max-width:100vw!important;max-height:100vh!important;z-index:2147483647!important}';
            document.head.appendChild(style);
            if (!style.sheet) return 0;
        }
        visible.forEach(frame => frame.setAttribute('data-verification-view',''));
        return getComputedStyle(document.body).visibility === 'hidden' &&
            visible.some(frame => getComputedStyle(frame).visibility === 'visible') ? 1 : 0;
    })()"""

    private val body = Regex("challenges\\.cloudflare\\.com|_cf_chl_opt|cf-chl-|ddos-guard|hcaptcha\\.com/1/api|google\\.com/recaptcha|sucuri_cloudproxy_js|awswaf|vercel security checkpoint", RegexOption.IGNORE_CASE)
    val title = Regex("just a moment|attention required|checking (?:your|the) browser|one more step|security check|verify(?:ing)? (?:that )?you are (?:a )?human|human verification|ddos-guard|ddos protection|sucuri website firewall|captcha|vercel security checkpoint", RegexOption.IGNORE_CASE)
    private val clearance = Regex("^(?:cf_clearance|__ddg\\w*|_vcrcs|aws-waf-token|sucuri_cloudproxy_uuid_\\w+)$", RegexOption.IGNORE_CASE)

    fun detect(status: Int, headers: Map<String, String>, text: String, own: Boolean = false): Boolean {
        if (own) return false
        val h = headers.mapKeys { it.key.lowercase() }.mapValues { it.value.lowercase() }
        if (h["cf-mitigated"] == "challenge" || h["x-vercel-mitigated"] == "challenge") return true
        if (Regex("challenge|captcha").containsMatchIn(h["x-amzn-waf-action"].orEmpty())) return true
        if (status !in setOf(202, 403, 405, 429, 503)) return false
        if (h["server"].orEmpty().contains("ddos-guard")) return true
        return h["content-type"].orEmpty().contains("html") && body.containsMatchIn(text.take(200_000))
    }

    fun cookies(text: String): Map<String, String> = text.split(';').mapNotNull { pair ->
        val name = pair.substringBefore('=').trim()
        if (name.isEmpty() || !pair.contains('=')) null else name to pair.substringAfter('=').trim()
    }.toMap()

    fun clearances(text: String) = cookies(text).filterKeys { clearance.matches(it) }

    fun mergeCookies(given: String, browser: String) =
        (cookies(given) + cookies(browser)).entries.joinToString("; ") { "${it.key}=${it.value}" }

    fun inPlace(url: String): Boolean {
        val host = runCatching { java.net.URL(url).host.lowercase() }.getOrDefault("")
        return host == "challenges.cloudflare.com" ||
            (host in setOf("google.com", "www.google.com", "recaptcha.net", "www.recaptcha.net") && url.contains("/recaptcha/")) ||
            host == "newassets.hcaptcha.com"
    }
}
