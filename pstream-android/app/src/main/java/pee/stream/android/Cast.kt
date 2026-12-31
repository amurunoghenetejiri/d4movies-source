package pee.stream.android

import android.app.Activity
import android.content.Context
import android.view.ContextThemeWrapper
import androidx.annotation.Keep
import androidx.core.content.ContextCompat
import androidx.mediarouter.app.MediaRouteChooserDialog
import androidx.mediarouter.media.MediaRouter
import com.google.android.gms.cast.CastMediaControlIntent
import com.google.android.gms.cast.HlsSegmentFormat
import com.google.android.gms.cast.HlsVideoSegmentFormat
import com.google.android.gms.cast.MediaInfo
import com.google.android.gms.cast.MediaLoadRequestData
import com.google.android.gms.cast.MediaMetadata
import com.google.android.gms.cast.framework.CastContext
import com.google.android.gms.cast.framework.CastSession
import com.google.android.gms.cast.framework.CastState
import com.google.android.gms.cast.framework.OptionsProvider
import com.google.android.gms.cast.framework.SessionManagerListener
import com.google.android.gms.cast.framework.SessionProvider
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import org.json.JSONObject
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import com.google.android.gms.cast.framework.CastOptions as Options

@Keep
class CastOptions : OptionsProvider {
    override fun getCastOptions(context: Context): Options = Options.Builder()
        .setReceiverApplicationId(CastMediaControlIntent.DEFAULT_MEDIA_RECEIVER_APPLICATION_ID)
        .build()

    override fun getAdditionalSessionProviders(context: Context): List<SessionProvider>? = null
}

class Cast(private val activity: Activity, private val emit: (JSONObject) -> Unit) : SessionManagerListener<CastSession> {
    private var context: CastContext? = null
    private var media: JSONObject? = null
    private var outcome: CompletableFuture<JSONObject>? = null
    private var released = false
    private val stateListener = com.google.android.gms.cast.framework.CastStateListener { push() }

    fun init() {
        runCatching {
            CastContext.getSharedInstance(activity, ContextCompat.getMainExecutor(activity)).addOnSuccessListener { cast ->
                if (released) return@addOnSuccessListener
                context = cast
                cast.addCastStateListener(stateListener)
                cast.sessionManager.addSessionManagerListener(this, CastSession::class.java)
                push()
            }
        }
    }

    fun release() {
        released = true
        context?.removeCastStateListener(stateListener)
        context?.sessionManager?.removeSessionManagerListener(this, CastSession::class.java)
        outcome?.complete(JSONObject().put("cancelled", true))
    }

    private fun session() = context?.sessionManager?.currentCastSession?.takeIf { it.isConnected }

    private fun device(session: CastSession?) = session?.castDevice?.friendlyName?.takeIf { it != "Default Media Receiver" }

    fun state(): JSONObject {
        val cast = context
        val session = session()
        return JSONObject()
            .put("available", cast != null && cast.castState != CastState.NO_DEVICES_AVAILABLE)
            .put("casting", session != null)
            .put("device", device(session) ?: JSONObject.NULL)
    }

    private fun push() = emit(state())

    fun start(params: JSONObject): JSONObject {
        val wait = CompletableFuture<JSONObject>()
        activity.runOnUiThread {
            val cast = context ?: run {
                wait.completeExceptionally(IllegalStateException("Cast isn't ready."))
                return@runOnUiThread
            }
            outcome?.complete(JSONObject().put("cancelled", true))
            outcome = wait
            media = params
            val current = session()
            if (current != null) return@runOnUiThread load(current)
            val themed = ContextThemeWrapper(activity, androidx.appcompat.R.style.Theme_AppCompat_Dialog)
            MediaRouteChooserDialog(themed).apply {
                routeSelector = cast.mergedSelector ?: return@apply
                setOnDismissListener {
                    if (MediaRouter.getInstance(activity).selectedRoute.isDefault) finish(JSONObject().put("cancelled", true))
                }
                show()
            }
        }
        return runCatching { wait.get(3, TimeUnit.MINUTES) }
            .getOrElse {
                activity.runOnUiThread {
                    if (outcome === wait) {
                        outcome = null
                        media = null
                    }
                }
                throw IllegalStateException(it.cause?.message ?: "Couldn't cast.")
            }
    }

    fun stop() {
        context?.sessionManager?.endCurrentSession(true)
    }

    private fun finish(result: JSONObject?, error: String? = null) {
        val wait = outcome ?: return
        outcome = null
        media = null
        if (error != null) wait.completeExceptionally(IllegalStateException(error)) else wait.complete(result)
    }

    private fun load(session: CastSession) {
        val params = media ?: return
        val remote = session.remoteMediaClient ?: return fail()
        val type = params.optString("contentType")
        val info = MediaInfo.Builder(params.optString("url"))
            .setContentType(type)
            .setStreamType(MediaInfo.STREAM_TYPE_BUFFERED)
            .setMetadata(MediaMetadata(MediaMetadata.MEDIA_TYPE_MOVIE).apply {
                params.optString("title").takeIf { it.isNotEmpty() }?.let { putString(MediaMetadata.KEY_TITLE, it) }
            })
            .apply {
                if (type == "application/x-mpegurl" && params.has("fmp4") && !params.isNull("fmp4")) {
                    val fmp4 = params.optBoolean("fmp4")
                    setHlsSegmentFormat(if (fmp4) HlsSegmentFormat.FMP4 else HlsSegmentFormat.TS)
                    setHlsVideoSegmentFormat(if (fmp4) HlsVideoSegmentFormat.FMP4 else HlsVideoSegmentFormat.MPEG2_TS)
                }
            }
            .build()
        val request = MediaLoadRequestData.Builder()
            .setMediaInfo(info)
            .setAutoplay(true)
            .setCurrentTime((params.optDouble("currentTime", 0.0) * 1000).toLong())
            .build()
        remote.load(request).setResultCallback { result ->
            if (result.status.isSuccess) finish(JSONObject().put("device", device(session) ?: JSONObject.NULL))
            else fail()
        }
    }

    private fun fail() {
        if (outcome == null) return
        finish(null, "Couldn't cast.")
        stop()
    }

    override fun onSessionStarted(session: CastSession, sessionId: String) {
        push()
        load(session)
    }

    override fun onSessionResumed(session: CastSession, wasSuspended: Boolean) = push()
    override fun onSessionEnded(session: CastSession, error: Int) {
        fail()
        push()
    }

    override fun onSessionStartFailed(session: CastSession, error: Int) = fail()
    override fun onSessionStarting(session: CastSession) {}
    override fun onSessionEnding(session: CastSession) {}
    override fun onSessionResuming(session: CastSession, sessionId: String) {}
    override fun onSessionResumeFailed(session: CastSession, error: Int) {}
    override fun onSessionSuspended(session: CastSession, reason: Int) {}

    companion object {
        fun supported(context: Context, tv: Boolean): Boolean = !tv && runCatching {
            GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(context) == ConnectionResult.SUCCESS
        }.getOrDefault(false)
    }
}
