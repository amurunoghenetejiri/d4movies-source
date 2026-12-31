package pee.stream.android

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.SurfaceView
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player as Media
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.common.text.CueGroup
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

@OptIn(UnstableApi::class)
object Player {
    private val main = Handler(Looper.getMainLooper())
    private var exo: ExoPlayer? = null
    private var surface: SurfaceView? = null
    private var emit: ((JSONObject) -> Unit)? = null
    private var meta = MediaMetadata.EMPTY
    private var next = false
    private var previous = false
    private var forwarding: ForwardingPlayer? = null
    private val sessionListeners = mutableListOf<Media.Listener>()
    private var saved: String? = null
    private var savedAt = 0L
    var onAction: ((String) -> Unit)? = null
    var onCues: ((String) -> Unit)? = null

    val player: ExoPlayer? get() = exo

    private val ticker = object : Runnable {
        override fun run() {
            send()
            if (exo?.isPlaying == true) main.postDelayed(this, 250) else main.postDelayed(this, 1000)
        }
    }

    fun attach(view: SurfaceView, report: (JSONObject) -> Unit) {
        surface = view
        emit = report
        exo?.setVideoSurfaceView(view)
    }

    fun detach(view: SurfaceView) {
        if (surface === view) {
            exo?.clearVideoSurfaceView(view)
            surface = null
        }
    }

    private fun create(context: Context): ExoPlayer {
        exo?.let { return it }
        val renderers = DefaultRenderersFactory(context)
            .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_PREFER)
            .setEnableDecoderFallback(true)
        val load = DefaultLoadControl.Builder()
            .setBufferDurationsMs(15_000, 60_000, 1_500, 3_000)
            .build()
        val player = ExoPlayer.Builder(context, renderers)
            .setLoadControl(load)
            .setHandleAudioBecomingNoisy(true)
            .build()
        player.addListener(object : Media.Listener {
            override fun onEvents(player: Media, events: Media.Events) = send()
            override fun onTracksChanged(tracks: Tracks) = sendTracks(tracks)
            override fun onVideoSizeChanged(size: VideoSize) = send()
            override fun onCues(cueGroup: CueGroup) {
                onCues?.invoke(cueGroup.cues.mapNotNull { it.text }.joinToString("\n"))
            }
            override fun onPlayerError(error: PlaybackException) {
                emit?.invoke(JSONObject().put("error", error.errorCodeName).put("message", error.message ?: ""))
            }
        })
        surface?.let(player::setVideoSurfaceView)
        exo = player
        main.post(ticker)
        return player
    }

    private fun send() {
        val player = exo ?: return
        if (System.currentTimeMillis() - savedAt >= 5000) remember()
        val duration = player.duration.takeIf { it != C.TIME_UNSET && it > 0 }
        emit?.invoke(
            JSONObject()
                .put("time", player.currentPosition / 1000.0)
                .put("duration", duration?.div(1000.0) ?: JSONObject.NULL)
                .put("buffered", player.bufferedPosition / 1000.0)
                .put("playing", player.playWhenReady)
                .put("loading", player.playbackState == Media.STATE_BUFFERING)
                .put("ended", player.playbackState == Media.STATE_ENDED)
                .put("ready", player.playbackState == Media.STATE_READY)
                .put("volume", player.volume.toDouble())
                .put("rate", player.playbackParameters.speed.toString().toDouble())
                .put("width", player.videoSize.width)
                .put("height", player.videoSize.height),
        )
    }

    private fun sendTracks(tracks: Tracks) {
        val video = JSONArray()
        val audio = JSONArray()
        val text = JSONArray()
        tracks.groups.forEachIndexed { group, info ->
            for (index in 0 until info.length) {
                if (!info.isTrackSupported(index)) continue
                val format = info.getTrackFormat(index)
                val entry = JSONObject()
                    .put("id", "$group:$index")
                    .put("selected", info.isTrackSelected(index))
                    .put("codec", format.codecs ?: format.sampleMimeType ?: JSONObject.NULL)
                    .put("bitrate", format.bitrate.takeIf { it > 0 } ?: JSONObject.NULL)
                when (info.type) {
                    C.TRACK_TYPE_VIDEO -> video.put(
                        entry.put("width", format.width).put("height", format.height)
                            .put("fps", format.frameRate.takeIf { it > 0 }?.toDouble() ?: JSONObject.NULL),
                    )
                    C.TRACK_TYPE_AUDIO -> audio.put(
                        entry.put("language", format.language ?: "").put("label", format.label ?: "")
                            .put("channels", format.channelCount),
                    )
                    C.TRACK_TYPE_TEXT -> text.put(entry.put("language", format.language ?: "").put("label", format.label ?: ""))
                }
            }
        }
        emit?.invoke(JSONObject().put("video", video).put("audio", audio).put("text", text))
    }

    private fun local(url: String): Uri? {
        val path = Uri.parse(url).path ?: return null
        if (!path.startsWith(Downloads.OFFLINE)) return null
        val rest = Uri.decode(path.removePrefix(Downloads.OFFLINE))
        return Downloads.file(rest.substringBefore('/'), rest.substringAfter('/', ""))?.let(Uri::fromFile)
    }

    fun load(context: Context, params: JSONObject) {
        val url = params.getString("url")
        val type = params.optString("type")
        val media = Downloads.mediaTarget(url)
        val target = media?.first ?: url
        val file = local(url)
        remember()
        saved = if (file != null) Uri.parse(url).path?.removePrefix(Downloads.OFFLINE)?.substringBefore('/') else null
        savedAt = System.currentTimeMillis()
        val player = create(context)
        val given = params.optJSONObject("headers")
        val headers = media?.second ?: given?.keys()?.asSequence()?.associateWith { given.optString(it) }.orEmpty()
        val http = DataSource.Factory { MediaSource(target, headers) }
        val factory = DefaultMediaSourceFactory(DefaultDataSource.Factory(context, http))
        val item = MediaItem.Builder()
            .setUri(file ?: Uri.parse(target))
            .setMediaMetadata(meta)
            .apply {
                when (type) {
                    "hls" -> setMimeType(MimeTypes.APPLICATION_M3U8)
                    "dash" -> setMimeType(MimeTypes.APPLICATION_MPD)
                }
            }
            .build()
        val startAt = ((if (params.optBoolean("resume") && saved != null) Downloads.position(saved!!) else params.optDouble("startAt", 0.0)) * 1000).toLong()
        player.setMediaSource(factory.createMediaSource(item), startAt)
        player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
            .clearOverridesOfType(C.TRACK_TYPE_VIDEO).clearOverridesOfType(C.TRACK_TYPE_AUDIO)
            .clearOverridesOfType(C.TRACK_TYPE_TEXT).setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
        player.playWhenReady = params.optBoolean("autoplay", true)
        player.prepare()
    }

    fun play() = exo?.play()

    fun pause() {
        exo?.pause()
        remember()
    }

    fun seek(seconds: Double) = exo?.seekTo((seconds * 1000).toLong().coerceAtLeast(0))

    fun volume(value: Double) = exo?.setVolume(value.toFloat().coerceIn(0f, 1f))

    fun rate(value: Double) = exo?.setPlaybackParameters(PlaybackParameters(value.toFloat().coerceIn(0.25f, 4f)))

    fun describe(params: JSONObject) {
        meta = MediaMetadata.Builder()
            .setTitle(params.optString("title").ifEmpty { null })
            .setArtist(params.optString("artist").ifEmpty { null })
            .setArtworkUri(params.optString("artwork").ifEmpty { null }?.let(Uri::parse))
            .build()
        val commands = params.optBoolean("next") != next || params.optBoolean("previous") != previous
        next = params.optBoolean("next")
        previous = params.optBoolean("previous")
        val player = exo ?: return
        player.currentMediaItem?.let {
            if (it.mediaMetadata != meta) player.replaceMediaItem(player.currentMediaItemIndex, it.buildUpon().setMediaMetadata(meta).build())
        }
        if (commands) forwarding?.let { f -> sessionListeners.toList().forEach { it.onAvailableCommandsChanged(f.availableCommands) } }
    }

    fun session(context: Context): Media = forwarding ?: object : ForwardingPlayer(create(context.applicationContext)) {
        override fun addListener(listener: Media.Listener) {
            sessionListeners += listener
            super.addListener(listener)
        }

        override fun removeListener(listener: Media.Listener) {
            sessionListeners -= listener
            super.removeListener(listener)
        }

        override fun getAvailableCommands(): Media.Commands = super.getAvailableCommands().buildUpon()
            .removeAll(Media.COMMAND_SEEK_TO_NEXT, Media.COMMAND_SEEK_TO_PREVIOUS)
            .apply {
                if (next) add(Media.COMMAND_SEEK_TO_NEXT)
                if (previous) add(Media.COMMAND_SEEK_TO_PREVIOUS)
            }
            .build()

        override fun isCommandAvailable(command: Int) = availableCommands.contains(command)

        override fun seekToNext() {
            if (next) onAction?.invoke("nexttrack")
        }

        override fun seekToPrevious() {
            if (previous) onAction?.invoke("previoustrack")
        }
    }.also { forwarding = it }

    private fun select(id: String, type: Int) {
        val player = exo ?: return
        val builder = player.trackSelectionParameters.buildUpon()
        if (id.isEmpty()) {
            player.trackSelectionParameters = builder.clearOverridesOfType(type).build()
            return
        }
        val group = id.substringBefore(':').toIntOrNull() ?: return
        val index = id.substringAfter(':').toIntOrNull() ?: return
        val info = player.currentTracks.groups.getOrNull(group) ?: return
        if (info.type != type) return
        player.trackSelectionParameters = builder.setOverrideForType(TrackSelectionOverride(info.mediaTrackGroup, index)).build()
    }

    fun quality(id: String) = select(id, C.TRACK_TYPE_VIDEO)

    fun audio(id: String) = select(id, C.TRACK_TYPE_AUDIO)

    fun text(id: String) {
        val player = exo ?: return
        player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, id.isEmpty()).build()
        if (id.isNotEmpty()) select(id, C.TRACK_TYPE_TEXT)
    }

    fun stop() {
        remember()
        saved = null
        exo?.stop()
        exo?.clearMediaItems()
    }

    fun release() {
        remember()
        saved = null
        main.removeCallbacks(ticker)
        exo?.release()
        exo = null
        forwarding = null
        sessionListeners.clear()
    }

    fun active(): Boolean = exo?.let { it.playbackState != Media.STATE_IDLE } == true

    private fun remember() {
        val id = saved ?: return
        val player = exo ?: return
        if (player.playbackState == Media.STATE_IDLE) return
        Downloads.remember(id, player.currentPosition / 1000.0, if (player.duration == C.TIME_UNSET) 0.0 else player.duration / 1000.0)
        savedAt = System.currentTimeMillis()
    }
}
