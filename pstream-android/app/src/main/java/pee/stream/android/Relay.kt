package pee.stream.android

import android.net.Uri
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

object Relay {
    private const val TIMEOUT = 20_000
    private const val LIMIT = 20 * 1024 * 1024

    private val cookieHosts = listOf(
        Regex("^(?:.*\\.)?ee3\\.me$"), Regex("^(?:.*\\.)?rips\\.cc$"), Regex("^(?:.*\\.)?m4ufree\\.(?:tv|to|pw)$"),
        Regex("^(?:.*\\.)?goojara\\.to$"), Regex("^(?:.*\\.)?levidia\\.ch$"), Regex("^(?:.*\\.)?wootly\\.ch$"),
        Regex("^(?:.*\\.)?multimovies\\.(?:sbs|online|cloud)$"),
    )
    private val responseNames = setOf(
        "access-control-allow-origin", "access-control-allow-methods", "access-control-allow-headers",
        "content-security-policy", "content-security-policy-report-only", "content-disposition",
    )

    class Rule(val domains: List<String>?, val pattern: Regex?, val request: Map<String, String>, val response: Map<String, String>) {
        fun matches(url: String, host: String): Boolean =
            domains?.any { Headers.matches(host, it) } == true || pattern?.containsMatchIn(url) == true
    }

    val rules = ConcurrentHashMap<Int, Rule>()
    @Volatile var userAgent = ""
    @Volatile var origin = ""
    @Volatile var solve: ((String, String) -> Boolean)? = null
    @Volatile var challengeFailed: ((String) -> Unit)? = null

    private fun strings(json: JSONObject?, keep: (String) -> Boolean = { true }): Map<String, String> {
        json ?: return emptyMap()
        return json.keys().asSequence().filter(keep).associateWith { json.optString(it) }
    }

    fun prepare(body: JSONObject): JSONObject {
        val domains = body.optJSONArray("targetDomains")?.let { list -> (0 until list.length()).map { list.optString(it).lowercase() } }
        val pattern = body.optString("targetRegex").takeIf { it.isNotEmpty() }?.let { runCatching { Regex(it) }.getOrNull() }
        rules[body.optInt("ruleId")] = Rule(
            domains, pattern, strings(body.optJSONObject("requestHeaders")),
            strings(body.optJSONObject("responseHeaders")) { it.lowercase() in responseNames },
        )
        return JSONObject().put("success", true)
    }

    fun fullUrl(path: String, base: String, query: JSONObject?): String {
        var left = base
        var right = path
        if (left.isNotEmpty() && !left.endsWith("/")) left += "/"
        if (right.startsWith("/")) right = right.substring(1)
        var full = left + right
        if (!Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(full)) full = "https://" + full.trimStart('/')
        if (query == null || query.length() == 0) return full
        val builder = Uri.parse(full).buildUpon()
        query.keys().forEach { builder.appendQueryParameter(it, query.optString(it)) }
        return builder.build().toString()
    }

    private fun pairs(value: Any?): List<Pair<String, String>> = when (value) {
        is JSONArray -> (0 until value.length()).mapNotNull { i ->
            value.optJSONArray(i)?.let { it.optString(0) to it.optString(1) }
        }
        is JSONObject -> value.keys().asSequence().map { it to value.optString(it) }.toList()
        else -> emptyList()
    }

    private fun encode(text: String) = URLEncoder.encode(text, "UTF-8")

    fun body(value: Any?, type: String): Pair<ByteArray, String?>? {
        if (value == null || value == JSONObject.NULL) return null
        return when (type) {
            "FormData" -> {
                val boundary = "----pstream" + UUID.randomUUID().toString().replace("-", "")
                val text = StringBuilder()
                for ((key, item) in pairs(value)) {
                    text.append("--$boundary\r\nContent-Disposition: form-data; name=\"${key.replace("\"", "%22")}\"\r\n\r\n$item\r\n")
                }
                text.append("--$boundary--\r\n")
                text.toString().toByteArray() to "multipart/form-data; boundary=$boundary"
            }
            "URLSearchParams" -> {
                val text = if (value is String) value else pairs(value).joinToString("&") { "${encode(it.first)}=${encode(it.second)}" }
                text.toByteArray() to "application/x-www-form-urlencoded;charset=UTF-8"
            }
            "object" -> value.toString().toByteArray() to "application/json"
            else -> value.toString().toByteArray() to "text/plain;charset=UTF-8"
        }
    }

    private class Answer(val status: Int, val url: String, val headers: Map<String, String>, val stream: InputStream, val connection: HttpURLConnection)

    private fun send(start: String, method: String, given: Map<String, String>, payload: Pair<ByteArray, String?>?): Answer {
        var headers = Headers.clean(start, given, origin)
        var url = start
        var verb = method
        var data = payload
        val cookies = CookieManager.getInstance()
        repeat(10) {
            val connection = URL(url).openConnection() as HttpURLConnection
            connection.instanceFollowRedirects = false
            connection.connectTimeout = TIMEOUT
            connection.readTimeout = TIMEOUT
            connection.requestMethod = verb
            for ((name, value) in headers) connection.setRequestProperty(name, value)
            val merged = Challenge.mergeCookies(headers.entries.firstOrNull { it.key.equals("cookie", true) }?.value.orEmpty(), cookies.getCookie(url).orEmpty())
            if (merged.isNotEmpty()) connection.setRequestProperty("Cookie", merged)
            data?.let { (bytes, type) ->
                if (type != null && headers.keys.none { it.equals("content-type", true) }) connection.setRequestProperty("Content-Type", type)
                connection.doOutput = true
                connection.setFixedLengthStreamingMode(bytes.size)
                connection.outputStream.use { it.write(bytes) }
            }
            val status = connection.responseCode
            connection.headerFields.filterKeys { it?.equals("set-cookie", true) == true }.values.flatten().forEach { cookies.setCookie(url, it) }
            val location = connection.getHeaderField("Location")
            if (status in listOf(301, 302, 303, 307, 308) && location != null) {
                connection.disconnect()
                val next = URL(URL(url), location).toString()
                require(URL(next).protocol in listOf("http", "https") && URL(next).userInfo == null) { "Invalid redirect" }
                require(connection.url.protocol != "https" || URL(next).protocol == "https") { "Insecure redirect" }
                if (Links.origin(next) != Links.origin(url)) {
                    headers = Headers.clean(next, headers, origin, crossed = true)
                }
                url = next
                if (status == 303 || (status in 301..302 && verb == "POST")) {
                    verb = "GET"
                    data = null
                }
                return@repeat
            }
            val names = HashMap<String, String>()
            connection.headerFields.forEach { (name, values) -> if (name != null) names[name.lowercase()] = values.joinToString(", ") }
            val stream = (if (status >= 400) connection.errorStream else connection.inputStream) ?: ByteArrayInputStream(ByteArray(0))
            return Answer(status, url, names, stream, connection)
        }
        error("too many redirects")
    }

    fun request(body: JSONObject): JSONObject = try {
        val url = fullUrl(body.optString("url").ifEmpty { error("No url") }, body.optString("baseUrl"), body.optJSONObject("query"))
        val method = body.optString("method").ifEmpty { "GET" }.uppercase()
        val given = strings(body.optJSONObject("headers"))
        val agent = given.entries.firstOrNull { it.key.equals("user-agent", true) }?.value ?: userAgent
        val request = given.filterKeys { !it.equals("user-agent", true) } + ("User-Agent" to agent)
        val payload = body(body.opt("body"), body.optString("bodyType"))
        fun read(answer: Answer): String = try {
            answer.stream.use { input ->
                val out = java.io.ByteArrayOutputStream()
                val buffer = ByteArray(16384)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    check(out.size() + count <= LIMIT) { "response too large" }
                    out.write(buffer, 0, count)
                }
                out.toString("UTF-8")
            }
        } finally {
            answer.connection.disconnect()
        }
        var answer = send(url, method, request, payload)
        var text = read(answer)
        if (Challenge.detect(answer.status, answer.headers, text, Links.origin(answer.url) == origin)) {
            val target = if (method == "GET") answer.url else Links.origin(answer.url) + "/"
            if (solve?.invoke(target, agent) == true) {
                answer = send(url, method, request, payload)
                text = read(answer)
                if (Challenge.detect(answer.status, answer.headers, text)) challengeFailed?.invoke(target)
            }
        }
        val headers = JSONObject(Headers.visible(answer.headers))
        if (cookieHosts.any { it.matches(URL(answer.url).host) }) {
            headers.put("Set-Cookie", CookieManager.getInstance().getCookie(answer.url).orEmpty().replace("; ", ", "))
            headers.put("Access-Control-Allow-Credentials", "true")
        }
        val json = answer.headers["content-type"]?.contains("application/json") == true
        val parsed: Any = if (json) runCatching { JSONTokener(text).nextValue() }.getOrDefault(text) else text
        JSONObject().put("success", true).put(
            "response",
            JSONObject().put("statusCode", answer.status).put("headers", headers).put("finalUrl", answer.url).put("body", parsed),
        )
    } catch (error: Exception) {
        JSONObject().put("success", false).put("error", error.message ?: error.javaClass.simpleName)
    }

    private val cors = mapOf(
        "Access-Control-Allow-Origin" to "*",
        "Access-Control-Allow-Methods" to "GET, POST, PUT, DELETE, PATCH, OPTIONS",
        "Access-Control-Allow-Headers" to "*",
    )

    fun intercept(request: WebResourceRequest): WebResourceResponse? {
        if (rules.isEmpty()) return null
        val url = request.url.toString()
        if (Challenge.inPlace(url)) return null
        val host = request.url.host?.lowercase() ?: return null
        if (request.url.scheme != "https" && request.url.scheme != "http") return null
        val matched = rules.values.filter { it.matches(url, host) }
        if (matched.isEmpty()) return null
        if (request.method == "OPTIONS") return WebResourceResponse("text/plain", "utf-8", 204, "No Content", cors, ByteArrayInputStream(ByteArray(0)))
        if (request.method != "GET") return null
        val ambient = Headers.clean(url, request.requestHeaders, origin, ambient = true).filterKeys { !it.equals("accept-encoding", true) }
        val headers = Headers.clean(url, Headers.merge(ambient, *matched.map { it.request }.toTypedArray()), origin)
        return runCatching {
            val answer = send(url, "GET", headers, null)
            val out = HashMap<String, String>()
            Headers.visible(answer.headers).forEach { (name, value) -> if (!name.startsWith("access-control-") && name != "content-encoding") out[name] = value }
            matched.forEach { out.putAll(it.response) }
            out.putAll(cors)
            val type = answer.headers["content-type"]?.substringBefore(';')?.trim().orEmpty().ifEmpty { "application/octet-stream" }
            val reason = if (answer.status in 200..299) "OK" else "Error"
            WebResourceResponse(type, null, answer.status, reason, out, answer.stream)
        }.getOrNull()
    }
}
