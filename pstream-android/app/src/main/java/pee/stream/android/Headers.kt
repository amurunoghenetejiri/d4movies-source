package pee.stream.android

import java.net.URI

internal object Headers {
    private val credentials = Regex("^(authorization|proxy-authorization|cookie|cookie2|x-.*(token|key|session|auth|secret).*)$", RegexOption.IGNORE_CASE)
    private val identifiers = Regex("^(x-p-?stream(-.+)?|x-device(-.+)?|device-id|x-requested-with)$", RegexOption.IGNORE_CASE)

    fun matches(host: String, domain: String): Boolean =
        domain.isNotEmpty() && (host.equals(domain, true) || host.endsWith(".$domain", true))

    fun merge(vararg maps: Map<String, String>): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        maps.forEach { map -> map.forEach { (name, value) ->
            out.keys.removeAll { it.equals(name, true) }
            out[name] = value
        } }
        return out
    }

    fun clean(url: String, headers: Map<String, String>, site: String, ambient: Boolean = false, crossed: Boolean = false): Map<String, String> {
        val own = runCatching { URI(site).host }.getOrNull().orEmpty().removePrefix("www.")
        val first = matches(URI(url).host.orEmpty(), own)
        return headers.filter { (name, value) ->
            when {
                crossed && credentials.matches(name) -> false
                !first && identifiers.matches(name) -> name.equals("x-requested-with", true) && value == "XMLHttpRequest"
                !first && ambient && (name.equals("referer", true) || name.equals("origin", true)) ->
                    !matches(runCatching { URI(value).host }.getOrNull().orEmpty(), own)
                else -> true
            }
        }
    }

    fun visible(headers: Map<String, String>) = headers.filterKeys {
        !it.equals("set-cookie", true) && !it.equals("set-cookie2", true)
    }
}
