package pee.stream.android

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.app.PictureInPictureParams
import android.app.UiModeManager
import android.content.ComponentName
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.VpnService
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Message
import android.text.Html
import android.util.TypedValue
import android.util.Rational
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture
import android.view.Gravity
import android.view.KeyEvent
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebStorage
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.TextView
import androidx.webkit.ServiceWorkerClientCompat
import androidx.webkit.ServiceWorkerControllerCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

class MainActivity : ComponentActivity() {
    private lateinit var root: FrameLayout
    private var web: WebView? = null
    private var bridge: Bridge? = null
    private var custom: View? = null
    private var immersive = false
    private var customDone: WebChromeClient.CustomViewCallback? = null
    private var theme = 0xFF120F1D.toInt()
    private var video: SurfaceView? = null
    private var controller: ListenableFuture<MediaController>? = null
    private var cast: Cast? = null
    private var aspect = Rational(16, 9)
    private var consent: CompletableFuture<Boolean>? = null
    private lateinit var site: String
    private lateinit var origin: String
    private var offline = false
    private var awake = false
    private var cues = emptyList<Captions.Cue>()
    private var captionDelay = 0L
    private var captionTime = 0L
    private var embeddedCaption = ""
    private var captions: TextView? = null
    private var challenges: Challenges? = null
    private val captionTick = object : Runnable {
        override fun run() {
            val pip = Build.VERSION.SDK_INT >= 24 && isInPictureInPictureMode
            captions?.let { view ->
                val text = if (pip || offline) {
                    if (cues.isEmpty()) embeddedCaption else Captions.at(cues, if (Player.active()) Player.player!!.currentPosition else captionTime, captionDelay)
                } else ""
                if (view.tag != text) {
                    view.text = Html.fromHtml(text.replace("\n", "<br>"), Html.FROM_HTML_MODE_LEGACY)
                    view.tag = text
                }
                view.visibility = if (text.isEmpty()) View.GONE else View.VISIBLE
                view.setTextSize(TypedValue.COMPLEX_UNIT_PX, root.height * if (pip) 0.065f else 0.035f)
            }
            root.postDelayed(this, 100)
        }
    }

    val tv by lazy {
        getSystemService(UiModeManager::class.java).currentModeType == Configuration.UI_MODE_TYPE_TELEVISION ||
            packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK) ||
            packageManager.hasSystemFeature("amazon.hardware.fire_tv")
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (tv && custom == null && web?.hasFocus() == true &&
            (event.keyCode == KeyEvent.KEYCODE_DPAD_CENTER || event.keyCode == KeyEvent.KEYCODE_BUTTON_A)) {
            return super.dispatchKeyEvent(KeyEvent(event.downTime, event.eventTime, event.action,
                KeyEvent.KEYCODE_ENTER, event.repeatCount, event.metaState, event.deviceId,
                event.scanCode, event.flags, event.source))
        }
        return super.dispatchKeyEvent(event)
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        onBackPressedDispatcher.addCallback(this) {
            val view = web
            when {
                custom != null -> customDone?.onCustomViewHidden()
                tv && view != null -> {
                    view.evaluateJavascript("""(document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true,cancelable:true}))""") {
                        if (it != "false" && web === view && !isFinishing && !isDestroyed) {
                            if (immersive) fullscreen(false)
                            else if (view.canGoBack()) view.goBack() else finish()
                        }
                    }
                }
                immersive -> fullscreen(false)
                view != null && view.canGoBack() -> view.goBack()
                else -> {
                    isEnabled = false
                    try {
                        onBackPressedDispatcher.onBackPressed()
                    } finally {
                        isEnabled = true
                    }
                }
            }
        }
        Links.init(this)
        Warp.init(this)
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        site = intent?.getStringExtra("site")?.takeIf { BuildConfig.DEBUG }?.trimEnd('/') ?: Links.site
        origin = Links.origin(site)
        Downloads.init(this)
        Downloads.origin = origin
        Downloads.onChange = { bridge?.emit("downloads", it) }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BASIC_USAGE) &&
            WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST)
        ) {
            ServiceWorkerControllerCompat.getInstance().setServiceWorkerClient(object : ServiceWorkerClientCompat() {
                override fun shouldInterceptRequest(request: WebResourceRequest) = local(request)
            })
        }
        root = FrameLayout(this).apply { setBackgroundColor(theme) }
        setContentView(root)
        captions = TextView(this).apply {
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            setShadowLayer(3f, 1f, 1f, Color.BLACK)
            setPadding(12, 0, 12, 8)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            visibility = View.GONE
        }.also { root.addView(it, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM)) }
        root.post(captionTick)
        edgeToEdge()
        if (webViewMajor() < MIN_WEBVIEW) {
            showOld()
            return
        }
        val start = intent?.data?.toString()?.takeIf { same(it) } ?: "$site/"
        if (Warp.onLaunch && !Warp.running && VpnService.prepare(this) == null) {
            thread(isDaemon = true) {
                runCatching { Warp.up(this) }
                runOnUiThread { if (!isDestroyed) open(start) }
            }
        } else {
            open(start)
        }
        thread(isDaemon = true) {
            if (runCatching { Links.refresh() }.getOrDefault(false)) runOnUiThread { recreate() }
        }
    }

    private fun webViewMajor(): Int =
        WebViewCompat.getCurrentWebViewPackage(this)?.versionName?.substringBefore('.')?.toIntOrNull() ?: 0

    private fun same(url: String) = Links.origin(url) == origin

    private fun online(): Boolean {
        val manager = getSystemService(ConnectivityManager::class.java)
        val caps = manager.getNetworkCapabilities(manager.activeNetwork) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun open(url: String) {
        val view = WebView(this)
        view.setBackgroundColor(theme)
        view.isFocusable = true
        view.isFocusableInTouchMode = true
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            setSupportMultipleWindows(true)
            setSupportZoom(false)
            if (tv && !userAgentString.contains("Android TV", ignoreCase = true)) userAgentString = "$userAgentString Android TV"
            cacheMode = if (online()) WebSettings.LOAD_DEFAULT else WebSettings.LOAD_CACHE_ELSE_NETWORK
        }
        view.webViewClient = Client()
        view.webChromeClient = Chrome()
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, true)
        Relay.userAgent = view.settings.userAgentString
        Relay.origin = origin
        challenges?.close()
        val solver = if (tv) null else Challenges(this) { word("cancel").ifEmpty { getString(android.R.string.cancel) } }
        challenges = solver
        Relay.solve = solver?.let { it::solve }
        Relay.challengeFailed = solver?.let { it::failed }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            bridge = Bridge(view, origin).also(::methods)
            Player.onAction = { bridge?.emit("media", it) }
            Lan.onRequest = { bridge?.emit("lan", it) }
            if (Cast.supported(this, tv)) cast = Cast(this) { bridge?.emit("cast", it) }.also(Cast::init)
        }
        root.addView(view, 0, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        web = view
        if (online()) view.loadUrl(url) else showOffline(view)
        view.requestFocus()
    }

    private fun deviceName(): String =
        (if (Build.VERSION.SDK_INT >= 25) android.provider.Settings.Global.getString(contentResolver, android.provider.Settings.Global.DEVICE_NAME) else null)
            ?.takeIf { it.isNotBlank() } ?: Build.MODEL

    private fun methods(bridge: Bridge) {
        bridge.on("app.info") {
            JSONObject()
                .put("version", BuildConfig.VERSION_NAME)
                .put("code", BuildConfig.VERSION_CODE)
                .put("tv", tv)
                .put("device", deviceName())
                .put("sdk", Build.VERSION.SDK_INT)
                .put("webview", webViewMajor())
                .put("codeberg", Links.codeberg)
                .put("features", JSONArray(if (cast != null) FEATURES + "cast" else FEATURES))
        }
        bridge.on("app.theme", ui = true) { params -> paint(params.optString("color")) }
        bridge.on("app.awake", ui = true) { params ->
            awake = params.optBoolean("on")
            if (params.optInt("width") > 0 && params.optInt("height") > 0) aspect = Rational(params.optInt("width"), params.optInt("height"))
            if (params.optBoolean("on")) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
        bridge.on("app.open", ui = true) { params -> external(params.optString("url")) }
        bridge.on("relay.makeRequest") { Relay.request(it) }
        bridge.on("relay.prepareStream") { Relay.prepare(it) }
        bridge.on("relay.openPage") { JSONObject().put("success", true) }
        bridge.on("downloads.list") { Downloads.list() }
        bridge.on("downloads.get") { Downloads.get(it.optString("id")) }
        bridge.on("downloads.start") {
            runOnUiThread(::askNotifications)
            Downloads.start(it)
        }
        bridge.on("downloads.pause") { Downloads.pause(it.optString("id")) }
        bridge.on("downloads.resume") { Downloads.resume(it.optString("id")) }
        bridge.on("downloads.remove") { Downloads.remove(it.optString("id")) }
        bridge.on("downloads.probe") { Downloads.probe(it) }
        bridge.on("downloads.media") { Downloads.register(it) }
        bridge.on("player.load", ui = true) {
            showVideo(true)
            Player.load(this, it)
            connect()
        }
        bridge.on("player.play", ui = true) { Player.play() }
        bridge.on("player.pause", ui = true) { Player.pause() }
        bridge.on("player.seek", ui = true) { Player.seek(it.optDouble("time", 0.0)) }
        bridge.on("player.volume", ui = true) { Player.volume(it.optDouble("volume", 1.0)) }
        bridge.on("player.rate", ui = true) { Player.rate(it.optDouble("rate", 1.0)) }
        bridge.on("player.quality", ui = true) { Player.quality(it.optString("id")) }
        bridge.on("player.audio", ui = true) { Player.audio(it.optString("id")) }
        bridge.on("player.captions", ui = true) {
            Player.text("")
            embeddedCaption = ""
            cues = Captions.parse(it.optString("text"))
            captionDelay = (it.optDouble("delay", 0.0) * 1000).toLong()
        }
        bridge.on("player.captionTime", ui = true) { captionTime = (it.optDouble("time", 0.0) * 1000).toLong() }
        bridge.on("player.text", ui = true) {
            cues = emptyList()
            embeddedCaption = ""
            Player.text(it.optString("id"))
        }
        bridge.on("player.session", ui = true) { Player.describe(it) }
        bridge.on("player.stop", ui = true) {
            Player.stop()
            cues = emptyList()
            embeddedCaption = ""
            showVideo(false)
        }
        bridge.on("player.fullscreen", ui = true) {
            fullscreen(it.optBoolean("on"))
            immersive
        }
        bridge.on("player.pip", ui = true) { pip() }
        bridge.on("cast.state", ui = true) { cast?.state() ?: JSONObject().put("available", false) }
        bridge.on("cast.start") { cast?.start(it) ?: error("Cast isn't available.") }
        bridge.on("cast.stop", ui = true) { cast?.stop() }
        bridge.on("lan.serve") { Lan.serve(this, it) }
        bridge.on("lan.stop") { Lan.stop(this) }
        bridge.on("lan.reply") { Lan.reply(it) }
        bridge.on("lan.find") { Lan.find(this, it) }
        bridge.on("lan.post") { Lan.post(it) }
        bridge.on("warp.get") { JSONObject().put("enabled", Warp.running).put("launch", Warp.onLaunch) }
        bridge.on("warp.set") { params ->
            if (params.optBoolean("on")) {
                if (!allowVpn()) error("Warp needs permission.")
                Warp.up(this)
            } else {
                Warp.down()
            }
            Warp.running
        }
        bridge.on("warp.launch") { Warp.onLaunch = it.optBoolean("on") }
        bridge.on("update.check") { Updater.check() }
        bridge.on("update.install") { Updater.install(this) }
        bridge.on("app.restart", ui = true) { recreate() }
        bridge.on("app.uninstall", ui = true) {
            startActivity(Intent(Intent.ACTION_DELETE, Uri.parse("package:$packageName")))
        }
        bridge.on("app.reset", ui = true) { confirmReset() }
        bridge.on("app.strings") { params ->
            getSharedPreferences("app", MODE_PRIVATE).edit().putString("strings", params.toString()).apply()
        }
    }

    private fun page(view: WebView, name: String, values: Map<String, String>) {
        val saved = runCatching { JSONObject(getSharedPreferences("app", MODE_PRIVATE).getString("strings", null) ?: "{}") }
            .getOrDefault(JSONObject())
        var html = assets.open(name).bufferedReader().use { it.readText() }
        for ((key, fallback) in STRINGS + values) {
            val text = saved.optString(key).takeIf { it.isNotBlank() && key in STRINGS } ?: fallback
            html = html.replace("{{$key}}", escape(text))
        }
        view.loadDataWithBaseURL(if (name == "offline.html") "$origin/__app/downloads" else null, html, "text/html", "utf-8", null)
    }

    private fun showOffline(view: WebView) {
        offline = true
        val lang = word("lang").takeIf { Regex("[A-Za-z-]{2,16}").matches(it) } ?: "en"
        page(view, "offline.html", mapOf(
            "site" to site, "lang" to lang, "background" to String.format("#%06X", theme and 0xFFFFFF),
            "dir" to if (Regex("^(ar|fa|he|iw|ur)\\b").containsMatchIn(lang)) "rtl" else "ltr",
        ))
    }

    private fun showVideo(on: Boolean) {
        val view = web ?: return
        if (on && video == null) {
            val surface = SurfaceView(this)
            root.addView(surface, 0, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT, Gravity.CENTER))
            Player.attach(surface) { state ->
                if (state.has("width") && state.optInt("height") > 0) {
                    aspect = Rational(state.optInt("width"), state.optInt("height"))
                    fit(surface, state.optInt("width"), state.optInt("height"))
                }
                bridge?.emit("player", state)
            }
            Player.onCues = { embeddedCaption = it }
            video = surface
        } else if (!on) {
            video?.let {
                Player.detach(it)
                root.removeView(it)
            }
            video = null
        }
        view.setBackgroundColor(if (on) Color.TRANSPARENT else theme)
        root.setBackgroundColor(if (on) Color.BLACK else theme)
    }

    private fun fit(surface: SurfaceView, width: Int, height: Int) {
        val w = root.width - root.paddingLeft - root.paddingRight
        val h = root.height - root.paddingTop - root.paddingBottom
        if (w <= 0 || h <= 0) return
        val scale = minOf(w.toFloat() / width, h.toFloat() / height)
        val params = surface.layoutParams as FrameLayout.LayoutParams
        val nw = (width * scale).toInt()
        val nh = (height * scale).toInt()
        if (params.width == nw && params.height == nh) return
        params.width = nw
        params.height = nh
        params.gravity = Gravity.CENTER
        surface.layoutParams = params
    }

    private fun pip(): Boolean {
        if (Build.VERSION.SDK_INT < 26 || tv || !packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)) return false
        val ratio = aspect.toFloat().coerceIn(0.42f, 2.38f)
        val params = PictureInPictureParams.Builder()
            .setAspectRatio(if (ratio == aspect.toFloat()) aspect else Rational((ratio * 1000).toInt(), 1000))
            .build()
        return runCatching { enterPictureInPictureMode(params) }.getOrDefault(false)
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (Player.player?.isPlaying == true || awake) pip()
    }

    override fun onPictureInPictureModeChanged(active: Boolean, config: Configuration) {
        super.onPictureInPictureModeChanged(active, config)
        if (active) web?.onResume()
        root.setPadding(0, 0, 0, 0)
        root.requestApplyInsets()
        bridge?.emit("pip", active)
    }

    override fun onStop() {
        super.onStop()
        if (tv) Player.pause()
    }

    private fun connect() {
        if (controller != null) return
        controller = MediaController.Builder(this, SessionToken(this, ComponentName(this, PlaybackService::class.java))).buildAsync()
    }

    private fun askNotifications() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        }
    }

    private fun local(request: WebResourceRequest): WebResourceResponse? {
        val path = request.url.path ?: return null
        if (!path.startsWith("/__app/") || !same(request.url.toString())) return null
        val asset = when {
            path == "/__app/fonts.css" -> "fonts.css"
            Regex("^/__app/fonts/[a-z]+\\.woff2$").matches(path) -> path.removePrefix("/__app/")
            else -> null
        }
        if (asset != null) {
            val input = runCatching { assets.open(asset) }.getOrNull()
            if (input != null) return WebResourceResponse(if (asset.endsWith(".css")) "text/css" else "font/woff2", null, input)
        }
        val range = request.requestHeaders.entries.firstOrNull { it.key.equals("range", true) }?.value
        return Downloads.serve(path, range)
    }

    private fun word(key: String): String =
        runCatching { JSONObject(getSharedPreferences("app", MODE_PRIVATE).getString("strings", null) ?: "{}").optString(key) }
            .getOrDefault("")

    private fun confirmReset() {
        val reset = word("resetButton").ifEmpty { "Reset" }
        AlertDialog.Builder(this)
            .setTitle(word("reset").ifEmpty { "Reset app" })
            .setMessage(word("resetDescription").ifEmpty { null })
            .setNegativeButton(word("cancel").ifEmpty { "Cancel" }, null)
            .setPositiveButton(reset) { _, _ ->
                CookieManager.getInstance().removeAllCookies(null)
                WebStorage.getInstance().deleteAllData()
                web?.clearCache(true)
                web?.clearHistory()
                getSharedPreferences("app", MODE_PRIVATE).edit().clear().apply()
                Relay.rules.clear()
                thread { Downloads.clear() }
                recreate()
            }
            .show()
    }

    private fun paint(value: String) {
        val color = parseColor(value) ?: return
        theme = color
        if (video == null) {
            root.setBackgroundColor(color)
            web?.setBackgroundColor(color)
        }
        bars()
    }

    private fun external(url: String) {
        val uri = Uri.parse(url)
        if (uri.scheme != "https" && uri.scheme != "http") return
        runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
    }

    private fun edgeToEdge() {
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false)
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
                View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
        }
        if (Build.VERSION.SDK_INT >= 28) {
            window.attributes.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
        root.setOnApplyWindowInsetsListener { view, insets ->
            if (custom != null || (Build.VERSION.SDK_INT >= 24 && isInPictureInPictureMode)) view.setPadding(0, 0, 0, 0)
            else if (Build.VERSION.SDK_INT >= 30) {
                val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                val ime = insets.getInsets(WindowInsets.Type.ime())
                view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            } else {
                @Suppress("DEPRECATION")
                view.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
            }
            insets
        }
        bars()
    }

    private fun bars() {
        val light = luminance(theme) > 0.5
        if (Build.VERSION.SDK_INT >= 30) {
            val mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            window.insetsController?.setSystemBarsAppearance(if (light) mask else 0, mask)
        } else {
            @Suppress("DEPRECATION")
            var flags = window.decorView.systemUiVisibility
            val mask = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or (if (Build.VERSION.SDK_INT >= 26) View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR else 0)
            flags = if (light) flags or mask else flags and mask.inv()
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = flags
        }
    }

    private fun fullscreen(on: Boolean) {
        if (Build.VERSION.SDK_INT >= 30) {
            window.insetsController?.let {
                if (on) {
                    it.hide(WindowInsets.Type.systemBars())
                    it.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                } else it.show(WindowInsets.Type.systemBars())
            }
        } else {
            val base = View.SYSTEM_UI_FLAG_LAYOUT_STABLE or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = if (on) base or View.SYSTEM_UI_FLAG_FULLSCREEN or
                View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY else base
            bars()
        }
        if (!tv) requestedOrientation = if (on) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        else ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        immersive = on
        bridge?.emit("fullscreen", on)
        root.requestApplyInsets()
    }

    private fun showOld() {
        val view = WebView(this)
        view.setBackgroundColor(Color.BLACK)
        root.addView(view)
        page(view, "old.html", mapOf("version" to webViewMajor().toString()))
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.data?.toString()?.takeIf { same(it) }?.let { web?.loadUrl(it) }
    }

    override fun onPause() {
        super.onPause()
        if (Build.VERSION.SDK_INT < 24 || !isInPictureInPictureMode) web?.onPause()
    }

    override fun onResume() {
        super.onResume()
        web?.onResume()
    }

    private fun allowVpn(): Boolean {
        val ask = VpnService.prepare(this) ?: return true
        val answer = CompletableFuture<Boolean>()
        runOnUiThread {
            consent?.complete(false)
            consent = answer
            runCatching { startActivityForResult(ask, VPN) }.onFailure { answer.complete(false) }
        }
        return runCatching { answer.get(2, TimeUnit.MINUTES) }.getOrDefault(false)
    }

    override fun onActivityResult(request: Int, result: Int, data: Intent?) {
        super.onActivityResult(request, result, data)
        if (request == VPN) consent?.complete(result == RESULT_OK)
    }

    override fun onDestroy() {
        Relay.solve = null
        Relay.challengeFailed = null
        challenges?.close()
        root.removeCallbacks(captionTick)
        Player.onCues = null
        consent?.complete(false)
        video?.let(Player::detach)
        controller?.let(MediaController::releaseFuture)
        cast?.release()
        bridge?.close()
        controller = null
        if (isFinishing) {
            Player.onAction = null
            Player.release()
            Lan.onRequest = null
            Lan.stop(this)
            thread(isDaemon = true) { runCatching { Warp.down() } }
            stopService(Intent(this, PlaybackService::class.java))
        }
        web?.destroy()
        super.onDestroy()
    }

    private inner class Client : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
            if (request.isForMainFrame) null else local(request) ?: Relay.intercept(request)

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val uri = request.url
            if (!request.isForMainFrame) return uri.scheme !in setOf("https", "http", "about", "data", "blob")
            if (uri.scheme == "https" || uri.scheme == "http") return false
            if (uri.scheme == "intent" || uri.scheme == "market") return true
            external(uri.toString())
            return true
        }

        override fun onPageFinished(view: WebView, url: String) {
            offline = Uri.parse(url).path == "/__app/downloads"
            if (view.settings.cacheMode != WebSettings.LOAD_DEFAULT && online()) view.settings.cacheMode = WebSettings.LOAD_DEFAULT
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (!request.isForMainFrame || !same(request.url.toString())) return
            if (view.settings.cacheMode == WebSettings.LOAD_DEFAULT) {
                view.settings.cacheMode = WebSettings.LOAD_CACHE_ELSE_NETWORK
                view.loadUrl(request.url.toString())
            } else {
                showOffline(view)
            }
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            val url = view.url?.takeIf { same(it) } ?: "$site/"
            root.removeView(view)
            view.destroy()
            if (web === view) {
                web = null
                open(url)
            }
            return true
        }
    }

    private inner class Chrome : WebChromeClient() {
        override fun onShowCustomView(view: View, callback: CustomViewCallback) {
            if (custom != null) return callback.onCustomViewHidden()
            custom = view
            customDone = callback
            view.setBackgroundColor(Color.BLACK)
            root.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            captions?.bringToFront()
            fullscreen(true)
        }

        override fun onHideCustomView() {
            custom?.let(root::removeView)
            custom = null
            customDone = null
            fullscreen(false)
            web?.requestFocus()
        }

        override fun onCreateWindow(view: WebView, dialog: Boolean, gesture: Boolean, result: Message): Boolean {
            if (!gesture) return false
            val probe = WebView(this@MainActivity)
            probe.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    val url = request.url.toString()
                    if (Challenge.inPlace(url)) thread(isDaemon = true) { challenges?.solve(url, Relay.userAgent) }
                    else external(url)
                    view.destroy()
                    return true
                }
            }
            (result.obj as WebView.WebViewTransport).webView = probe
            result.sendToTarget()
            return true
        }

        override fun getDefaultVideoPoster() = android.graphics.Bitmap.createBitmap(1, 1, android.graphics.Bitmap.Config.ARGB_8888)
    }

    companion object {
        const val MIN_WEBVIEW = 91
        const val VPN = 7
        val FEATURES = listOf("theme", "awake", "open", "strings", "relay", "reset", "downloads", "protectedMedia", "player", "pip", "update", "lan", "warp")
        val STRINGS = mapOf(
            "offlineTitle" to "Can't connect",
            "offlineText" to "Check your connection, then try again.",
            "retry" to "Try again",
            "downloads" to "Downloads",
            "empty" to "Nothing downloaded yet.",
            "episode" to "S__season__ E__episode__",
            "episodeOnly" to "Episode __episode__",
            "play" to "Play",
            "pause" to "Pause",
            "back" to "Back",
            "subtitles" to "Subtitles",
            "off" to "Off",
            "delay" to "Delay",
            "audio" to "Audio",
            "seek" to "Skip",
            "pip" to "Picture-in-Picture",
            "playbackError" to "Unknown playback error.",
        )

        fun escape(text: String) = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace("\"", "&quot;").replace("'", "&#39;")

        fun parseColor(value: String): Int? {
            val text = value.trim()
            Regex("^rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)").find(text)?.let { match ->
                val (r, g, b) = match.destructured.toList().map { it.toInt().coerceIn(0, 255) }
                return (0xFF shl 24) or (r shl 16) or (g shl 8) or b
            }
            if (Regex("^#[0-9a-fA-F]{6}$").matches(text)) return (0xFF shl 24) or text.substring(1).toInt(16)
            return null
        }

        fun luminance(color: Int): Double =
            (0.2126 * (color shr 16 and 0xFF) + 0.7152 * (color shr 8 and 0xFF) + 0.0722 * (color and 0xFF)) / 255
    }
}
