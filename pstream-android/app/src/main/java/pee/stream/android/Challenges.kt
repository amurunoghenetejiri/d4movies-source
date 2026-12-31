package pee.stream.android

import android.annotation.SuppressLint
import android.app.Activity
import android.app.Dialog
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.ImageButton
import android.widget.LinearLayout
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

class Challenges(private val activity: Activity, private val cancel: () -> String) {
    private val main = Handler(Looper.getMainLooper())
    private val failed = HashMap<String, Long>()
    private var pending: Pair<String, CompletableFuture<Boolean>>? = null
    private var finish: ((Boolean) -> Unit)? = null

    fun solve(url: String, agent: String): Boolean {
        val origin = Links.origin(url)
        val result = synchronized(this) {
            pending?.let { return@synchronized if (it.first == origin) it.second else null }
            if (System.currentTimeMillis() - (failed[origin] ?: 0) < 300_000) return false
            CompletableFuture<Boolean>().also { future ->
                pending = origin to future
                main.post {
                    if (activity.isDestroyed || activity.isFinishing) complete(origin, future, false)
                    else start(url, agent, origin, future)
                }
            }
        } ?: return false
        return runCatching { result.get(95, TimeUnit.SECONDS) }.getOrDefault(false)
    }

    @Synchronized
    private fun complete(origin: String, result: CompletableFuture<Boolean>, ok: Boolean) {
        if (!ok) failed[origin] = System.currentTimeMillis()
        if (pending?.second === result) pending = null
        result.complete(ok)
    }

    fun close() {
        finish?.invoke(false)
    }

    @Synchronized
    fun failed(url: String) {
        failed[Links.origin(url)] = System.currentTimeMillis()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun start(url: String, agent: String, origin: String, result: CompletableFuture<Boolean>) {
        val cookies = CookieManager.getInstance()
        val before = Challenge.clearances(cookies.getCookie(origin).orEmpty())
        val page = WebView(activity)
        page.id = View.generateViewId()
        page.setBackgroundColor(Color.WHITE)
        val dialog = Dialog(activity)
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
        val density = activity.resources.displayMetrics.density
        fun dp(value: Int) = (value * density).toInt()
        val box = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            background = GradientDrawable().apply { setColor(Color.WHITE); cornerRadius = dp(16).toFloat() }
            clipToOutline = true
        }
        val bar = LinearLayout(activity).apply {
            gravity = Gravity.END or Gravity.CENTER_VERTICAL
            setBackgroundColor(0xFF120F1D.toInt())
            setPadding(dp(16), dp(8), dp(8), dp(8))
        }
        val close = ImageButton(activity).apply {
            id = View.generateViewId()
            setImageResource(android.R.drawable.ic_menu_close_clear_cancel)
            setColorFilter(Color.WHITE)
            background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(0xFF262336.toInt()) }
            contentDescription = cancel()
            setOnFocusChangeListener { _, focused ->
                (background as GradientDrawable).setColor(if (focused) 0xFF454CD4.toInt() else 0xFF262336.toInt())
            }
            nextFocusDownId = page.id
        }
        page.nextFocusUpId = close.id
        bar.addView(close, LinearLayout.LayoutParams(dp(48), dp(48)))
        box.addView(bar)
        box.addView(page, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        dialog.setContentView(box)
        page.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            userAgentString = agent
            setSupportMultipleWindows(true)
        }
        cookies.setAcceptThirdPartyCookies(page, true)
        var done = false
        var loaded = false
        lateinit var poll: Runnable
        var generation = 0
        val quietUntil = android.os.SystemClock.uptimeMillis() + 2500
        lateinit var timeout: Runnable
        val end: (Boolean) -> Unit = { ok ->
            if (!done) {
                done = true
                main.removeCallbacks(poll)
                main.removeCallbacks(timeout)
                dialog.setOnDismissListener(null)
                dialog.dismiss()
                box.removeView(page)
                page.stopLoading()
                page.destroy()
                cookies.flush()
                finish = null
                complete(origin, result, ok)
            }
        }
        finish = end
        close.setOnClickListener { end(false) }
        dialog.setOnCancelListener { end(false) }
        dialog.setOnDismissListener { end(false) }
        page.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                request.url.scheme !in setOf("https", "http")

            override fun onPageStarted(view: WebView, url: String, icon: android.graphics.Bitmap?) {
                generation++
                loaded = false
                page.visibility = View.INVISIBLE
                if (dialog.isShowing) dialog.hide()
            }

            override fun onPageFinished(view: WebView, url: String) {
                loaded = Links.origin(url) == origin
                if (!loaded) end(false)
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) end(false)
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                end(false)
                return true
            }
        }
        fun reveal() {
            page.visibility = View.VISIBLE
            dialog.show()
            val bounds = activity.resources.displayMetrics
            dialog.window?.apply {
                setBackgroundDrawableResource(android.R.color.transparent)
                addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
                setDimAmount(0.72f)
                setGravity(Gravity.CENTER)
                setLayout(minOf(dp(412), bounds.widthPixels - dp(16)), minOf(dp(492), bounds.heightPixels - dp(32)))
            }
            page.isFocusableInTouchMode = true
            page.requestFocus()
        }
        val bounds = activity.resources.displayMetrics
        page.layout(0, 0, minOf(dp(412), bounds.widthPixels - dp(16)), minOf(dp(428), bounds.heightPixels - dp(96)))
        poll = object : Runnable {
            override fun run() {
                if (done) return
                val now = Challenge.clearances(cookies.getCookie(origin).orEmpty())
                if (now.any { (name, value) -> before[name] != value }) {
                    end(true)
                    return
                }
                if (!dialog.isShowing && android.os.SystemClock.uptimeMillis() > quietUntil + 7500) {
                    end(false)
                    return
                }
                if (loaded) {
                    val current = generation
                    page.evaluateJavascript(Challenge.widget) {
                        if (done || !loaded || generation != current) return@evaluateJavascript
                        if (it == "-1" && !page.title.isNullOrBlank() && !Challenge.title.containsMatchIn(page.title.orEmpty())) end(true)
                        else if (it == "1" && !dialog.isShowing && android.os.SystemClock.uptimeMillis() >= quietUntil) reveal()
                    }
                }
                main.postDelayed(this, 500)
            }
        }
        timeout = Runnable { end(false) }
        main.postDelayed(poll, 500)
        main.postDelayed(timeout, 90_000)
        page.loadUrl(url)
    }
}
