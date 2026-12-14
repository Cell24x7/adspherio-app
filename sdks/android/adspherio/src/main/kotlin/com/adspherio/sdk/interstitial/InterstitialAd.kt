package com.adspherio.sdk.interstitial

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import com.adspherio.sdk.AdError
import com.adspherio.sdk.AdErrorCode
import com.adspherio.sdk.internal.AppState
import com.adspherio.sdk.internal.Core
import com.adspherio.sdk.internal.InterstitialPolicy
import com.adspherio.sdk.internal.LoadResult
import com.adspherio.sdk.internal.Sdk
import com.adspherio.sdk.internal.SdkLog
import com.adspherio.sdk.internal.net.AdAnswer

/**
 * A full-screen ad (plan 15 U3, K4, R13): an image or a video. Load it early, then [show] it at a
 * natural break (a level end, not app launch). [show] fails with `too_soon` sooner than the
 * unit's interval after the app's last interstitial or within 10 seconds of the app opening, with
 * `app_not_foreground` in the background and with `expired` 55 minutes after loading.
 */
public class InterstitialAd internal constructor(
    internal val core: Core,
    internal val fill: AdAnswer.Fill,
    internal val bitmap: Bitmap?,
    private val loadedAtMs: Long,
    /** Callbacks on the main thread. */
    public var listener: InterstitialAdListener?,
) {
    internal val id: Int = nextId++
    private var used = false

    /** True 55 minutes after loading: load a new one. */
    public val isExpired: Boolean
        get() = core.clock.elapsedMs() - loadedAtMs > fill.expiresInSeconds * 1_000L

    /** Shows the ad full screen. False (and `onFailed`) when it may not show now. */
    public fun show(activity: Activity): Boolean {
        if (used) return refuse(AdErrorCode.INTERNAL, "this ad was shown already: load a new one")
        val now = core.clock.elapsedMs()
        val problem = InterstitialPolicy.check(
            nowMs = now,
            loadedAtMs = loadedAtMs,
            expiresInSeconds = fill.expiresInSeconds,
            foreground = AppState.isForeground && !activity.isFinishing,
            openedAtMs = AppState.openedAtMs,
            lastShownAtMs = AppState.lastInterstitialAtMs,
            minIntervalSeconds = fill.interstitial?.minIntervalSeconds ?: 0,
        )
        if (problem != null) return refuse(problem, messageFor(problem))
        used = true
        AppState.lastInterstitialAtMs = now
        Registry.ads[id] = this
        activity.startActivity(Intent(activity, InterstitialActivity::class.java).putExtra(InterstitialActivity.EXTRA_ID, id))
        @Suppress("DEPRECATION")
        activity.overridePendingTransition(0, 0)
        return true
    }

    private fun refuse(code: AdErrorCode, message: String): Boolean {
        SdkLog.w("interstitial not shown: $message")
        listener?.onFailed(AdError(code, message))
        return false
    }

    private fun messageFor(code: AdErrorCode) = when (code) {
        AdErrorCode.EXPIRED -> "the ad expired: load a new one"
        AdErrorCode.APP_NOT_FOREGROUND -> "the app is in the background"
        else -> "too soon after the app opened or after the last interstitial"
    }

    /** Loaded ads waiting for their activity, by id (never parcelled, K4). */
    internal object Registry {
        val ads: MutableMap<Int, InterstitialAd> = HashMap()
    }

    public companion object {
        private var nextId = 1

        /** Loads an interstitial; [listener] gets `onLoaded(ad)` or `onFailed`. Main thread. */
        @JvmStatic
        public fun load(context: Context, unitId: String, listener: InterstitialAdListener) {
            val core = Sdk.core
            if (core == null) {
                listener.onFailed(AdError(AdErrorCode.NOT_INITIALIZED, "call Adspherio.initialize first"))
                return
            }
            val metrics = context.resources.displayMetrics
            var bitmap: Bitmap? = null
            core.requestAd(unitId, prepare = { fill ->
                when {
                    fill.interstitial == null -> AdError(AdErrorCode.BAD_UNIT, "this is not an interstitial unit")
                    fill.format == "banner" && fill.banner != null -> {
                        bitmap = core.images.loadBlocking(fill.banner.url, metrics.widthPixels, metrics.heightPixels)
                        if (bitmap == null) AdError(AdErrorCode.NETWORK, "the ad image could not be loaded") else null
                    }
                    fill.format == "video" && fill.video != null -> null
                    else -> AdError(AdErrorCode.BAD_UNIT, "this unit's format cannot show full screen")
                }
            }) { result ->
                when (result) {
                    is LoadResult.Failed -> listener.onFailed(result.error)
                    is LoadResult.Loaded -> listener.onLoaded(InterstitialAd(core, result.fill, bitmap, result.loadedAtMs, listener))
                }
            }
        }
    }
}
