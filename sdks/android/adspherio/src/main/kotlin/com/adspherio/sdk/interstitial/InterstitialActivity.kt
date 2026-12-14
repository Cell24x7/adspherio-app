package com.adspherio.sdk.interstitial

import android.app.Activity
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import com.adspherio.sdk.internal.AdSession
import com.adspherio.sdk.internal.InterstitialPolicy
import com.adspherio.sdk.internal.dp
import com.adspherio.sdk.internal.video.VideoController
import com.adspherio.sdk.internal.view.TapDetector
import com.adspherio.sdk.internal.view.ViewabilityTracker

/**
 * The full-screen activity of [InterstitialAd] (plan 15 K4, R13), declared in the SDK's manifest.
 * Used by the SDK only. The close button shows after 2 s for images and at the skip time (at most
 * 15 s) for video; back works once it shows.
 */
public class InterstitialActivity : Activity() {
    private var ad: InterstitialAd? = null
    private var session: AdSession? = null
    private var tracker: ViewabilityTracker? = null
    private var video: VideoController? = null
    private var closable = false
    private var closed = false
    private var backCallback: Any? = null
    private lateinit var closeButton: View

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val loaded = InterstitialAd.Registry.ads.remove(intent.getIntExtra(EXTRA_ID, -1))
        if (loaded == null || savedInstanceState != null) {
            // Recreated after the process died: the ad is gone.
            finish()
            return
        }
        ad = loaded
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        // Keeps the label and the close button clear of display cutouts and system bars.
        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            fitsSystemWindows = true
        }
        val fill = loaded.fill
        val listener = loaded.listener
        val adSession = AdSession(loaded.core, fill.token, fill.clickUrl) { listener?.onClicked() }
        session = adSession
        val isVideo = fill.format == "video"
        if (isVideo) {
            val frame = FrameLayout(this)
            root.addView(frame, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
            video = VideoController(
                context = this,
                core = loaded.core,
                container = frame,
                video = fill.video!!,
                rules = fill.rules,
                session = adSession,
                onRendered = { listener?.onShown() },
                onComplete = { showClose() },
                onError = { error ->
                    listener?.onFailed(error)
                    close()
                },
            ).also { it.start() }
        } else {
            val image = ImageView(this).apply {
                scaleType = ImageView.ScaleType.FIT_CENTER
                setImageBitmap(loaded.bitmap)
                contentDescription = fill.banner?.alt?.ifEmpty { null } ?: "Advertisement"
            }
            root.addView(image, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
            TapDetector { adSession.click(this) }.attach(image)
            root.addView(VideoController.label(this), FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.START).apply {
                setMargins(dp(10), dp(10), 0, 0)
            })
            tracker = ViewabilityTracker(image, fill.rules.viewableMs, fill.rules.minVisiblePercent) { adSession.send("viewable") }
            image.post {
                adSession.send("rendered")
                tracker?.start()
                listener?.onShown()
            }
        }
        closeButton = VideoController.pill(this, "✕").apply {
            contentDescription = "Close ad"
            visibility = View.INVISIBLE
            setOnClickListener { if (closable) close() }
        }
        root.addView(closeButton, FrameLayout.LayoutParams(dp(40), dp(40), Gravity.TOP or Gravity.END).apply {
            setMargins(0, dp(10), dp(10), 0)
        })
        setContentView(root)
        val closeAfter = InterstitialPolicy.closeAfterMs(fill.interstitial?.closeAfterMs, isVideo)
        root.postDelayed({ showClose() }, closeAfter)
        if (Build.VERSION.SDK_INT >= 33) registerBack()
    }

    private fun showClose() {
        if (closed || closable) return
        closable = true
        closeButton.visibility = View.VISIBLE
    }

    private fun registerBack() {
        if (Build.VERSION.SDK_INT < 33) return
        val callback = OnBackInvokedCallback { if (closable) close() }
        onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback)
        backCallback = callback
    }

    @Deprecated("Back before API 33")
    @Suppress("DEPRECATION")
    override fun onBackPressed() {
        if (closable) close()
    }

    private fun close() {
        if (closed) return
        closed = true
        video?.skipped()
        session?.send("ad_close")
        finishAndNotify()
    }

    private fun finishAndNotify() {
        tracker?.stop()
        video?.release()
        ad?.listener?.onClosed()
        ad = null
        finish()
        @Suppress("DEPRECATION")
        overridePendingTransition(0, 0)
    }

    override fun onDestroy() {
        if (Build.VERSION.SDK_INT >= 33) {
            (backCallback as? OnBackInvokedCallback)?.let { onBackInvokedDispatcher.unregisterOnBackInvokedCallback(it) }
        }
        if (!closed && ad != null) {
            closed = true
            finishAndNotify()
        }
        tracker?.stop()
        video?.release()
        super.onDestroy()
    }

    internal companion object {
        const val EXTRA_ID = "com.adspherio.sdk.interstitial.id"
    }
}
