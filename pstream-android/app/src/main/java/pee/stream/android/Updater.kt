package pee.stream.android

import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL

object Updater {
    private const val MAX = 256L * 1024 * 1024
    private const val TIMEOUT = 30_000

    @Volatile private var apk: String? = null

    fun feed(codeberg: String): String? = runCatching {
        val uri = URI(codeberg.trim())
        val owner = uri.path.orEmpty().split('/').filter(String::isNotBlank).singleOrNull()
        if (uri.scheme != "https" || uri.host.isNullOrBlank() || uri.rawUserInfo != null || uri.port != -1 ||
            uri.rawQuery != null || owner?.matches(Regex("[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}")) != true
        ) return null
        "https://${uri.host.lowercase()}/api/v1/repos/$owner/android/releases/latest"
    }.getOrNull()

    fun newer(latest: String, current: String): Boolean {
        val a = parts(latest)
        val b = parts(current)
        if (a.isEmpty()) return false
        for (i in 0 until maxOf(a.size, b.size)) {
            val x = a.getOrElse(i) { 0 }
            val y = b.getOrElse(i) { 0 }
            if (x != y) return x > y
        }
        return false
    }

    private fun parts(version: String): List<Int> =
        version.trim().removePrefix("v").substringBefore('-').substringBefore('+').split('.').map { it.toIntOrNull() ?: return emptyList() }

    private fun open(url: String): HttpURLConnection {
        if (!url.startsWith("https://")) throw IOException("Updates need HTTPS.")
        return (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = TIMEOUT
            readTimeout = TIMEOUT
            setRequestProperty("Accept", "application/json")
        }
    }

    @Synchronized
    fun check(): JSONObject {
        apk = null
        val current = BuildConfig.VERSION_NAME
        val result = JSONObject().put("updateAvailable", false).put("currentVersion", current)
        val feed = feed(Links.releasePage()) ?: return result.put("error", "Release page not known yet")
        return runCatching {
            val connection = open(feed)
            val release = try {
                if (connection.responseCode !in 200..299) throw IOException("Release check answered ${connection.responseCode}.")
                JSONObject(connection.inputStream.use { Links.capped(it, 1024 * 1024) })
            } finally {
                connection.disconnect()
            }
            val version = release.optString("tag_name").removePrefix("v")
            if (parts(version).size != 3) throw IOException("Invalid release version.")
            val assets = release.optJSONArray("assets")
            val download = (0 until (assets?.length() ?: 0)).map { assets!!.getJSONObject(it) }
                .firstOrNull { it.optString("name").endsWith(".apk", ignoreCase = true) }
                ?.optString("browser_download_url")?.takeIf { it.startsWith("https://") }
            if (newer(version, current)) apk = download ?: throw IOException("Release not ready.")
            result.put("version", version).put("updateAvailable", apk != null)
        }.getOrElse { result.put("error", it.message ?: "Release check failed.") }
    }

    @Synchronized
    fun install(context: Context): JSONObject {
        val url = apk ?: check().let { apk } ?: throw IOException("No update found.")
        val dir = File(context.cacheDir, "updates").apply { mkdirs() }
        val stale = System.currentTimeMillis() - 3_600_000
        dir.listFiles()?.filter { it.lastModified() < stale }?.forEach(File::delete)
        val file = File.createTempFile("update-", ".apk", dir)
        val connection = open(url)
        try {
            if (connection.responseCode !in 200..299) throw IOException("Download answered ${connection.responseCode}.")
            if (connection.contentLengthLong > MAX) throw IOException("The update is too large.")
            var written = 0L
            connection.inputStream.use { input ->
                file.outputStream().use { output ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        written += count
                        if (written > MAX) throw IOException("The update is too large.")
                        output.write(buffer, 0, count)
                    }
                }
            }
            verify(context, file)
        } catch (e: Exception) {
            file.delete()
            throw e
        } finally {
            connection.disconnect()
        }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", file)
        context.startActivity(
            Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION),
        )
        return JSONObject().put("success", true)
    }

    private class Identity(val name: String, val code: Long, val signers: Set<String>)

    @Suppress("DEPRECATION")
    private fun identity(info: PackageInfo): Identity {
        val modern = Build.VERSION.SDK_INT >= 28
        val signatures = if (modern) info.signingInfo?.apkContentsSigners else info.signatures
        return Identity(
            info.packageName,
            if (modern) info.longVersionCode else info.versionCode.toLong(),
            signatures?.map { it.toCharsString() }?.toSet().orEmpty(),
        )
    }

    @Suppress("DEPRECATION")
    private fun verify(context: Context, file: File) {
        val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
        val own = identity(context.packageManager.getPackageInfo(context.packageName, flags))
        val next = context.packageManager.getPackageArchiveInfo(file.absolutePath, flags)?.let(::identity)
        if (next == null || next.name != own.name || next.code <= own.code || next.signers.isEmpty() || next.signers != own.signers) {
            throw IOException("The update isn't signed for this app.")
        }
    }
}
