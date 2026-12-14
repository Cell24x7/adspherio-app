package com.adspherio.sdk.internal.video

import android.content.Context
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.SurfaceTexture
import android.graphics.drawable.GradientDrawable
import android.media.MediaPlayer
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.Surface
import android.view.TextureView
import android.view.View
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.TextView
import com.adspherio.sdk.AdError
import com.adspherio.sdk.AdErrorCode
import com.adspherio.sdk.internal.AdSession
import com.adspherio.sdk.internal.AppState
import com.adspherio.sdk.internal.Core
import com.adspherio.sdk.internal.SdkLog
import com.adspherio.sdk.internal.dp
import com.adspherio.sdk.internal.net.Rules
import com.adspherio.sdk.internal.net.VideoCreative
import com.adspherio.sdk.internal.view.TapDetector
import com.adspherio.sdk.internal.view.UrlPolicy
import com.adspherio.sdk.internal.view.ViewabilityRule
import com.adspherio.sdk.internal.view.Visibility

/**
 * Plays a video ad (plan 15 K5, R12): `MediaPlayer` on a `TextureView` (works in scrolling lists),
 * muted autoplay while at least half of it is on screen and the app is in the foreground, paused
 * otherwise; an unmute button; `video_start`, quartiles, `video_complete` and `video_view` after
 * `cpvViewSeconds` of real play; `viewable` after 2 continuous seconds of play at 50%. Main
 * thread only.
 */
internal class VideoController(
    private val context: Context,
    private val core: Core,
    private val container: FrameLayout,
    private val video: VideoCreative,
    private val rules: Rules,
    private val session: AdSession,
    private val onRendered: () -> Unit,
    private val onComplete: () -> Unit,
    private val onError: (AdError) -> Unit,
) : TextureView.SurfaceTextureListener {
    private val handler = Handler(Looper.getMainLooper())
    private val texture = TextureView(context)
    private val poster = ImageView(context).apply { scaleType = ImageView.ScaleType.FIT_CENTER }
    private val muteButton = pill(context, "Unmute")
    private var player: MediaPlayer? = null
    private var surface: Surface? = null
    private var prepared = false
    private var released = false
    private var started = false
    private var muted = true
    private var durationMs = 0L
    private var watchedMs = 0L
    private var lastTickAtMs = -1L
    private var lastPositionMs = 0L
    private val viewability = ViewabilityRule(rules.viewableMs, rules.minVisiblePercent)

    var completed: Boolean = false
        private set

    private val tick = object : Runnable {
        override fun run() {
            update()
            if (!released) handler.postDelayed(this, TICK_MS)
        }
    }

    fun start() {
        if (!UrlPolicy.allowed(video.url, core.serverIsHttp)) {
            onError(AdError(AdErrorCode.INTERNAL, "video URL refused (not https)"))
            return
        }
        container.setBackgroundColor(Color.BLACK)
        container.addView(texture, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        container.addView(poster, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        container.addView(label(context), FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.START).apply {
            setMargins(context.dp(6), context.dp(6), 0, 0)
        })
        muteButton.contentDescription = "Unmute ad"
        muteButton.setOnClickListener { setMuted(!muted) }
        container.addView(muteButton, FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.START).apply {
            setMargins(context.dp(8), 0, 0, context.dp(8))
        })
        val cta = video.ctaText
        if (!cta.isNullOrBlank()) {
            val button = pill(context, cta.take(30))
            TapDetector { session.click(context) }.attach(button)
            container.addView(button, FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.END).apply {
                setMargins(0, 0, context.dp(8), context.dp(8))
            })
        }
        TapDetector { session.click(context) }.attach(texture)
        texture.surfaceTextureListener = this
        texture.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> fit() }
        video.posterUrl?.let { url ->
            core.images.load(url, context.dp(video.width.coerceAtMost(640)), context.dp(video.height.coerceAtMost(360))) { bitmap ->
                if (!released && !started && bitmap != null) poster.setImageBitmap(bitmap)
            }
        }
        val media = MediaPlayer()
        player = media
        try {
            media.setDataSource(context, Uri.parse(video.url), mapOf("User-Agent" to core.userAgent()))
            media.setVolume(0f, 0f)
            media.setOnPreparedListener {
                prepared = true
                durationMs = (it.duration.toLong().takeIf { value -> value > 0 } ?: video.durationMs)
                surface?.let { s -> it.setSurface(s) }
                fit()
                update()
            }
            media.setOnInfoListener { _, what, _ ->
                if (what == MediaPlayer.MEDIA_INFO_VIDEO_RENDERING_START) poster.visibility = View.GONE
                false
            }
            media.setOnCompletionListener { complete() }
            media.setOnErrorListener { _, what, extra ->
                SdkLog.w("video error $what/$extra")
                if (!completed) onError(AdError(AdErrorCode.NETWORK, "the video could not be played"))
                true
            }
            media.prepareAsync()
        } catch (error: Exception) {
            SdkLog.w("video could not start: ${error.javaClass.simpleName}")
            onError(AdError(AdErrorCode.INTERNAL, "the video could not be played"))
            return
        }
        handler.post(tick)
    }

    fun setMuted(value: Boolean) {
        if (muted == value) return
        muted = value
        val volume = if (value) 0f else 1f
        player?.setVolume(volume, volume)
        muteButton.text = if (value) "Unmute" else "Mute"
        muteButton.contentDescription = if (value) "Unmute ad" else "Mute ad"
        if (started) session.send(if (value) "video_mute" else "video_unmute")
    }

    /** Closed before the end (interstitials). */
    fun skipped() {
        if (started && !completed) session.send("video_skip")
    }

    fun release() {
        if (released) return
        released = true
        handler.removeCallbacks(tick)
        player?.let {
            it.setOnCompletionListener(null)
            it.setOnErrorListener(null)
            try {
                it.release()
            } catch (_: RuntimeException) {
            }
        }
        player = null
        surface?.release()
        surface = null
    }

    private fun isPlaying(): Boolean = try {
        player?.isPlaying == true
    } catch (_: IllegalStateException) {
        false
    }

    private fun update() {
        val media = player ?: return
        if (released || !prepared || completed) return
        val now = core.clock.elapsedMs()
        val visible = Visibility.percent(texture)
        val foreground = AppState.isForeground
        val canPlay = foreground && visible >= rules.minVisiblePercent && surface != null
        val playing = isPlaying()
        if (canPlay && !playing) {
            media.start()
            if (!started) {
                started = true
                session.send("rendered")
                session.send("video_start")
                onRendered()
            }
        } else if (!canPlay && playing) {
            media.pause()
        }
        val position = try {
            media.currentPosition.toLong()
        } catch (_: IllegalStateException) {
            lastPositionMs
        }
        // Real play only: the position moved, at most by the wall time that passed.
        if (playing && lastTickAtMs >= 0 && position > lastPositionMs) {
            watchedMs += minOf(position - lastPositionMs, now - lastTickAtMs + TICK_MS)
        }
        lastTickAtMs = now
        lastPositionMs = position
        if (viewability.sample(now, if (playing) visible else 0.0, foreground)) session.send("viewable")
        if (durationMs > 0 && started) {
            val share = position.toDouble() / durationMs
            if (share >= 0.25) session.send("video_q25")
            if (share >= 0.5) session.send("video_q50")
            if (share >= 0.75) session.send("video_q75")
        }
        if (rules.cpvViewSeconds > 0 && watchedMs >= rules.cpvViewSeconds * 1_000L) sendView()
    }

    private fun sendView() {
        session.send("video_view", Math.round(watchedMs / 100.0) / 10.0)
    }

    private fun complete() {
        if (completed) return
        update()
        completed = true
        if (started) {
            session.send("video_q25")
            session.send("video_q50")
            session.send("video_q75")
            session.send("video_complete")
            // Played to the end: a view when it played the view time, or all of a shorter video
            // (the server allows min(view time, length), event.processor minViewDelayMs).
            watchedMs = maxOf(watchedMs, durationMs)
            if (rules.cpvViewSeconds > 0 && watchedMs >= minOf(rules.cpvViewSeconds * 1_000L, durationMs)) sendView()
        }
        onComplete()
    }

    /** Letterboxes the video inside the view. */
    private fun fit() {
        val width = texture.width.toFloat()
        val height = texture.height.toFloat()
        val videoWidth = (player?.takeIf { prepared }?.videoWidth ?: 0).takeIf { it > 0 } ?: video.width
        val videoHeight = (player?.takeIf { prepared }?.videoHeight ?: 0).takeIf { it > 0 } ?: video.height
        if (width <= 0f || height <= 0f || videoWidth <= 0 || videoHeight <= 0) return
        val ratio = videoWidth.toFloat() / videoHeight
        val shownWidth = minOf(width, height * ratio)
        val shownHeight = shownWidth / ratio
        val matrix = Matrix()
        matrix.setScale(shownWidth / width, shownHeight / height, width / 2f, height / 2f)
        texture.setTransform(matrix)
    }

    override fun onSurfaceTextureAvailable(texture: SurfaceTexture, width: Int, height: Int) {
        val created = Surface(texture)
        surface = created
        if (prepared) player?.setSurface(created)
        fit()
    }

    override fun onSurfaceTextureSizeChanged(texture: SurfaceTexture, width: Int, height: Int) = fit()

    override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean {
        try {
            if (isPlaying()) player?.pause()
            player?.setSurface(null)
        } catch (_: IllegalStateException) {
        }
        surface?.release()
        surface = null
        return true
    }

    override fun onSurfaceTextureUpdated(texture: SurfaceTexture) = Unit

    companion object {
        const val TICK_MS = 100L

        fun pill(context: Context, text: String): TextView = TextView(context).apply {
            this.text = text
            setTextColor(Color.WHITE)
            textSize = 13f
            minHeight = context.dp(32)
            gravity = Gravity.CENTER
            setPadding(context.dp(12), context.dp(6), context.dp(12), context.dp(6))
            background = GradientDrawable().apply {
                cornerRadius = context.dp(16).toFloat()
                setColor(0xB3000000.toInt())
            }
        }

        fun label(context: Context): TextView = TextView(context).apply {
            text = "Ad"
            setTextColor(Color.WHITE)
            textSize = 11f
            setPadding(context.dp(5), context.dp(1), context.dp(5), context.dp(1))
            background = GradientDrawable().apply {
                cornerRadius = context.dp(3).toFloat()
                setColor(0x99000000.toInt())
            }
        }
    }
}
