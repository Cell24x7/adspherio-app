package com.adspherio.sdk.video

import android.content.Context
import android.util.AttributeSet
import android.widget.FrameLayout
import com.adspherio.sdk.AdError
import com.adspherio.sdk.AdErrorCode
import com.adspherio.sdk.AdListener
import com.adspherio.sdk.internal.AdSession
import com.adspherio.sdk.internal.LoadResult
import com.adspherio.sdk.internal.Sdk
import com.adspherio.sdk.internal.video.VideoController

/**
 * An inline video ad (plan 15 K5, U6): plays muted while at least half of it is on screen and
 * pauses when it scrolls away or the app goes to the background. Its height follows the video's
 * shape when the height is `wrap_content`. Call [load], then [destroy] when done.
 */
public class VideoAdView : FrameLayout {
    /** The video unit id from the panel (or `Adspherio.TestIds.VIDEO`). */
    public var unitId: String

    /** Callbacks on the main thread. */
    public var listener: AdListener? = null

    private var controller: VideoController? = null
    private var ratio = 16f / 9f
    private var generation = 0
    private var destroyed = false

    public constructor(context: Context, unitId: String) : super(context) {
        this.unitId = unitId
    }

    @JvmOverloads
    public constructor(context: Context, attrs: AttributeSet?, defStyleAttr: Int = 0) : super(context, attrs, defStyleAttr) {
        unitId = ""
    }

    /** Loads a video ad; it starts when on screen. Call on the main thread. */
    public fun load() {
        if (destroyed) return
        val core = Sdk.core
        if (core == null) {
            listener?.onFailed(AdError(AdErrorCode.NOT_INITIALIZED, "call Adspherio.initialize first"))
            return
        }
        val current = ++generation
        core.requestAd(unitId, prepare = { fill ->
            if (fill.format != "video" || fill.video == null) AdError(AdErrorCode.BAD_UNIT, "this is not a video unit") else null
        }) { result ->
            if (current != generation || destroyed) return@requestAd
            when (result) {
                is LoadResult.Failed -> listener?.onFailed(result.error)
                is LoadResult.Loaded -> {
                    release()
                    val fill = result.fill
                    val video = fill.video!!
                    if (video.width > 0 && video.height > 0) ratio = video.width.toFloat() / video.height
                    val session = AdSession(core, fill.token, fill.clickUrl) { listener?.onClicked() }
                    controller = VideoController(
                        context = context,
                        core = core,
                        container = this,
                        video = video,
                        rules = fill.rules,
                        session = session,
                        onRendered = { listener?.onShown() },
                        onComplete = {},
                        onError = { error -> listener?.onFailed(error) },
                    ).also { it.start() }
                    requestLayout()
                    listener?.onLoaded()
                }
            }
        }
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        if (MeasureSpec.getMode(heightMeasureSpec) != MeasureSpec.EXACTLY && MeasureSpec.getMode(widthMeasureSpec) != MeasureSpec.UNSPECIFIED) {
            val width = MeasureSpec.getSize(widthMeasureSpec)
            val height = (width / ratio).toInt()
            super.onMeasure(widthMeasureSpec, MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY))
        } else {
            super.onMeasure(widthMeasureSpec, heightMeasureSpec)
        }
    }

    private fun release() {
        controller?.release()
        controller = null
        removeAllViews()
    }

    /** Stops the video and releases the player. The view cannot load again. */
    public fun destroy() {
        destroyed = true
        generation++
        release()
        listener = null
    }
}
