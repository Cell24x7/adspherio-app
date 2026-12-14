package com.adspherio.sdk.banner

import android.content.Context
import android.graphics.Bitmap
import android.util.AttributeSet
import android.view.Gravity
import android.widget.FrameLayout
import android.widget.ImageView
import com.adspherio.sdk.AdError
import com.adspherio.sdk.AdErrorCode
import com.adspherio.sdk.AdListener
import com.adspherio.sdk.R
import com.adspherio.sdk.internal.AdSession
import com.adspherio.sdk.internal.Core
import com.adspherio.sdk.internal.LoadResult
import com.adspherio.sdk.internal.Sdk
import com.adspherio.sdk.internal.dp
import com.adspherio.sdk.internal.net.AdAnswer
import com.adspherio.sdk.internal.view.TapDetector
import com.adspherio.sdk.internal.view.ViewabilityTracker

/**
 * A banner (plan 15 K3, U2): call [load] to show an ad, [destroy] when done. It takes no space
 * until an ad is drawn (no-fill collapses). Banners do not refresh on their own (C8): each
 * [load] is explicit. Usable from XML with `app:adspherio_unitId` and `app:adspherio_adSize`.
 */
public class BannerView : FrameLayout {
    /** The unit id from the panel (or `Adspherio.TestIds.BANNER`). */
    public var unitId: String

    /** The space the banner has; the ad server picks a creative that fits. */
    public var adSize: AdSize

    /** Callbacks on the main thread. */
    public var listener: AdListener? = null

    private val image = ImageView(context).apply {
        scaleType = ImageView.ScaleType.FIT_XY
        adjustViewBounds = false
    }
    private var generation = 0
    private var shown: Shown? = null
    private var destroyed = false

    private class Shown(val fill: AdAnswer.Fill, val session: AdSession, val tracker: ViewabilityTracker, val loadedAtMs: Long)

    public constructor(context: Context, unitId: String, adSize: AdSize) : super(context) {
        this.unitId = unitId
        this.adSize = adSize
    }

    @JvmOverloads
    public constructor(context: Context, attrs: AttributeSet?, defStyleAttr: Int = 0) : super(context, attrs, defStyleAttr) {
        val values = context.obtainStyledAttributes(attrs, R.styleable.AdspherioBannerView, defStyleAttr, 0)
        try {
            unitId = values.getString(R.styleable.AdspherioBannerView_adspherio_unitId).orEmpty()
            adSize = AdSize.fromIndex(values.getInt(R.styleable.AdspherioBannerView_adspherio_adSize, 0))
        } finally {
            values.recycle()
        }
    }

    init {
        addView(image, LayoutParams(0, 0, Gravity.CENTER))
        image.visibility = GONE
    }

    /** Loads and shows an ad. Call on the main thread. */
    public fun load() {
        if (destroyed) return
        val core = Sdk.core
        if (core == null) {
            fail(AdError(AdErrorCode.NOT_INITIALIZED, "call Adspherio.initialize first"))
            return
        }
        val current = ++generation
        var bitmap: Bitmap? = null
        core.requestAd(unitId, slot = adSize.width to adSize.height, prepare = { fill ->
            val banner = fill.banner
            if (fill.format != "banner" || banner == null) {
                AdError(AdErrorCode.BAD_UNIT, "this is not a banner unit")
            } else {
                bitmap = core.images.loadBlocking(banner.url, context.dp(banner.width), context.dp(banner.height))
                if (bitmap == null) AdError(AdErrorCode.NETWORK, "the ad image could not be loaded") else null
            }
        }) { result ->
            if (current != generation || destroyed) return@requestAd
            when (result) {
                is LoadResult.Failed -> fail(result.error)
                is LoadResult.Loaded -> show(core, result, bitmap!!)
            }
        }
    }

    private fun show(core: Core, result: LoadResult.Loaded, bitmap: Bitmap) {
        clear()
        val fill = result.fill
        val banner = fill.banner!!
        val width = context.dp(banner.width)
        val height = context.dp(banner.height)
        image.setImageBitmap(bitmap)
        image.contentDescription = banner.alt.ifEmpty { "Advertisement" }
        image.layoutParams = LayoutParams(width, height, Gravity.CENTER)
        image.visibility = VISIBLE
        val session = AdSession(core, fill.token, fill.clickUrl) { listener?.onClicked() }
        TapDetector { session.click(context) }.attach(image)
        // F6: the ad never becomes viewable when its view is smaller than 90% of the creative.
        val tracker = ViewabilityTracker(
            view = image,
            requiredMs = fill.rules.viewableMs,
            minPercent = fill.rules.minVisiblePercent,
            counts = { image.width >= width * MIN_SIZE_SHARE && image.height >= height * MIN_SIZE_SHARE },
        ) { session.send("viewable") }
        shown = Shown(fill, session, tracker, result.loadedAtMs)
        requestLayout()
        listener?.onLoaded()
        if (isAttachedToWindow) post { render() }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (shown?.session?.rendered == false) post { render() }
    }

    /** The impression: once, when the loaded ad is attached to a window. */
    private fun render() {
        val current = shown ?: return
        if (current.session.rendered || !isAttachedToWindow) return
        val core = Sdk.core ?: return
        if (core.clock.elapsedMs() - current.loadedAtMs > current.fill.expiresInSeconds * 1_000L) {
            clear()
            fail(AdError(AdErrorCode.EXPIRED, "the ad expired before it was shown: load again"))
            return
        }
        current.session.send("rendered")
        current.tracker.start()
        listener?.onShown()
    }

    private fun fail(error: AdError) {
        listener?.onFailed(error)
    }

    private fun clear() {
        shown?.tracker?.stop()
        shown = null
        image.setImageDrawable(null)
        image.setOnTouchListener(null)
        image.visibility = GONE
    }

    /** Stops measuring and releases the ad. The view cannot load again. */
    public fun destroy() {
        destroyed = true
        generation++
        clear()
        listener = null
    }

    private companion object {
        const val MIN_SIZE_SHARE = 0.9
    }
}
