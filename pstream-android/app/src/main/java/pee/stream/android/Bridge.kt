package pee.stream.android

import android.annotation.SuppressLint
import android.os.Handler
import android.os.Looper
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import org.json.JSONObject
import java.util.concurrent.Executors

class Bridge(web: WebView, origin: String) {
    private class Method(val ui: Boolean, val run: (JSONObject) -> Any?)

    private val main = Handler(Looper.getMainLooper())
    private val pool = Executors.newFixedThreadPool(4)
    private val methods = HashMap<String, Method>()
    private var port: JavaScriptReplyProxy? = null

    init {
        @SuppressLint("RequiresFeature")
        WebViewCompat.addWebMessageListener(web, "pstreamNative", setOf(origin)) { _, message, _, isMainFrame, reply ->
            if (isMainFrame) receive(message.data, reply)
        }
    }

    fun close() = pool.shutdown()

    fun on(name: String, ui: Boolean = false, run: (JSONObject) -> Any?) {
        methods[name] = Method(ui, run)
    }

    fun emit(event: String, data: Any?) = main.post {
        port?.postMessage(JSONObject().put("event", event).put("data", data ?: JSONObject.NULL).toString())
    }

    private fun receive(text: String?, reply: JavaScriptReplyProxy) {
        port = reply
        val request = runCatching { JSONObject(text ?: return) }.getOrNull() ?: return
        val id = request.opt("id") ?: return
        val method = methods[request.optString("method")]
            ?: return reply.postMessage(JSONObject().put("id", id).put("error", "unknown method").toString())
        val params = request.optJSONObject("params") ?: JSONObject()
        val work = Runnable {
            val answer = JSONObject().put("id", id)
            runCatching { method.run(params) }
                .onSuccess { answer.put("result", it ?: JSONObject.NULL) }
                .onFailure { answer.put("error", it.message ?: it.javaClass.simpleName) }
            main.post { reply.postMessage(answer.toString()) }
        }
        if (method.ui) work.run() else pool.execute(work)
    }
}
