package pee.stream.android

object Captions {
    data class Cue(val start: Long, val end: Long, val text: String)

    private val timing = Regex("(?:(\\d+):)?(\\d{2}):(\\d{2})[.,](\\d{3})")

    fun parse(text: String): List<Cue> = text.replace("\r", "").split(Regex("\n\\s*\n")).mapNotNull { block ->
        val lines = block.lines()
        val index = lines.indexOfFirst { it.contains("-->") }
        if (index < 0) return@mapNotNull null
        val times = timing.findAll(lines[index]).toList()
        if (times.size != 2) return@mapNotNull null
        fun millis(match: MatchResult): Long {
            val (hours, minutes, seconds, millis) = match.destructured
            return (((hours.toLongOrNull() ?: 0) * 60 + minutes.toLong()) * 60 + seconds.toLong()) * 1000 + millis.toLong()
        }
        val start = millis(times[0])
        val end = millis(times[1])
        if (end <= start) null else Cue(start, end, lines.drop(index + 1).joinToString("\n").trimEnd())
    }

    fun at(cues: List<Cue>, time: Long, delay: Long): String =
        cues.filter { time >= it.start + delay && time < it.end + delay }.joinToString("\n") { it.text }

    fun combine(parts: List<String>): String {
        var firstMap: Long? = null
        val cues = parts.flatMap { part ->
            val map = Regex("X-TIMESTAMP-MAP=([^\\r\\n]+)").find(part)?.groupValues?.get(1)
            var offset = 0L
            if (map != null) {
                val local = Regex("LOCAL:([^,]+)").find(map)?.groupValues?.get(1)?.let { timing.find(it) }?.let { match ->
                        val (h, m, s, ms) = match.destructured
                        (((h.toLongOrNull() ?: 0) * 60 + m.toLong()) * 60 + s.toLong()) * 1000 + ms.toLong()
                    } ?: 0
                val mpeg = Regex("MPEGTS:(\\d+)").find(map)?.groupValues?.get(1)?.toLongOrNull()?.takeIf { it < (1L shl 33) } ?: 0
                if (firstMap == null) firstMap = mpeg
                var ticks = mpeg - firstMap!!
                if (ticks < -(1L shl 32)) ticks += 1L shl 33
                offset = ticks / 90 - local
            }
            parse(part).map { Cue((it.start + offset).coerceAtLeast(0), (it.end + offset).coerceAtLeast(0), it.text) }
        }.distinct().filter { it.end > it.start }.sortedBy { it.start }
        fun stamp(ms: Long) = "%02d:%02d:%02d.%03d".format(java.util.Locale.ROOT, ms / 3_600_000, ms / 60_000 % 60, ms / 1000 % 60, ms % 1000)
        return "WEBVTT\n\n" + cues.joinToString("\n\n") { "${stamp(it.start)} --> ${stamp(it.end)}\n${it.text}" } + "\n"
    }
}
