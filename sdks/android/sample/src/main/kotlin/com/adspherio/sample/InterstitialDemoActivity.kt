package com.adspherio.sample

import android.app.Activity
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import com.adspherio.sdk.AdError
import com.adspherio.sdk.AdErrorCode
import com.adspherio.sdk.interstitial.InterstitialAd
import com.adspherio.sdk.interstitial.InterstitialAdListener

/**
 * Loads an image or video interstitial and shows it with the button (or at once with the extra
 * `autoShow`, after the 10-second launch rule).
 */
class InterstitialDemoActivity : Activity() {
    private var ad: InterstitialAd? = null
    private val handler = Handler(Looper.getMainLooper())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val video = intent.getStringExtra(EXTRA_KIND) == "video"
        val unit = if (video) BuildConfig.UNIT_INTERSTITIAL_VIDEO else BuildConfig.UNIT_INTERSTITIAL
        val autoShow = intent.getBooleanExtra(EXTRA_AUTO_SHOW, false)
        val (_, column) = column()
        text(column, "Interstitial ${if (video) "(video)" else "(image)"} ($unit)", 18f)
        text(column, "Show it at a natural break. It cannot show within 10 seconds of the app opening, or sooner than the unit's interval after the last one.")
        val status = text(column, "Status:")
        val listener = StatusListener(status, "interstitial")
        val callbacks = object : InterstitialAdListener {
            override fun onLoaded(ad: InterstitialAd) {
                this@InterstitialDemoActivity.ad = ad
                listener.log("loaded")
                if (autoShow) show(listener)
            }

            override fun onFailed(error: AdError) {
                listener.onFailed(error)
                if (autoShow && error.code == AdErrorCode.TOO_SOON) handler.postDelayed({ show(listener) }, 2_000)
            }

            override fun onShown() = listener.onShown()
            override fun onClicked() = listener.onClicked()
            override fun onClosed() = listener.onClosed()
        }
        button(column, "Load") { InterstitialAd.load(this, unit, callbacks) }
        button(column, "Show") { show(listener) }
        InterstitialAd.load(this, unit, callbacks)
    }

    private fun show(listener: StatusListener) {
        val loaded = ad ?: return listener.log("nothing loaded")
        if (loaded.show(this)) ad = null
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    companion object {
        const val EXTRA_KIND = "kind"
        const val EXTRA_AUTO_SHOW = "autoShow"
    }
}
