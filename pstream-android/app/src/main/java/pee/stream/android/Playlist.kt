package pee.stream.android

import java.net.URL

object Playlist {
    private val attribute = Regex("([A-Z0-9-]+)=(\"[^\"]*\"|[^,]*)")

    class Variant(val url: String, val height: Int, val bandwidth: Long, val audio: String?, val subtitles: String?, val attributes: Map<String, String>)
    class Rendition(val type: String, val group: String?, val name: String, val language: String, val default: Boolean, val uri: String?, val line: String)
    class Asset(val url: String, val relative: String, val duration: Double)
    class Media(val text: String, val assets: List<Asset>, val duration: Double)

    fun attributes(text: String): Map<String, String> =
        attribute.findAll(text).associate { match ->
            val value = match.groupValues[2]
            match.groupValues[1] to if (value.startsWith("\"")) value.substring(1, value.length - 1) else value
        }

    fun replaceUri(line: String, replacement: String) = line.replace(Regex("URI=\"[^\"]*\""), "URI=\"$replacement\"")

    fun resolve(url: String, base: String): String? = runCatching {
        if (url.startsWith("?")) base.substringBefore('#').substringBefore('?') + url
        else URL(URL(base), url).toString()
    }.getOrNull()

    fun isMaster(text: String) = Regex("^#EXT-X-STREAM-INF:", RegexOption.MULTILINE).containsMatchIn(text)

    fun parseMaster(text: String, base: String): Pair<List<Variant>, List<Rendition>> {
        val lines = text.split(Regex("\r?\n"))
        val variants = ArrayList<Variant>()
        val renditions = ArrayList<Rendition>()
        lines.forEachIndexed { index, line ->
            if (line.startsWith("#EXT-X-STREAM-INF:")) {
                val attrs = attributes(line.removePrefix("#EXT-X-STREAM-INF:"))
                val uri = lines.drop(index + 1).map { it.trim() }.firstOrNull { it.isNotEmpty() && !it.startsWith("#") }
                val url = uri?.let { resolve(it, base) } ?: return@forEachIndexed
                val height = attrs["RESOLUTION"]?.substringAfter('x', "")?.toIntOrNull() ?: 0
                variants += Variant(url, height, attrs["BANDWIDTH"]?.toLongOrNull() ?: 0, attrs["AUDIO"], attrs["SUBTITLES"], attrs)
            } else if (line.startsWith("#EXT-X-MEDIA:")) {
                val attrs = attributes(line.removePrefix("#EXT-X-MEDIA:"))
                renditions += Rendition(
                    attrs["TYPE"].orEmpty(), attrs["GROUP-ID"], attrs["NAME"].orEmpty(), attrs["LANGUAGE"].orEmpty(),
                    attrs["DEFAULT"] == "YES", attrs["URI"]?.let { resolve(it, base) }, line,
                )
            }
        }
        return variants to renditions
    }

    private val kept = listOf("BANDWIDTH", "AVERAGE-BANDWIDTH", "RESOLUTION", "FRAME-RATE", "CODECS", "AUDIO", "SUBTITLES")
    private val quoted = setOf("CODECS", "AUDIO", "SUBTITLES")

    fun variantLine(attrs: Map<String, String>, audio: Boolean, subtitles: Boolean): String =
        "#EXT-X-STREAM-INF:" + kept.filter { name ->
            attrs[name] != null && (name != "AUDIO" || audio) && (name != "SUBTITLES" || subtitles)
        }.joinToString(",") { name ->
            val value = attrs.getValue(name).trim('"')
            if (name in quoted) "$name=\"$value\"" else "$name=$value"
        }

    fun pick(variants: List<Variant>, height: Int = 0): Variant? {
        if (variants.isEmpty()) return null
        val sorted = variants.sortedWith(compareByDescending<Variant> { it.height }.thenByDescending { it.bandwidth })
        if (height == 0) return sorted.first()
        return sorted.firstOrNull { it.height in 1..height } ?: sorted.last()
    }

    fun extension(url: String, fallback: String): String = runCatching {
        Regex("\\.([a-z0-9]{1,5})$", RegexOption.IGNORE_CASE).find(URL(url).path)?.let { ".${it.groupValues[1].lowercase()}" }
    }.getOrNull() ?: fallback

    fun rewrite(text: String, base: String, allocate: (String, String, String) -> String): Media {
        val assets = ArrayList<Asset>()
        var pending = 0.0
        fun take(raw: String, folder: String, fallback: String, duration: Double = 0.0): String? {
            val url = resolve(raw, base) ?: return null
            val relative = allocate(url, folder, extension(url, fallback))
            assets += Asset(url, relative, duration)
            return relative
        }
        val lines = text.split(Regex("\r?\n")).map { line ->
            val trimmed = line.trim()
            when {
                trimmed.isEmpty() -> line
                trimmed.startsWith("#EXTINF:") -> {
                    pending = trimmed.removePrefix("#EXTINF:").substringBefore(',').toDoubleOrNull() ?: 0.0
                    line
                }
                trimmed.startsWith("#EXT-X-KEY:") || trimmed.startsWith("#EXT-X-SESSION-KEY:") -> {
                    val attrs = attributes(trimmed)
                    val uri = attrs["URI"]
                    if (uri == null || attrs["METHOD"] == "NONE") line
                    else take(uri, "k", ".key")?.let { replaceUri(trimmed, it) } ?: line
                }
                trimmed.startsWith("#EXT-X-MAP:") -> {
                    val uri = attributes(trimmed)["URI"]
                    if (uri == null) line else take(uri, "s", ".mp4")?.let { replaceUri(trimmed, it) } ?: line
                }
                trimmed.startsWith("#") -> line
                else -> {
                    val relative = take(trimmed, "s", ".ts", pending)
                    pending = 0.0
                    relative ?: line
                }
            }
        }
        val unique = LinkedHashMap<String, Asset>()
        assets.forEach { unique[it.url] = it }
        return Media(lines.joinToString("\n"), unique.values.toList(), assets.sumOf { it.duration })
    }
}
