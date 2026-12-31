package pee.stream.android

import android.content.Context
import android.os.Environment
import android.webkit.WebResourceResponse
import android.webkit.CookieManager
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

object Downloads {
    const val OFFLINE = "/__app/offline/"
    const val MEDIA = "/__app/media/"
    private const val WORKERS = 6
    private const val ATTEMPTS = 3
    private const val RESUME = 1024 * 1024L
    private const val PLAYLIST = "stream.m3u8"
    private const val DETAILS = "details.json"
    private const val HEAD = 192 * 1024
    private const val PRIVATE_ERROR = "Private downloads are unavailable."
    private val headers = mapOf(
        "User-Agent" to "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36",
        "Accept" to "*/*",
        "Accept-Language" to "en-US,en;q=0.9",
    )
    private val types = mapOf(
        ".m3u8" to "application/vnd.apple.mpegurl", ".ts" to "video/mp2t", ".mp4" to "video/mp4", ".mkv" to "video/x-matroska",
        ".webm" to "video/webm", ".mov" to "video/quicktime", ".avi" to "video/x-msvideo", ".m4s" to "video/iso.segment",
        ".aac" to "audio/aac", ".vtt" to "text/vtt", ".srt" to "text/plain", ".jpg" to "image/jpeg", ".png" to "image/png",
        ".webp" to "image/webp", ".json" to "application/json",
    )
    private val image = Regex("^https?://[^\\s\"']+\\.(?:jpg|jpeg|png|webp|svg)(?:\\?[^\\s\"']*)?$", RegexOption.IGNORE_CASE)

    class HttpError(val status: Int, val retryAfter: Long?, message: String) : IOException(message)
    class Cancelled : IOException("aborted")

    class Record(val id: String) {
        var media = JSONObject()
        var source = JSONObject()
        val protectedMedia get() = source.optBoolean("protectedMedia")
        fun localSource() = JSONObject().put("type", source.optString("type")).put("protectedMedia", true)
            .put("generation", source.optString("generation"))
        var quality: String? = null
        var captions = JSONArray()
        var images = JSONObject()
        var metadata: Any? = null
        var assets: List<Playlist.Asset>? = null
        var playback: String? = null
        var status = "queued"
        var completed = 0
        var total = 0
        val bytes = AtomicLong()
        var error: String? = null
        var createdAt = System.currentTimeMillis()
        var updatedAt = createdAt
        var completedAt: Long? = null
        var duration = 0.0
        var doneDuration = 0.0
        var bandwidth = 0L
        var expected = 0L
        var audioLanguage: String? = null
        var audioLanguages = JSONArray()
        var subtitles = JSONArray()
        var stored = JSONObject()
        var storedCaptions = JSONArray()
        var playlistCaptions = JSONArray()
        var storedDetails: String? = null
        val missing = ConcurrentHashMap.newKeySet<String>()
        var speed = 0.0
        var speedAt = 0L
        var speedBytes = 0L

        fun disk(): JSONObject {
            if (!protectedMedia) requirePublic(source)
            return JSONObject()
            .put("id", id).put("media", media).put("source", if (protectedMedia) localSource() else source).put("quality", quality).put("captions", if (protectedMedia) null else captions)
            .put("images", if (protectedMedia) null else images).put("metadata", if (protectedMedia) null else metadata ?: JSONObject.NULL).put("playback", playback).put("status", status)
            .put("completed", completed).put("total", total).put("bytes", bytes.get()).put("error", error)
            .put("createdAt", createdAt).put("updatedAt", updatedAt).put("completedAt", completedAt).put("duration", duration)
            .put("bandwidth", bandwidth).put("expected", expected).put("audioLanguage", audioLanguage)
            .put("audioLanguages", audioLanguages).put("subtitles", subtitles).put("stored", stored)
            .put("storedCaptions", storedCaptions).put("storedDetails", storedDetails)
            .put("playlistCaptions", playlistCaptions)
            .put("missing", JSONArray(missing.sorted()))
            .put("assets", if (protectedMedia) null else assets?.let { list -> JSONArray(list.map { JSONArray().put(it.url).put(it.relative).put(it.duration) }) })
        }

        companion object {
            fun read(json: JSONObject): Record = Record(json.getString("id")).apply {
                media = json.optJSONObject("media") ?: JSONObject()
                source = json.optJSONObject("source") ?: JSONObject()
                quality = json.optString("quality").takeIf { json.has("quality") && !json.isNull("quality") }
                captions = json.optJSONArray("captions") ?: JSONArray()
                images = json.optJSONObject("images") ?: JSONObject()
                metadata = json.opt("metadata")?.takeIf { it != JSONObject.NULL }
                playback = json.optString("playback").takeIf { !json.isNull("playback") && it.isNotEmpty() }
                status = json.optString("status", "queued")
                completed = json.optInt("completed")
                total = json.optInt("total")
                bytes.set(json.optLong("bytes"))
                error = json.optString("error").takeIf { !json.isNull("error") && it.isNotEmpty() }
                createdAt = json.optLong("createdAt", createdAt)
                updatedAt = json.optLong("updatedAt", updatedAt)
                completedAt = json.optLong("completedAt").takeIf { !json.isNull("completedAt") && it > 0 }
                duration = json.optDouble("duration", 0.0)
                bandwidth = json.optLong("bandwidth")
                expected = json.optLong("expected")
                audioLanguage = json.optString("audioLanguage").takeIf { !json.isNull("audioLanguage") && it.isNotEmpty() }
                audioLanguages = json.optJSONArray("audioLanguages") ?: JSONArray()
                subtitles = json.optJSONArray("subtitles") ?: JSONArray()
                stored = json.optJSONObject("stored") ?: JSONObject()
                storedCaptions = json.optJSONArray("storedCaptions") ?: JSONArray()
                playlistCaptions = json.optJSONArray("playlistCaptions") ?: JSONArray()
                storedDetails = json.optString("storedDetails").takeIf { !json.isNull("storedDetails") && it.isNotEmpty() }
                json.optJSONArray("missing")?.let { list -> for (i in 0 until list.length()) missing += list.getString(i) }
                assets = json.optJSONArray("assets")?.let { list ->
                    (0 until list.length()).map { i -> list.getJSONArray(i).let { Playlist.Asset(it.getString(0), it.getString(1), it.optDouble(2, 0.0)) } }
                }
                if (privateSource(source) && status != "done") {
                    status = "paused"
                    error = if (protectedMedia) null else PRIVATE_ERROR
                }
            }
        }
    }

    private class Host(val name: String) {
        @Volatile var limit = WORKERS
        @Volatile var pauseUntil = 0L
        var clean = 0
    }

    private lateinit var root: File
    private lateinit var app: Context
    @Volatile var origin = ""
    var onChange: ((JSONArray) -> Unit)? = null

    private val records = ConcurrentHashMap<String, Record>()
    private val running = ConcurrentHashMap<String, AtomicBoolean>()
    private val pending = ArrayList<String>()
    private val hosts = ConcurrentHashMap<String, Host>()
    private val media = object : LinkedHashMap<String, Pair<String, Map<String, String>>>() {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Pair<String, Map<String, String>>>) = size > 64
    }
    private val runner = Executors.newSingleThreadExecutor()
    private val pool = Executors.newFixedThreadPool(WORKERS + 2)
    private val emitting = AtomicBoolean()
    @Volatile private var started = false

    fun init(context: Context) {
        if (started) return
        started = true
        app = context.applicationContext
        root = File(context.getExternalFilesDir(Environment.DIRECTORY_MOVIES) ?: context.filesDir, "P-Stream").apply { mkdirs() }
        root.listFiles()?.filter { it.isDirectory }?.forEach { dir ->
            val record = runCatching { Record.read(JSONObject(File(dir, "meta.json").readText())) }.getOrNull()
            if (record == null || record.id != dir.name) return@forEach
            if (record.status == "downloading" || record.status == "queued") {
                record.status = "queued"
                synchronized(pending) { pending += record.id }
            }
            records[record.id] = record
            if (record.status == "done" && record.subtitles.length() > 0 && record.playlistCaptions.length() == 0) {
                runCatching { playlistCaptions(record); persist(record) }
            }
        }
        pump()
    }

    fun sanitise(value: String?): String =
        value.orEmpty().lowercase().replace(Regex("[^a-z0-9-]+"), "-").trim('-').take(80)

    private fun dir(id: String) = File(root, id)

    private fun asset(id: String, relative: String?) = relative?.let { "$origin$OFFLINE$id/$it" }

    fun busy() = running.isNotEmpty() || synchronized(pending) { pending.isNotEmpty() }

    private fun estimate(r: Record): Long? = when {
        r.status == "done" -> r.bytes.get().takeIf { it > 0 }
        r.expected > 0 -> r.expected
        r.duration > 0 && r.doneDuration > 0 && r.bytes.get() > 0 ->
            (r.bytes.get() + (r.duration - r.doneDuration) * (r.bytes.get() / r.doneDuration)).toLong()
        r.duration > 0 && r.bandwidth > 0 -> (r.bandwidth / 8.0 * r.duration).toLong()
        r.completed > 0 && r.total > 0 -> r.bytes.get() / r.completed * r.total
        else -> null
    }

    fun public(r: Record): JSONObject = JSONObject()
        .put("protectedMedia", r.protectedMedia)
        .put("id", r.id).put("media", r.media).put("quality", r.quality ?: JSONObject.NULL).put("status", r.status)
        .put("completed", r.completed).put("total", r.total).put("bytes", r.bytes.get()).put("error", r.error ?: JSONObject.NULL)
        .put("speed", if (r.status == "downloading" && r.speed > 0) r.speed.toLong() else JSONObject.NULL)
        .put("estimatedBytes", estimate(r) ?: JSONObject.NULL)
        .put("audioLanguage", r.audioLanguage ?: JSONObject.NULL).put("audioLanguages", r.audioLanguages)
        .put("embeddedSubtitles", r.subtitles)
        .put("captions", JSONArray(listOf(r.storedCaptions, r.playlistCaptions).flatMap { list -> (0 until list.length()).map { i ->
            val c = list.getJSONObject(i)
            JSONObject().put("language", c.optString("language")).put("label", c.opt("label")).put("url", asset(r.id, c.optString("file")))
        } }))
        .put("poster", asset(r.id, r.stored.optString("poster").ifEmpty { null }) ?: JSONObject.NULL)
        .put("backdrop", asset(r.id, r.stored.optString("backdrop").ifEmpty { null }) ?: JSONObject.NULL)
        .put("details", asset(r.id, r.storedDetails) ?: JSONObject.NULL)
        .put("position", position(r.id))
        .put("missing", JSONArray(r.missing.sorted()))
        .put("url", asset(r.id, r.playback) ?: JSONObject.NULL)
        .put("createdAt", r.createdAt).put("updatedAt", r.updatedAt).put("completedAt", r.completedAt ?: JSONObject.NULL)

    fun list(): JSONArray = JSONArray(records.values.sortedBy { it.createdAt }.map(::public))

    fun get(id: String): Any = records[sanitise(id)]?.let(::public) ?: JSONObject.NULL

    fun position(id: String) = app.getSharedPreferences("positions", Context.MODE_PRIVATE).getFloat(sanitise(id), 0f).toDouble()

    fun remember(id: String, time: Double, duration: Double) {
        if (!records.containsKey(sanitise(id))) return
        app.getSharedPreferences("positions", Context.MODE_PRIVATE).edit()
            .putFloat(sanitise(id), resumePosition(time, duration).toFloat()).apply()
        emit()
    }

    internal fun resumePosition(time: Double, duration: Double): Double =
        if (!time.isFinite() || time < 0 || (duration.isFinite() && duration > 0 && time >= duration - 5)) 0.0 else time

    private fun emit() {
        if (!emitting.compareAndSet(false, true)) return
        pool.execute {
            Thread.sleep(500)
            emitting.set(false)
            onChange?.invoke(list())
        }
    }

    private fun persist(r: Record) {
        r.updatedAt = System.currentTimeMillis()
        runCatching {
            dir(r.id).mkdirs()
            val tmp = File(dir(r.id), "meta.json.tmp")
            tmp.writeText(r.disk().toString())
            tmp.renameTo(File(dir(r.id), "meta.json"))
        }
        emit()
    }

    private fun sample(r: Record) {
        val now = System.currentTimeMillis()
        if (r.speedAt == 0L) {
            r.speedAt = now
            r.speedBytes = r.bytes.get()
            return
        }
        val elapsed = now - r.speedAt
        if (elapsed < 1000) return
        val rate = (r.bytes.get() - r.speedBytes) * 1000.0 / elapsed
        r.speed = if (r.speed == 0.0) rate else r.speed + (rate - r.speed) / 4
        r.speedAt = now
        r.speedBytes = r.bytes.get()
    }

    private fun host(url: String): Host {
        val name = runCatching { URL(url).host }.getOrDefault("")
        return hosts.getOrPut(name) { Host(name) }
    }

    private class Scope(val root: String, val range: String? = null) : Map<String, String> by emptyMap()
    private val relay = Regex("play=([\\w-]{32})&part=\\d{1,5}\\.(mp4|m3u8|media)")
    private val cdn = Regex("(^|\\.)(febbox\\.com|torbox\\.app|tb-cdn\\.(io|st|pw|cx|earth))$", RegexOption.IGNORE_CASE)

    internal fun protectedTarget(url: String, root: String, site: String = origin): Boolean {
        val target = java.net.URI(url)
        val base = java.net.URI(root)
        require(target.scheme == "https" && target.port == -1 && target.userInfo == null && target.fragment == null && target.host != null)
        if (base.rawPath == "/torbox") {
            val host = java.net.URI(site).host ?: throw IOException(PRIVATE_ERROR)
            require(target.host == host || target.host.endsWith(".$host"))
            val session = relay.matchEntire(base.rawQuery.orEmpty()) ?: throw IOException(PRIVATE_ERROR)
            require(target.host == base.host && target.rawPath == base.rawPath &&
                relay.matchEntire(target.rawQuery.orEmpty())?.groupValues?.get(1) == session.groupValues[1])
            return true
        }
        require((target.host == "hls.shegu.net" || cdn.containsMatchIn(target.host)) && !target.host.equals("api.torbox.app", true))
        return false
    }

    internal fun open(url: String, extra: Map<String, String>): HttpURLConnection {
        if (extra is Scope) {
            val authenticated = protectedTarget(url, extra.root)
            val connection = URL(url).openConnection() as HttpURLConnection
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = 20_000
            connection.readTimeout = 20_000
            extra.range?.let { connection.setRequestProperty("Range", it) }
            if (authenticated) {
                val cookie = Challenge.cookies(CookieManager.getInstance().getCookie(url).orEmpty())["__Host-torbox"]
                if (cookie == null || !Regex("[\\w-]{43}").matches(cookie)) throw IOException(PRIVATE_ERROR)
                connection.setRequestProperty("Cookie", "__Host-torbox=$cookie")
                connection.setRequestProperty("Origin", origin)
            }
            val status = connection.responseCode
            if (status !in 200..299) {
                connection.disconnect()
                throw HttpError(status, null, "HTTP $status")
            }
            return connection
        }
        var target = url
        var crossed = false
        repeat(10) {
            val connection = URL(target).openConnection() as HttpURLConnection
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 20_000
            connection.readTimeout = 20_000
            val rules = Relay.rules.values.filter { it.matches(target, URL(target).host.lowercase()) }.map { it.request }
            val all = Headers.clean(target, Headers.merge(headers, *rules.toTypedArray(), extra), origin, crossed = crossed)
            all.forEach { (name, value) -> connection.setRequestProperty(name, value) }
            val status = connection.responseCode
            val location = connection.getHeaderField("Location")
            if (status in listOf(301, 302, 303, 307, 308) && location != null) {
                connection.disconnect()
                val next = URL(URL(target), location)
                require(next.protocol in listOf("http", "https") && next.userInfo == null) { "Invalid redirect" }
                require(connection.url.protocol != "https" || next.protocol == "https") { "Insecure redirect" }
                crossed = crossed || Links.origin(next.toString()) != Links.origin(target)
                target = next.toString()
                return@repeat
            }
            if (status !in 200..299) {
                val retry = connection.getHeaderField("Retry-After")?.toLongOrNull()?.times(1000)
                connection.disconnect()
                throw HttpError(status, retry, "HTTP $status")
            }
            return connection
        }
        throw IOException("too many redirects")
    }

    private fun permanent(e: Throwable) = e is HttpError && e.status in 400..499 && e.status != 408 && e.status != 429

    private fun pause(ms: Long, cancel: AtomicBoolean) {
        val end = System.currentTimeMillis() + ms
        while (System.currentTimeMillis() < end) {
            if (cancel.get()) throw Cancelled()
            Thread.sleep(minOf(200, end - System.currentTimeMillis()).coerceAtLeast(1))
        }
    }

    private fun <T> retry(url: String, cancel: AtomicBoolean, optional: Boolean = false, task: () -> T): T {
        val state = host(url)
        var last: Throwable? = null
        for (attempt in 0 until if (optional) ATTEMPTS else 24) {
            if (cancel.get()) throw Cancelled()
            try {
                val wait = state.pauseUntil - System.currentTimeMillis()
                if (wait > 0) pause(wait, cancel)
                val result = task()
                synchronized(state) {
                    state.clean += 1
                    if (state.clean >= 20 && state.limit < WORKERS) {
                        state.limit += 1
                        state.clean = 0
                    }
                }
                return result
            } catch (e: Throwable) {
                last = e
                if (cancel.get() || e is Cancelled || (!optional && permanent(e))) throw e
                val limited = e is HttpError && e.status == 429
                if ((optional || !limited) && attempt >= ATTEMPTS - 1) throw e
                val delay = if (limited) {
                    val base = (e as HttpError).retryAfter ?: minOf((2000 * Math.pow(1.6, attempt.toDouble())).toLong(), 60_000)
                    (base + Math.random() * 800).toLong().also { ms ->
                        synchronized(state) {
                            val now = System.currentTimeMillis()
                            if (state.pauseUntil <= now) state.limit = maxOf(1, state.limit / 2)
                            state.pauseUntil = maxOf(state.pauseUntil, now + ms)
                            state.clean = 0
                        }
                    }
                } else 400L shl attempt
                pause(delay, cancel)
            }
        }
        throw last ?: IOException("failed")
    }

    private fun text(url: String, extra: Map<String, String>, cancel: AtomicBoolean, optional: Boolean = false): String = retry(url, cancel, optional) {
        val connection = open(url, extra)
        try {
            connection.inputStream.use { Links.capped(it, 16 * 1024 * 1024) }
        } finally {
            connection.disconnect()
        }
    }

    private fun total(connection: HttpURLConnection, offset: Long): Long? {
        connection.getHeaderField("Content-Range")?.let { Regex("/(\\d+)\\s*$").find(it) }?.let { return it.groupValues[1].toLong() }
        val length = connection.getHeaderField("Content-Length")?.toLongOrNull() ?: return null
        return if (length > 0) length + if (connection.responseCode == 206) offset else 0 else null
    }

    internal fun save(url: String, target: File, extra: Map<String, String>, cancel: AtomicBoolean, optional: Boolean = false, progress: ((Long, Long?) -> Unit)? = null): Long {
        if (target.isFile) return target.length()
        target.parentFile?.mkdirs()
        val part = File(target.path + ".part")
        retry(url, cancel, optional) {
            val offset = if (part.isFile && part.length() >= RESUME) part.length() else 0L
            val connection = open(url, when {
                offset <= 0 -> extra
                extra is Scope -> Scope(extra.root, "bytes=$offset-")
                else -> extra + ("Range" to "bytes=$offset-")
            })
            try {
                val append = offset > 0 && connection.responseCode == 206
                var written = if (append) offset else 0L
                progress?.invoke(written, total(connection, offset))
                if (connection.contentType?.startsWith("text/html", true) == true) throw HttpError(502, null, "HTML instead of media")
                val declared = connection.getHeaderField("Content-Length")?.toLongOrNull() ?: 0
                val encoded = connection.getHeaderField("Content-Encoding") != null
                var received = 0L
                connection.inputStream.use { input ->
                    FileOutputStream(part, append).use { output ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            if (cancel.get()) throw Cancelled()
                            val count = input.read(buffer)
                            if (count < 0) break
                            output.write(buffer, 0, count)
                            received += count
                            written += count
                            progress?.invoke(written, null)
                        }
                    }
                }
                if (part.length() == 0L || (declared > 0 && !encoded && received < declared)) {
                    throw HttpError(502, null, "Short read: $received of $declared bytes")
                }
            } finally {
                connection.disconnect()
            }
        }
        if (!part.renameTo(target)) throw IOException("could not store $target")
        return target.length()
    }

    private fun <T> each(items: List<T>, cancel: AtomicBoolean, limit: () -> Int = { WORKERS }, work: (T) -> Unit) {
        if (items.isEmpty()) return
        val next = AtomicInteger()
        val failure = java.util.concurrent.atomic.AtomicReference<Throwable?>()
        val workers = (0 until minOf(WORKERS, items.size)).map { index ->
            pool.submit {
                while (failure.get() == null && !cancel.get()) {
                    if (index >= limit()) {
                        Thread.sleep(500)
                        continue
                    }
                    val i = next.getAndIncrement()
                    if (i >= items.size) break
                    try {
                        work(items[i])
                    } catch (e: Throwable) {
                        failure.compareAndSet(null, e)
                    }
                }
            }
        }
        workers.forEach { runCatching { it.get() } }
        if (cancel.get()) throw Cancelled()
        failure.get()?.let { throw it }
    }

    private fun sourceHeaders(r: Record): Map<String, String> {
        if (r.protectedMedia) return Scope(r.source.getString("url"))
        val out = LinkedHashMap<String, String>()
        for (key in listOf("preferredHeaders", "headers")) {
            r.source.optJSONObject(key)?.let { h -> h.keys().forEach { out[it] = h.optString(it) } }
        }
        return out
    }

    private fun privateSource(source: JSONObject?): Boolean {
        if (source == null) return false
        if (source.has("local") || source.has("handle") || source.optBoolean("private") || source.optBoolean("protectedMedia")) return true
        for (key in listOf("headers", "preferredHeaders")) {
            val fields = source.optJSONObject(key) ?: continue
            if (fields.keys().asSequence().any { Regex("^(authorization|proxy-authorization|cookie)$", RegexOption.IGNORE_CASE).matches(it) }) return true
        }
        return runCatching {
            val url = java.net.URI(source.optString("url"))
            url.userInfo != null ||
                url.scheme in listOf("pstream-media", "pstream-offline") ||
                Regex("(^|\\.)(febbox\\.com|torbox\\.app|tb-cdn\\.(io|st|pw|cx|earth))$", RegexOption.IGNORE_CASE).containsMatchIn(url.host.orEmpty()) ||
                Regex("/(torbox|febbox)(/|$)|/__app/(media|offline)/", RegexOption.IGNORE_CASE).containsMatchIn(url.path.orEmpty())
        }.getOrDefault(false)
    }

    internal fun requirePublic(source: JSONObject?) {
        if (privateSource(source)) throw IOException(PRIVATE_ERROR)
    }

    internal fun optional(r: Record, name: String, cancel: AtomicBoolean, work: () -> Unit): Boolean {
        return try {
            if (cancel.get()) throw Cancelled()
            work()
            r.missing.remove(name)
            true
        } catch (e: Exception) {
            if (cancel.get() || e is Cancelled) throw e
            r.missing.add(name)
            false
        }
    }

    private fun collect(r: Record, cancel: AtomicBoolean) {
        val extra = sourceHeaders(r)
        val dir = dir(r.id)
        val prefix = if (r.protectedMedia) r.source.getString("generation") + "/" else ""
        fun write(name: String, text: String) {
            if (r.protectedMedia) require(text.trimStart().startsWith("#EXTM3U") &&
                !Regex("https?:|[?&](play|token)=|URI=\"(?![a-z0-9./-]+\")", RegexOption.IGNORE_CASE).containsMatchIn(text))
            File(dir, name).writeText(text)
        }
        val allocated = HashMap<String, String>()
        val allocate = { url: String, folder: String, ext: String ->
            synchronized(allocated) { allocated.getOrPut(url) { "$prefix$folder/${allocated.size.toString().padStart(5, '0')}$ext" } }
        }
        val url = r.source.getString("url")
        val top = text(url, extra, cancel)
        if (!Playlist.isMaster(top)) {
            val media = Playlist.rewrite(top, url, allocate)
            write(PLAYLIST, media.text)
            r.duration = media.duration
            r.assets = media.assets
            r.playback = PLAYLIST
            return
        }
        val (variants, renditions) = Playlist.parseMaster(top, url)
        val variant = Playlist.pick(variants, if (r.protectedMedia) r.quality?.toIntOrNull() ?: 0 else 0)
            ?: throw IOException("No playable variant in master playlist")
        if (variant.height > 0) r.quality = variant.height.toString()
        val video = Playlist.rewrite(text(variant.url, extra, cancel), variant.url, allocate)
        r.duration = video.duration
        r.bandwidth = variant.attributes["AVERAGE-BANDWIDTH"]?.toLongOrNull() ?: variant.bandwidth
        val audio = renditions.filter { it.type == "AUDIO" && variant.audio != null && it.group == variant.audio }
        val subs = renditions.filter { it.type == "SUBTITLES" && it.uri != null && it.group == variant.subtitles }
        val assets = ArrayList(video.assets)
        if (audio.isEmpty() && subs.isEmpty()) {
            write(PLAYLIST, video.text)
            r.assets = assets
            r.playback = PLAYLIST
            return
        }
        write("video.m3u8", video.text)
        val lines = ArrayList<String>()
        val keptAudio = ArrayList<String>()
        var defaultAudio: String? = null
        audio.forEachIndexed { index, rendition ->
            val name = if (audio.size == 1) "audio.m3u8" else "audio-$index.m3u8"
            val uri = rendition.uri
            if (uri == null) {
                if (rendition.line.contains("URI=")) throw IOException("Invalid audio playlist URL")
                lines += rendition.line
            } else {
                val playlist = text(uri, extra, cancel)
                if (!playlist.trimStart().startsWith("#EXTM3U")) throw IOException("Invalid audio playlist")
                val list = Playlist.rewrite(playlist, uri, allocate)
                write(name, list.text)
                assets += list.assets
                lines += Playlist.replaceUri(rendition.line, name)
            }
            val language = rendition.language.ifEmpty { rendition.name.ifEmpty { "unknown" } }
            keptAudio += language
            if (rendition.default && defaultAudio == null) defaultAudio = language
        }
        r.audioLanguage = defaultAudio ?: keptAudio.firstOrNull()
        r.audioLanguages = JSONArray(keptAudio)
        val keptSubs = ArrayList<String>()
        subs.forEachIndexed { index, rendition ->
            val name = "sub-$index.m3u8"
            optional(r, name, cancel) {
                val list = Playlist.rewrite(text(rendition.uri!!, extra, cancel, optional = true), rendition.uri, allocate)
                each(list.assets, cancel) { item ->
                    save(item.url, File(dir, item.relative), extra, cancel, optional = true)
                }
                write(name, list.text)
                lines += Playlist.replaceUri(rendition.line, name)
                keptSubs += rendition.language.ifEmpty { rendition.name.ifEmpty { "unknown" } }
            }
        }
        write(PLAYLIST,
            (listOf("#EXTM3U") + lines + Playlist.variantLine(variant.attributes, keptAudio.isNotEmpty(), keptSubs.isNotEmpty()) + "video.m3u8" + "")
                .joinToString("\n"),
        )
        r.subtitles = JSONArray(keptSubs)
        r.assets = ArrayList(assets.distinctBy { it.relative })
        r.playback = PLAYLIST
    }

    private fun playlistCaptions(r: Record, cancel: AtomicBoolean = AtomicBoolean()) {
        val master = file(r.id, PLAYLIST) ?: return
        if (!Playlist.isMaster(master.readText())) return
        val captions = JSONArray()
        val (_, renditions) = Playlist.parseMaster(master.readText(), "https://local.invalid/")
        renditions.filter { it.type == "SUBTITLES" && it.uri != null }.forEach { rendition ->
            val name = URL(rendition.uri).path.removePrefix("/")
            if (!Regex("^sub-\\d+\\.m3u8$").matches(name)) return@forEach
            val output = name.removeSuffix(".m3u8") + ".vtt"
            optional(r, output, cancel) {
                val playlist = file(r.id, name) ?: throw IOException("Missing subtitle playlist")
                val parts = playlist.readLines().map { it.trim() }.filter { it.isNotEmpty() && !it.startsWith("#") }.map { relative ->
                    val part = file(r.id, relative) ?: throw IOException("Missing subtitle segment")
                    part.readText()
                }
                val text = Captions.combine(parts)
                if (Captions.parse(text).isEmpty()) throw IOException("Empty subtitles")
                val tmp = File(dir(r.id), "$output.tmp")
                tmp.writeText(text)
                if (!tmp.renameTo(File(dir(r.id), output))) throw IOException("Could not store subtitles")
                captions.put(JSONObject().put("language", rendition.language).put("label", rendition.name).put("file", output))
            }
        }
        r.playlistCaptions = captions
    }

    private fun images(value: Any?, found: MutableSet<String>) {
        when (value) {
            is String -> if (image.matches(value)) found += value
            is JSONArray -> for (i in 0 until value.length()) images(value.opt(i), found)
            is JSONObject -> value.keys().forEach { images(value.opt(it), found) }
        }
    }

    private fun localise(value: Any?, map: Map<String, String>): Any? = when (value) {
        is String -> map[value] ?: value
        is JSONArray -> JSONArray((0 until value.length()).map { localise(value.opt(it), map) })
        is JSONObject -> JSONObject().also { out -> value.keys().forEach { out.put(it, localise(value.opt(it), map)) } }
        else -> value
    }

    private fun extras(r: Record, cancel: AtomicBoolean) {
        val dir = dir(r.id)
        val stored = JSONObject()
        r.images.keys().forEach { key ->
            if (!key.matches(Regex("[a-z]{1,20}"))) return@forEach
            val url = r.images.optString(key).ifEmpty { return@forEach }
            optional(r, "$key.jpg", cancel) {
                save(url, File(dir, "$key.jpg"), emptyMap(), cancel, optional = true)
                stored.put(key, "$key.jpg")
            }
        }
        r.stored = stored
        val captions = JSONArray()
        for (i in 0 until r.captions.length()) {
            val caption = r.captions.optJSONObject(i) ?: continue
            val url = caption.optString("url").ifEmpty { continue }
            val relative = "c/${sanitise(caption.optString("language")).ifEmpty { "sub" }}-$i${if (caption.optString("format") == "srt") ".srt" else ".vtt"}"
            val extra = caption.optJSONObject("headers")?.let { h -> h.keys().asSequence().associateWith { h.optString(it) } } ?: emptyMap()
            optional(r, relative, cancel) {
                save(url, File(dir, relative), extra, cancel, optional = true)
                captions.put(JSONObject().put("language", caption.optString("language")).put("label", caption.opt("label")).put("file", relative))
            }
        }
        r.storedCaptions = captions
        val metadata = r.metadata ?: return
        val found = LinkedHashSet<String>()
        images(metadata, found)
        val map = ConcurrentHashMap<String, String>()
        each(found.withIndex().toList(), cancel) { (index, url) ->
            val relative = "i/${index.toString().padStart(5, '0')}${Playlist.extension(url, ".jpg")}"
            optional(r, relative, cancel) {
                save(url, File(dir, relative), emptyMap(), cancel, optional = true)
                map[url] = asset(r.id, relative)!!
            }
        }
        optional(r, DETAILS, cancel) {
            File(dir, DETAILS).writeText(localise(metadata, map).toString())
            r.storedDetails = DETAILS
            r.metadata = null
        }
    }

    private fun realName(dir: File, name: String): String {
        val head = ByteArray(256)
        val read = FileInputStream(File(dir, name)).use { it.read(head) }.coerceAtLeast(0)
        val real = container(head.copyOf(read))?.let { "video.$it" } ?: name
        if (real != name) File(dir, name).renameTo(File(dir, real))
        return real
    }

    fun container(head: ByteArray): String? {
        if (head.size < 12) return null
        val latin = String(head, Charsets.ISO_8859_1)
        if (head[0] == 0x1a.toByte() && head[1] == 0x45.toByte() && head[2] == 0xdf.toByte() && head[3] == 0xa3.toByte())
            return if (latin.take(64).contains("webm")) "webm" else "mkv"
        val box = latin.substring(4, 12)
        if (box.startsWith("ftyp")) return if (box.substring(4) == "qt  ") "mov" else "mp4"
        if (latin.startsWith("RIFF") && latin.substring(8, 12) == "AVI ") return "avi"
        if (latin.startsWith("FLV")) return "flv"
        if (head[0] == 0x47.toByte() && head.size > 188 && head[188] == 0x47.toByte()) return "ts"
        return null
    }

    private fun fileName(source: JSONObject): String {
        val declared = source.optString("container").lowercase().removePrefix(".")
        if (declared in setOf("mp4", "mkv", "webm")) return "video.$declared"
        val ext = Playlist.extension(source.optString("url"), ".mp4")
        return if (ext in setOf(".mp4", ".mkv", ".webm")) "video$ext" else "video.mp4"
    }

    private fun run(r: Record) {
        val cancel = AtomicBoolean()
        running[r.id] = cancel
        DownloadService.update(app)
        val dir = dir(r.id)
        r.status = "downloading"
        r.error = null
        r.speed = 0.0
        r.speedAt = 0
        persist(r)
        var side: java.util.concurrent.Future<*>? = null
        try {
            dir.mkdirs()
            side = pool.submit { extras(r, cancel) }
            if (r.source.optString("type") == "file") {
                r.total = 1
                r.completed = 0
                persist(r)
                val name = if (r.protectedMedia) r.source.getString("generation") + "/video.mp4" else fileName(r.source)
                val size = save(r.source.getString("url"), File(dir, name), sourceHeaders(r), cancel) { written, total ->
                    r.bytes.set(written)
                    if (total != null) r.expected = total
                    sample(r)
                    emit()
                }
                r.bytes.set(size)
                r.expected = size
                r.completed = 1
                r.playback = if (r.protectedMedia) name else realName(dir, name)
            } else {
                if (r.assets.isNullOrEmpty()) collect(r, cancel)
                val assets = r.assets.orEmpty()
                r.total = assets.size
                r.completed = 0
                r.bytes.set(0)
                r.doneDuration = 0.0
                persist(r)
                val extra = sourceHeaders(r)
                val segments = host(assets.firstOrNull { it.duration > 0 }?.url ?: r.source.optString("url"))
                each(assets, cancel, { segments.limit }) { item ->
                    val size = save(item.url, File(dir, item.relative), extra, cancel)
                    synchronized(r) {
                        r.bytes.addAndGet(size)
                        r.completed += 1
                        r.doneDuration += item.duration
                        sample(r)
                    }
                    emit()
                }
            }
            try {
                side.get()
            } catch (e: java.util.concurrent.ExecutionException) {
                throw e.cause ?: e
            }
            if (r.subtitles.length() > 0) optional(r, "playlist-captions", cancel) { playlistCaptions(r, cancel) }
            if (cancel.get()) r.status = "paused" else {
                r.status = "done"
                r.completedAt = System.currentTimeMillis()
            }
        } catch (e: Throwable) {
            if (cancel.get() || e is Cancelled) r.status = "paused" else {
                r.status = "error"
                r.error = if (r.protectedMedia) "Download failed" else e.message ?: e.javaClass.simpleName
            }
        } finally {
            cancel.set(true)
            runCatching { side?.get() }
            if (r.status == "done" && r.protectedMedia) {
                r.assets = null
                r.source = r.localSource()
            }
            running.remove(r.id)
            r.speed = 0.0
            persist(r)
            DownloadService.update(app)
        }
    }

    private fun pump() {
        runner.execute {
            while (true) {
                val id = synchronized(pending) { if (pending.isEmpty()) null else pending.removeAt(0) } ?: break
                val record = records[id] ?: continue
                if (record.status != "queued") continue
                run(record)
            }
            DownloadService.update(app)
        }
    }

    private fun stop(id: String) {
        synchronized(pending) { pending.remove(id) }
        running[id]?.set(true)
    }

    private fun waitStopped(id: String) {
        while (running.containsKey(id)) Thread.sleep(50)
    }

    fun start(request: JSONObject): JSONObject {
        val id = sanitise(request.optString("id")).ifEmpty { throw IOException("A download needs an id") }
        var source = request.optJSONObject("source")
        if (running[id]?.get() == true) waitStopped(id)
        val existing = records[id]
        if (source?.optBoolean("protectedMedia") == true) {
            val url = source.getString("url")
            val type = source.getString("type")
            require(type == "hls" || type == "file")
            if (protectedTarget(url, url)) require(url.endsWith(if (type == "file") "&part=0.mp4" else "&part=0.m3u8"))
            if (existing != null && (!existing.protectedMedia || existing.status == "done" || running.containsKey(id))) return public(existing)
            val identity = "$type:${request.optString("quality")}:$url"
            val generation = java.security.MessageDigest.getInstance("SHA-256").digest(identity.toByteArray()).take(12).joinToString("") { "%02x".format(it) }
            source = JSONObject().put("url", url).put("type", type).put("protectedMedia", true).put("generation", generation)
        } else {
            requirePublic(source)
            if (existing?.protectedMedia == true) {
                if (source != null || !existing.source.has("url")) throw IOException("Reopen the title to resume")
            } else requirePublic(existing?.source)
        }
        val changed = existing != null && source?.optString("url")?.let { it.isNotEmpty() && it != existing.source.optString("url") } == true
        if (existing != null && !changed && (running.containsKey(id) || existing.status == "done")) return public(existing)
        var record = existing
        if (changed) {
            stop(id)
            waitStopped(id)
            if (source?.optBoolean("protectedMedia") != true) dir(id).deleteRecursively()
            record = null
        } else if (record != null) {
            record.status = "queued"
            record.error = null
        }
        if (record == null) {
            if (source?.optString("url").isNullOrEmpty()) throw IOException("A download needs a source url")
            record = Record(id).apply {
                media = request.optJSONObject("media") ?: JSONObject()
                this.source = source!!
                quality = request.optString("quality").takeIf { request.has("quality") && !request.isNull("quality") && it.isNotEmpty() }
                captions = request.optJSONArray("captions") ?: JSONArray()
                images = request.optJSONObject("images") ?: JSONObject()
                metadata = request.opt("metadata")?.takeIf { it != JSONObject.NULL }
                createdAt = existing?.createdAt ?: System.currentTimeMillis()
            }
        }
        records[id] = record
        persist(record)
        synchronized(pending) { if (id !in pending) pending += id }
        pump()
        return public(record)
    }

    fun pause(id: String): Any {
        val key = sanitise(id)
        stop(key)
        val record = records[key] ?: return JSONObject.NULL
        if (record.status != "done") {
            record.status = "paused"
            persist(record)
        }
        return public(record)
    }

    fun resume(id: String): Any {
        val record = records[sanitise(id)] ?: return JSONObject.NULL
        if (record.status == "done") return public(record)
        return start(JSONObject().put("id", record.id))
    }

    fun remove(id: String): JSONObject {
        val key = sanitise(id)
        if (key.isEmpty()) return JSONObject().put("success", false)
        records.remove(key)
        emit()
        stop(key)
        waitStopped(key)
        dir(key).deleteRecursively()
        app.getSharedPreferences("positions", Context.MODE_PRIVATE).edit().remove(key).apply()
        return JSONObject().put("success", true)
    }

    fun clear() = records.keys.toList().forEach(::remove)

    fun register(request: JSONObject): String {
        val url = request.optString("url")
        if (!Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(url)) throw IOException("A media url must be http(s)")
        val extra = HashMap<String, String>()
        request.optJSONObject("headers")?.let { h -> h.keys().forEach { if (Regex("^[a-z0-9-]+$", RegexOption.IGNORE_CASE).matches(it)) extra[it] = h.optString(it) } }
        val token = UUID.randomUUID().toString().replace("-", "")
        synchronized(media) { media[token] = url to extra }
        return "$origin$MEDIA$token/video${Playlist.extension(url, ".mp4")}"
    }

    fun probe(request: JSONObject): Any {
        val source = request.optJSONObject("source") ?: return JSONObject.NULL
        requirePublic(source)
        val url = source.optString("url").ifEmpty { return JSONObject.NULL }
        val extra = LinkedHashMap<String, String>()
        for (key in listOf("preferredHeaders", "headers")) source.optJSONObject(key)?.let { h -> h.keys().forEach { extra[it] = h.optString(it) } }
        val cancel = AtomicBoolean()
        return try {
            if (source.optString("type") == "file") {
                val connection = try {
                    open(url, extra + ("Range" to "bytes=0-${HEAD - 1}"))
                } catch (e: HttpError) {
                    return JSONObject().put("failed", e.status)
                } catch (e: java.net.SocketTimeoutException) {
                    return JSONObject().put("failed", "timeout")
                } catch (e: IOException) {
                    return JSONObject().put("failed", "unreachable")
                }
                try {
                    val bytes = total(connection, 0)
                    val began = System.currentTimeMillis()
                    val head = connection.inputStream.use { input ->
                        val out = java.io.ByteArrayOutputStream()
                        val buffer = ByteArray(16384)
                        while (out.size() < HEAD) {
                            val count = input.read(buffer)
                            if (count < 0) break
                            out.write(buffer, 0, count)
                        }
                        out.toByteArray()
                    }
                    val latin = String(head, Charsets.ISO_8859_1)
                    JSONObject().put("bytes", bytes ?: JSONObject.NULL).put("estimated", false).put("height", JSONObject.NULL)
                        .put("container", container(head) ?: JSONObject.NULL)
                        .put("codecs", JSONObject().put("video", codec(latin, videoCodecs) ?: JSONObject.NULL).put("audio", codec(latin, audioCodecs) ?: JSONObject.NULL))
                        .put("subtitles", JSONObject.NULL)
                        .put("speed", head.size * 1000L / maxOf(20, System.currentTimeMillis() - began))
                } finally {
                    connection.disconnect()
                }
            } else {
                var target = url
                var body = text(target, extra, cancel)
                var bandwidth = 0L
                var height: Int? = null
                if (Playlist.isMaster(body)) {
                    val variant = Playlist.pick(Playlist.parseMaster(body, target).first) ?: return JSONObject.NULL
                    bandwidth = variant.attributes["AVERAGE-BANDWIDTH"]?.toLongOrNull() ?: variant.bandwidth
                    height = variant.height.takeIf { it > 0 }
                    target = variant.url
                    body = text(target, extra, cancel)
                }
                val media = Playlist.rewrite(body, target) { _, _, _ -> "x" }
                val bytes: Long? = if (bandwidth > 0 && media.duration > 0) (bandwidth / 8.0 * media.duration).toLong() else null
                JSONObject().put("bytes", bytes ?: JSONObject.NULL).put("estimated", true).put("height", height ?: JSONObject.NULL)
            }
        } catch (_: Exception) {
            JSONObject.NULL
        }
    }

    private val videoCodecs = listOf(
        "V_MPEGH/ISO/HEVC" to "hevc", "V_MPEG4/ISO/AVC" to "h264", "V_AV1" to "av1", "V_VP9" to "vp9", "V_VP8" to "vp8",
        "hvc1" to "hevc", "hev1" to "hevc", "avc1" to "h264", "avc3" to "h264", "av01" to "av1", "vp09" to "vp9",
    )
    private val audioCodecs = listOf(
        "A_AAC" to "aac", "A_EAC3" to "eac3", "A_AC3" to "ac3", "A_DTS" to "dts", "A_TRUEHD" to "truehd", "A_OPUS" to "opus",
        "A_VORBIS" to "vorbis", "A_FLAC" to "flac", "A_MPEG/L3" to "mp3", "mp4a" to "aac", "ec-3" to "eac3", "ac-3" to "ac3", "Opus" to "opus",
    )

    private fun codec(text: String, table: List<Pair<String, String>>): String? =
        table.map { (needle, name) -> text.indexOf(needle) to name }.filter { it.first >= 0 }.minByOrNull { it.first }?.second

    fun range(header: String?, size: Long): LongRange? {
        if (size <= 0) return null
        val match = Regex("^bytes=(\\d*)-(\\d*)$").find(header?.trim() ?: return null) ?: return null
        val (a, b) = match.destructured
        if (a.isEmpty() && b.isEmpty()) return null
        val start: Long
        val end: Long
        if (a.isEmpty()) {
            val suffix = b.toLongOrNull()?.takeIf { it > 0 } ?: return null
            start = maxOf(0, size - suffix)
            end = size - 1
        } else {
            start = a.toLongOrNull() ?: return null
            end = if (b.isEmpty()) size - 1 else minOf(b.toLongOrNull() ?: return null, size - 1)
        }
        return if (start > end || start >= size) null else start..end
    }

    private val shared = mapOf(
        "Accept-Ranges" to "bytes", "Cache-Control" to "no-cache", "X-Content-Type-Options" to "nosniff",
    )

    private fun response(status: Int, type: String, headers: Map<String, String>, body: InputStream) =
        WebResourceResponse(type, null, status, if (status in 200..299) "OK" else "Error", headers, body)

    private val inert = setOf(
        "application/vnd.apple.mpegurl", "application/x-mpegurl", "application/dash+xml", "application/octet-stream",
        "text/vtt", "application/x-subrip", "image/jpeg", "image/png", "image/webp",
    )

    private fun empty(status: Int) = response(status, "text/plain", shared, ByteArrayInputStream(ByteArray(0)))

    fun serve(path: String, rangeHeader: String?): WebResourceResponse? {
        if (path.startsWith(MEDIA)) return serveMedia(path.removePrefix(MEDIA).substringBefore('/'), rangeHeader)
        if (!path.startsWith(OFFLINE)) return null
        val rest = android.net.Uri.decode(path.removePrefix(OFFLINE))
        val file = file(rest.substringBefore('/'), rest.substringAfter('/', "")) ?: return empty(404)
        val type = types[".${file.extension.lowercase()}"] ?: "application/octet-stream"
        val size = file.length()
        val span = range(rangeHeader, size)
        if (rangeHeader != null && span == null) return response(416, type, shared + ("Content-Range" to "bytes */$size"), ByteArrayInputStream(ByteArray(0)))
        if (span == null) return response(200, type, shared + ("Content-Length" to "$size"), FileInputStream(file))
        return response(206, type, shared + mapOf("Content-Range" to "bytes ${span.first}-${span.last}/$size", "Content-Length" to "${span.last - span.first + 1}"), slice(file, span))
    }

    internal fun slice(file: File, span: LongRange): InputStream {
        val input = FileInputStream(file)
        try {
            input.channel.position(span.first)
            return Bounded(input, span.last - span.first + 1, span.first)
        } catch (e: Exception) {
            input.close()
            throw e
        }
    }

    fun file(id: String, relative: String): File? {
        val key = sanitise(id)
        if (key.isEmpty() || relative.isEmpty()) return null
        val base = dir(key).canonicalFile
        val file = File(base, relative).canonicalFile
        return file.takeIf { it.path.startsWith(base.path + File.separator) && !it.name.startsWith("meta.json") && it.isFile }
    }

    fun mediaTarget(url: String): Pair<String, Map<String, String>>? {
        val path = runCatching { URL(url).path }.getOrNull() ?: return null
        if (!path.startsWith(MEDIA)) return null
        return synchronized(media) { media[path.removePrefix(MEDIA).substringBefore('/')] }
    }

    private fun serveMedia(token: String, rangeHeader: String?): WebResourceResponse {
        val (url, extra) = synchronized(media) { media[token] } ?: return empty(404)
        return try {
            val connection = open(url, if (rangeHeader != null) extra + ("Range" to rangeHeader) else extra)
            val out = HashMap<String, String>()
            listOf("Content-Type", "Content-Range", "Accept-Ranges", "Last-Modified", "ETag").forEach { name ->
                connection.getHeaderField(name)?.let { out[name] = it }
            }
            out.putIfAbsent("Accept-Ranges", "bytes")
            val type = connection.contentType?.substringBefore(';')?.trim()?.lowercase()
                ?.takeIf { it.startsWith("video/") || it.startsWith("audio/") || it in inert } ?: "application/octet-stream"
            out["Content-Type"] = type
            out["X-Content-Type-Options"] = "nosniff"
            out["Content-Security-Policy"] = "sandbox"
            val span = out["Content-Range"]?.let { Regex("^bytes (\\d+)-(\\d+)/").find(it.trim()) }
                ?.destructured?.let { (a, b) -> a.toLong() to b.toLong() }
            val body = if (connection.responseCode == 206 && span != null)
                Bounded(connection.inputStream, span.second - span.first + 1, span.first) else connection.inputStream
            response(connection.responseCode, type, out, body)
        } catch (e: HttpError) {
            empty(e.status)
        } catch (_: IOException) {
            empty(502)
        }
    }

    internal class Bounded(private val input: InputStream, private var left: Long, private var start: Long = 0) : InputStream() {
        override fun read(): Int = if (left <= 0) -1 else input.read().also { if (it >= 0) left-- }
        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (left <= 0) return -1
            val count = input.read(b, off, minOf(len.toLong(), left).toInt())
            if (count > 0) left -= count
            return count
        }
        override fun skip(n: Long): Long {
            if (start > 0 && n == start) {
                start = 0
                return n
            }
            val count = input.skip(minOf(n, left))
            if (count > 0) left -= count
            return count
        }
        override fun available(): Int = minOf(Int.MAX_VALUE.toLong(), start + left).toInt()
        override fun close() = input.close()
    }

    fun active(): Record? = running.keys.firstOrNull()?.let { records[it] }
}
