package pee.stream.android

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSpec
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection

@androidx.annotation.OptIn(UnstableApi::class)
internal class MediaSource(private val root: String, private val headers: Map<String, String>) : BaseDataSource(true) {
    private var connection: HttpURLConnection? = null
    private var stream: InputStream? = null
    private var remaining = C.LENGTH_UNSET.toLong()
    private var started = false

    override fun open(dataSpec: DataSpec): Long {
        if (dataSpec.httpMethod != DataSpec.HTTP_METHOD_GET) throw IOException("Unsupported media method")
        transferInitializing(dataSpec)
        val url = dataSpec.uri.toString()
        val extra = Headers.clean(url, Headers.merge(headers, dataSpec.httpRequestHeaders), Downloads.origin,
            crossed = Links.origin(url) != Links.origin(root))
        val range = if (dataSpec.position != 0L || dataSpec.length != C.LENGTH_UNSET.toLong()) {
            mapOf("Range" to "bytes=${dataSpec.position}-${if (dataSpec.length == C.LENGTH_UNSET.toLong()) "" else dataSpec.position + dataSpec.length - 1}")
        } else emptyMap()
        try {
            val opened = Downloads.open(url, Headers.merge(extra, mapOf("Accept-Encoding" to "identity"), range))
            connection = opened
            val input = opened.inputStream
            stream = input
            transferStarted(dataSpec)
            started = true
            var skip = if (opened.responseCode == 200) dataSpec.position else 0L
            val length = opened.getHeaderFieldLong("Content-Length", -1)
            remaining = if (dataSpec.length != C.LENGTH_UNSET.toLong()) dataSpec.length else if (length >= 0) length - skip else C.LENGTH_UNSET.toLong()
            if (remaining < 0 && length >= 0) throw EOFException()
            val buffer = ByteArray(8192)
            while (skip > 0) {
                val count = input.read(buffer, 0, minOf(skip, buffer.size.toLong()).toInt())
                if (count < 0) throw EOFException()
                skip -= count
                bytesTransferred(count)
            }
            return remaining
        } catch (error: Exception) {
            close()
            throw error
        }
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        if (remaining == 0L) return C.RESULT_END_OF_INPUT
        val count = stream!!.read(buffer, offset, if (remaining >= 0) minOf(length.toLong(), remaining).toInt() else length)
        if (count < 0) {
            if (remaining > 0) throw EOFException()
            return C.RESULT_END_OF_INPUT
        }
        if (remaining >= 0) remaining -= count
        bytesTransferred(count)
        return count
    }

    override fun getUri(): Uri? = connection?.url?.toString()?.let(Uri::parse)

    override fun getResponseHeaders(): Map<String, List<String>> =
        connection?.headerFields?.filterKeys { it != null && !it.equals("set-cookie", true) && !it.equals("set-cookie2", true) }.orEmpty()

    override fun close() {
        try {
            stream?.close()
        } finally {
            stream = null
            connection?.disconnect()
            connection = null
            if (started) {
                started = false
                transferEnded()
            }
        }
    }
}
