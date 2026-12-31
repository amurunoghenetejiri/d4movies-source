package pee.stream.android

import android.content.Context
import android.content.SharedPreferences
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL

object Links {
    private const val TIMEOUT = 8000
    private lateinit var prefs: SharedPreferences

    val site: String get() = clean(prefs.getString("site", null)).ifEmpty { BuildConfig.SITE }
    val codeberg: String get() = prefs.getString("codeberg", null).orEmpty()

    fun init(context: Context) {
        prefs = context.getSharedPreferences("links", Context.MODE_PRIVATE)
    }

    fun clean(value: String?): String {
        val text = value?.trim().orEmpty()
        if (text.isEmpty()) return ""
        return runCatching {
            val url = URL(text)
            if (url.protocol != "https") return ""
            val port = if (url.port == -1) "" else ":${url.port}"
            "https://${url.host.lowercase()}$port${url.path}".trimEnd('/')
        }.getOrDefault("")
    }

    fun origin(address: String): String = runCatching {
        val uri = URI(address)
        val port = if (uri.port == -1) "" else ":${uri.port}"
        "${uri.scheme}://${uri.host.lowercase()}$port"
    }.getOrDefault("")

    fun siteFromPage(html: String): String {
        val start = html.indexOf("class=\"entry-text\"")
        val body = if (start == -1) html else html.substring(start)
        val named = Regex("Domain:\\s*(?:<a[^>]*>)?\\s*([a-z0-9-]+(?:\\.[a-z0-9-]+)+)", RegexOption.IGNORE_CASE).find(body)
        val linked = Regex("href=\"https?://([a-z0-9-]+(?:\\.[a-z0-9-]+)+)", RegexOption.IGNORE_CASE).find(body)
        val host = (named ?: linked)?.groupValues?.get(1) ?: return ""
        return "https://${host.lowercase()}"
    }

    fun migration(candidate: String, status: Int, location: String?): Boolean {
        if (status != 301 && status != 308 || location == null) return false
        val target = runCatching { URI(location) }.getOrNull() ?: return false
        if (target.scheme != "https" || target.host == null || target.port != -1 || target.rawUserInfo != null ||
            target.rawQuery != null || target.rawFragment != null || target.rawPath !in setOf("", "/")
        ) return false
        return "https://${target.host.lowercase()}" == candidate
    }

    fun capped(input: java.io.InputStream, limit: Int, charset: java.nio.charset.Charset = Charsets.UTF_8): String {
        val out = java.io.ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            out.write(buffer, 0, count)
            if (out.size() > limit) throw java.io.IOException("Answer too large.")
        }
        return out.toString(charset.name())
    }

    fun meta(html: String, name: String): String {
        val tag = Regex("<meta[^>]+name=\"pstream:$name\"[^>]*>", RegexOption.IGNORE_CASE).find(html) ?: return ""
        return clean(Regex("content=\"([^\"]*)\"", RegexOption.IGNORE_CASE).find(tag.value)?.groupValues?.get(1))
    }

    private fun open(url: String, redirects: Boolean): HttpURLConnection =
        (URL(url).openConnection() as HttpURLConnection).apply {
            instanceFollowRedirects = redirects
            connectTimeout = TIMEOUT
            readTimeout = TIMEOUT
            setRequestProperty("Accept", "text/html")
        }

    private fun fetch(url: String): String {
        val connection = open(url, true)
        try {
            if (connection.responseCode !in 200..299) error("$url answered ${connection.responseCode}")
            val text = StringBuilder()
            connection.inputStream.bufferedReader().use { reader ->
                val buffer = CharArray(8192)
                while (true) {
                    val count = reader.read(buffer)
                    if (count < 0) break
                    check(text.length + count <= 1_048_576) { "page too large" }
                    text.append(buffer, 0, count)
                }
            }
            return text.toString()
        } finally {
            connection.disconnect()
        }
    }

    private fun confirmed(previous: String, candidate: String): Boolean {
        val connection = open("$previous/", false)
        return try {
            migration(candidate, connection.responseCode, connection.getHeaderField("Location"))
        } finally {
            connection.disconnect()
        }
    }

    fun releasePage(): String {
        if (codeberg.isNotEmpty()) return codeberg
        val page = runCatching { meta(fetch("$site/"), "codeberg") }.getOrDefault("")
        if (Updater.feed(page) != null) prefs.edit().putString("codeberg", page).apply()
        return page
    }

    fun refresh(): Boolean {
        val previous = site
        val found = runCatching { siteFromPage(fetch(BuildConfig.RENTRY)) }.getOrDefault("")
        val next = found.takeIf { it.isNotEmpty() && it != previous && runCatching { confirmed(previous, it) }.getOrDefault(false) }
            ?: previous
        val edit = prefs.edit().putString("site", next)
        runCatching { fetch("$next/") }.getOrNull()?.let { html ->
            meta(html, "codeberg").takeIf { it.isNotEmpty() }?.let { edit.putString("codeberg", it) }
        }
        edit.apply()
        return next != previous
    }
}
