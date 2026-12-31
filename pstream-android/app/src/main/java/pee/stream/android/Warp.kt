package pee.stream.android

import android.content.Context
import android.content.SharedPreferences
import com.wireguard.android.backend.GoBackend
import com.wireguard.android.backend.Tunnel
import com.wireguard.config.Config
import com.wireguard.crypto.KeyPair
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URL
import java.security.cert.X509Certificate
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

object Warp {
    private const val API = "https://api.cloudflareclient.com/v0a5641"
    private const val TIMEOUT = 10000
    private lateinit var prefs: SharedPreferences
    private var backend: GoBackend? = null
    private val tunnel = object : Tunnel {
        override fun getName() = "warp"
        override fun onStateChange(newState: Tunnel.State) {}
    }

    fun init(context: Context) {
        prefs = context.getSharedPreferences("warp", Context.MODE_PRIVATE)
    }

    val running: Boolean get() = backend?.getState(tunnel) == Tunnel.State.UP

    var onLaunch: Boolean
        get() = prefs.getBoolean("launch", false)
        set(value) = prefs.edit().putBoolean("launch", value).apply()

    @Synchronized
    fun up(context: Context) {
        val text = prefs.getString("profile", null) ?: register().also { prefs.edit().putString("profile", it).apply() }
        val config = Config.parse(profile(text, context.packageName).byteInputStream())
        val engine = backend ?: GoBackend(context.applicationContext).also { backend = it }
        engine.setState(tunnel, Tunnel.State.UP, config)
        if (!reachable()) {
            engine.setState(tunnel, Tunnel.State.DOWN, null)
            prefs.edit().remove("profile").apply()
            error("Couldn't connect to Warp.")
        }
    }

    @Synchronized
    fun down() {
        backend?.setState(tunnel, Tunnel.State.DOWN, null)
    }

    fun profile(saved: String, app: String): String {
        val data = JSONObject(saved)
        return """
            [Interface]
            PrivateKey = ${data.getString("key")}
            Address = ${data.getString("v4")}/32, ${data.getString("v6")}/128
            DNS = 1.1.1.1, 1.0.0.1, 2606:4700:4700::1111, 2606:4700:4700::1001
            MTU = 1280
            IncludedApplications = $app
            [Peer]
            PublicKey = ${data.getString("peer")}
            AllowedIPs = 0.0.0.0/0, ::/0
            Endpoint = ${data.getString("endpoint")}
        """.trimIndent()
    }

    fun endpoint(peer: JSONObject): String {
        val point = peer.getJSONObject("endpoint")
        val host = point.optString("host")
        val port = point.optJSONArray("ports")?.optInt(0)?.takeIf { it > 0 }
            ?: host.substringAfterLast(':', "").toIntOrNull()?.takeIf { it > 0 } ?: 2408
        val v4 = point.optString("v4").substringBeforeLast(':')
        if (v4.isNotEmpty()) return "$v4:$port"
        if (host.isNotEmpty()) return host
        val v6 = point.optString("v6").removePrefix("[").substringBefore(']')
        require(v6.isNotEmpty()) { "Warp sent no endpoint." }
        return "[$v6]:$port"
    }

    fun saved(answer: JSONObject, privateKey: String): String {
        val config = answer.getJSONObject("config")
        val peer = config.getJSONArray("peers").getJSONObject(0)
        val addresses = config.getJSONObject("interface").getJSONObject("addresses")
        return JSONObject()
            .put("key", privateKey)
            .put("peer", peer.getString("public_key"))
            .put("endpoint", endpoint(peer))
            .put("v4", addresses.getString("v4"))
            .put("v6", addresses.getString("v6"))
            .toString()
    }

    private fun register(): String {
        val keys = KeyPair()
        val time = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSXXX", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }
        val body = JSONObject()
            .put("fcm_token", "")
            .put("install_id", "")
            .put("key", keys.publicKey.toBase64())
            .put("locale", "en_US")
            .put("model", "PC")
            .put("tos", time.format(Date()))
            .put("serial_number", "")
            .put("os_version", "16.0.0")
            .put("key_type", "curve25519")
            .put("tunnel_type", "wireguard")
        var answer = call("POST", "/reg", null, body)
        if (!answer.has("config")) answer = call("GET", "/reg/${answer.getString("id")}", answer.getString("token"), null)
        return saved(answer, keys.privateKey.toBase64())
    }

    private fun call(method: String, path: String, token: String?, body: JSONObject?): JSONObject {
        val host = URL(API).host
        if (blocked(host)) return direct(host, method, path, token, body)
        val connection = (URL("$API$path").openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = TIMEOUT
            readTimeout = TIMEOUT
            setRequestProperty("User-Agent", "1.1.1.1/6.38.9-5641 (Android 16.0.0)")
            setRequestProperty("CF-Client-Version", "a-6.38.9-5641")
            token?.let { setRequestProperty("Authorization", "Bearer $it") }
        }
        try {
            if (body != null) {
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json; charset=UTF-8")
                connection.outputStream.use { it.write(body.toString().toByteArray()) }
            }
            if (connection.responseCode !in 200..299) error("Couldn't register with Warp.")
            return JSONObject(Links.capped(connection.inputStream, 65536))
        } finally {
            connection.disconnect()
        }
    }

    private fun blocked(host: String): Boolean = runCatching {
        InetAddress.getAllByName(host).all { it.isAnyLocalAddress || it.isLoopbackAddress }
    }.getOrDefault(true)

    fun addresses(answer: JSONObject): List<String> {
        val list = answer.optJSONArray("Answer") ?: return emptyList()
        return (0 until list.length()).map { list.getJSONObject(it) }
            .filter { it.optInt("type") == 1 }
            .map { it.optString("data") }
            .filter { Regex("""\d{1,3}(\.\d{1,3}){3}""").matches(it) && !it.startsWith("0.") && !it.startsWith("127.") }
    }

    private fun resolve(host: String): String {
        val connection = (URL("https://1.1.1.1/dns-query?name=$host&type=A").openConnection() as HttpURLConnection).apply {
            connectTimeout = TIMEOUT
            readTimeout = TIMEOUT
            setRequestProperty("Accept", "application/dns-json")
        }
        try {
            return addresses(JSONObject(Links.capped(connection.inputStream, 65536))).firstOrNull() ?: error("Couldn't register with Warp.")
        } finally {
            connection.disconnect()
        }
    }

    private fun direct(host: String, method: String, path: String, token: String?, body: JSONObject?): JSONObject {
        val raw = Socket()
        raw.connect(InetSocketAddress(resolve(host), 443), TIMEOUT)
        raw.soTimeout = TIMEOUT
        val socket = (SSLSocketFactory.getDefault() as SSLSocketFactory).createSocket(raw, host, 443, true) as SSLSocket
        socket.use {
            it.startHandshake()
            val names = (it.session.peerCertificates[0] as X509Certificate).subjectAlternativeNames.orEmpty()
                .filter { name -> name[0] == 2 }.map { name -> name[1].toString() }
            if (!named(host, names)) error("Couldn't register with Warp.")
            val data = body?.toString()?.toByteArray() ?: ByteArray(0)
            val head = buildString {
                append("$method ${URL(API).path}$path HTTP/1.1\r\nHost: $host\r\nConnection: close\r\n")
                append("User-Agent: 1.1.1.1/6.38.9-5641 (Android 16.0.0)\r\nCF-Client-Version: a-6.38.9-5641\r\n")
                token?.let { t -> append("Authorization: Bearer $t\r\n") }
                if (body != null) append("Content-Type: application/json; charset=UTF-8\r\n")
                append("Content-Length: ${data.size}\r\n\r\n")
            }
            it.outputStream.write(head.toByteArray() + data)
            it.outputStream.flush()
            val (code, text) = response(Links.capped(it.inputStream, 131072, Charsets.ISO_8859_1))
            if (code !in 200..299) error("Couldn't register with Warp.")
            return JSONObject(text)
        }
    }

    fun named(host: String, names: List<String>): Boolean = names.any {
        val name = it.lowercase()
        name == host || (name.startsWith("*.") && host.substringAfter('.') == name.drop(2) && host.indexOf('.') > 0)
    }

    fun response(raw: String): Pair<Int, String> {
        val split = raw.indexOf("\r\n\r\n").takeIf { it >= 0 } ?: error("Couldn't register with Warp.")
        val head = raw.substring(0, split).split("\r\n")
        val code = head[0].split(' ').getOrNull(1)?.toIntOrNull() ?: error("Couldn't register with Warp.")
        var text = raw.substring(split + 4)
        if (head.any { it.lowercase().replace(" ", "") == "transfer-encoding:chunked" }) {
            val out = StringBuilder()
            while (true) {
                val line = text.substringBefore("\r\n")
                val size = line.substringBefore(';').trim().toIntOrNull(16) ?: error("Couldn't register with Warp.")
                if (size == 0) break
                val start = line.length + 2
                out.append(text, start, start + size)
                text = text.substring(start + size + 2)
            }
            text = out.toString()
        }
        return code to String(text.toByteArray(Charsets.ISO_8859_1))
    }

    private fun reachable(): Boolean = (1..4).any {
        runCatching {
            val connection = (URL("https://www.cloudflare.com/cdn-cgi/trace").openConnection() as HttpURLConnection).apply {
                connectTimeout = 6000
                readTimeout = 6000
            }
            try {
                Links.capped(connection.inputStream, 8192).lineSequence().any { it == "warp=on" || it == "warp=plus" }
            } finally {
                connection.disconnect()
            }
        }.getOrDefault(false)
    }
}
