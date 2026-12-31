package pee.stream.android

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

object Lan {
    private const val TYPE = "_pstream._tcp."
    private const val LIMIT = 65_536
    private val PATHS = setOf("/hello", "/pair", "/open")

    private val pool = java.util.concurrent.ThreadPoolExecutor(
        4, 4, 30, TimeUnit.SECONDS, java.util.concurrent.ArrayBlockingQueue(8),
    )
    private val next = AtomicInteger()
    private val waiting = ConcurrentHashMap<Int, CompletableFuture<Pair<Int, String>>>()
    private var server: ServerSocket? = null
    private var registered: NsdManager.RegistrationListener? = null
    @Volatile private var hello = "{}"
    var onRequest: ((JSONObject) -> Unit)? = null

    fun serve(context: Context, params: JSONObject): JSONObject = synchronized(this) {
        hello = (params.optJSONObject("hello") ?: JSONObject()).toString()
        val socket = server ?: ServerSocket(0).also { socket ->
            server = socket
            Thread({ accept(socket) }, "lan").apply { isDaemon = true }.start()
        }
        if (registered == null) {
            val info = NsdServiceInfo().apply {
                serviceName = params.optString("name").ifEmpty { "TV" }.take(60)
                serviceType = TYPE
                port = socket.localPort
                setAttribute("id", params.optString("id").take(64))
            }
            val listener = object : NsdManager.RegistrationListener {
                override fun onServiceRegistered(info: NsdServiceInfo) {}
                override fun onRegistrationFailed(info: NsdServiceInfo, error: Int) {
                    synchronized(this@Lan) { if (registered === this) registered = null }
                }
                override fun onServiceUnregistered(info: NsdServiceInfo) {}
                override fun onUnregistrationFailed(info: NsdServiceInfo, error: Int) {}
            }
            registered = listener
            try {
                nsd(context).registerService(info, NsdManager.PROTOCOL_DNS_SD, listener)
            } catch (error: RuntimeException) {
                registered = null
                throw error
            }
        }
        JSONObject().put("port", socket.localPort)
    }

    fun stop(context: Context) = synchronized(this) {
        registered?.let { runCatching { nsd(context).unregisterService(it) } }
        registered = null
        runCatching { server?.close() }
        server = null
        waiting.values.forEach { it.complete(503 to "") }
        waiting.clear()
    }

    fun reply(params: JSONObject) {
        waiting.remove(params.optInt("id"))?.complete(params.optInt("status", 200) to params.optString("body"))
    }

    private fun nsd(context: Context) = context.applicationContext.getSystemService(Context.NSD_SERVICE) as NsdManager

    private fun accept(socket: ServerSocket) {
        while (!socket.isClosed) {
            val client = runCatching { socket.accept() }.getOrNull() ?: continue
            try {
                pool.execute { runCatching { client.use(::handle) } }
            } catch (_: java.util.concurrent.RejectedExecutionException) {
                runCatching { client.close() }
            }
        }
    }

    private fun line(input: InputStream, deadline: Long): String {
        val text = StringBuilder()
        while (true) {
            if (System.currentTimeMillis() > deadline) throw IOException("too slow")
            val c = input.read()
            if (c < 0 || c == '\n'.code) break
            if (c != '\r'.code) text.append(c.toChar())
            if (text.length > 2048) throw IOException("line too long")
        }
        return text.toString()
    }

    private fun handle(client: Socket) {
        client.soTimeout = 5_000
        val deadline = System.currentTimeMillis() + 15_000
        val input = BufferedInputStream(client.getInputStream())
        val request = line(input, deadline).split(' ')
        var length = 0
        var count = 0
        while (true) {
            val header = line(input, deadline)
            if (header.isEmpty()) break
            if (++count > 32) throw IOException("too many headers")
            if (header.startsWith("content-length:", ignoreCase = true)) length = header.substringAfter(':').trim().toIntOrNull() ?: -1
        }
        val method = request.getOrNull(0)
        val path = request.getOrNull(1)
        val (status, body) = when {
            length !in 0..LIMIT -> 413 to ""
            method == "GET" && path == "/hello" -> 200 to hello
            method == "POST" && path in PATHS -> {
                val bytes = ByteArray(length)
                var read = 0
                while (read < length) {
                    if (System.currentTimeMillis() > deadline) throw IOException("too slow")
                    val got = input.read(bytes, read, length - read)
                    if (got < 0) throw IOException("body cut short")
                    read += got
                }
                ask(path!!, String(bytes), client.inetAddress.hostAddress.orEmpty())
            }
            else -> 404 to ""
        }
        val data = body.toByteArray()
        client.getOutputStream().apply {
            write("HTTP/1.1 $status X\r\nContent-Type: application/json\r\nContent-Length: ${data.size}\r\nConnection: close\r\n\r\n".toByteArray())
            write(data)
            flush()
        }
    }

    private fun ask(path: String, body: String, from: String): Pair<Int, String> {
        val listener = onRequest ?: return 503 to ""
        val id = next.incrementAndGet()
        val wait = CompletableFuture<Pair<Int, String>>()
        waiting[id] = wait
        return try {
            listener(JSONObject().put("id", id).put("path", path).put("body", body).put("from", from))
            runCatching { wait.get(30, TimeUnit.SECONDS) }.getOrDefault(504 to "")
        } finally {
            waiting.remove(id)
        }
    }

    private var finding: CompletableFuture<JSONArray>? = null

    fun find(context: Context, params: JSONObject): JSONArray {
        val (shared, mine) = synchronized(this) {
            finding?.let { it to false } ?: CompletableFuture<JSONArray>().also { finding = it }.let { it to true }
        }
        if (!mine) return shared.get(30, TimeUnit.SECONDS)
        return try {
            discover(context, params).also { shared.complete(it) }
        } catch (e: Exception) {
            shared.completeExceptionally(e)
            throw e
        } finally {
            synchronized(this) { finding = null }
        }
    }

    private fun discover(context: Context, params: JSONObject): JSONArray {
        val manager = nsd(context)
        val found = mutableListOf<NsdServiceInfo>()
        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(type: String) {}
            override fun onDiscoveryStopped(type: String) {}
            override fun onStartDiscoveryFailed(type: String, error: Int) {}
            override fun onStopDiscoveryFailed(type: String, error: Int) {}
            override fun onServiceFound(info: NsdServiceInfo) {
                synchronized(found) { found += info }
            }
            override fun onServiceLost(info: NsdServiceInfo) {}
        }
        manager.discoverServices(TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
        try {
            Thread.sleep(params.optLong("ms", 3000).coerceIn(500, 10_000))
        } finally {
            runCatching { manager.stopServiceDiscovery(listener) }
        }
        val result = JSONArray()
        synchronized(found) { found.toList() }.distinctBy { it.serviceName }.forEach { info ->
            val wait = CompletableFuture<NsdServiceInfo?>()
            @Suppress("DEPRECATION")
            manager.resolveService(info, object : NsdManager.ResolveListener {
                override fun onResolveFailed(info: NsdServiceInfo, error: Int) {
                    wait.complete(null)
                }
                override fun onServiceResolved(info: NsdServiceInfo) {
                    wait.complete(info)
                }
            })
            val resolved = runCatching { wait.get(3, TimeUnit.SECONDS) }.getOrNull() ?: return@forEach
            @Suppress("DEPRECATION")
            val addresses = if (android.os.Build.VERSION.SDK_INT >= 34) resolved.hostAddresses else listOfNotNull(resolved.host)
            val host = localAddress(addresses) ?: return@forEach
            result.put(
                JSONObject()
                    .put("name", resolved.serviceName)
                    .put("id", resolved.attributes["id"]?.let { String(it) }.orEmpty())
                    .put("host", host)
                    .put("port", resolved.port),
            )
        }
        return result
    }

    fun localAddress(addresses: List<InetAddress>): String? =
        addresses.filterIsInstance<Inet4Address>().mapNotNull { it.hostAddress }.firstOrNull(::local)

    fun local(host: String): Boolean {
        val parts = host.split('.')
        if (parts.size != 4 || parts.any { !it.matches(Regex("\\d{1,3}")) || it.toInt() > 255 }) return false
        val address = InetAddress.getByAddress(parts.map { it.toInt().toByte() }.toByteArray())
        return address.isSiteLocalAddress || address.isLinkLocalAddress
    }

    fun post(params: JSONObject): JSONObject {
        val host = params.optString("host")
        val port = params.optInt("port")
        val path = params.optString("path")
        if (!local(host) || port !in 1..65535 || path !in PATHS) throw IOException("Not a TV in this network.")
        val connection = URL("http", host, port, path).openConnection() as HttpURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 5000
            connection.readTimeout = 40_000
            if (path != "/hello") {
                val data = params.optString("body").toByteArray()
                if (data.size > LIMIT) throw IOException("Too large.")
                connection.requestMethod = "POST"
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json")
                connection.setFixedLengthStreamingMode(data.size)
                connection.outputStream.use { it.write(data) }
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val body = stream?.use { s ->
                val bytes = java.io.ByteArrayOutputStream()
                val buffer = ByteArray(8192)
                while (true) {
                    val count = s.read(buffer)
                    if (count < 0) break
                    bytes.write(buffer, 0, count)
                    if (bytes.size() > LIMIT) throw IOException("Too large.")
                }
                bytes.toString("UTF-8")
            }
            return JSONObject().put("status", status).put("body", body.orEmpty())
        } finally {
            connection.disconnect()
        }
    }
}
