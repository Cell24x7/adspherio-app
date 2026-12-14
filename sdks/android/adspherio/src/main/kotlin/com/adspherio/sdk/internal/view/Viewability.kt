package com.adspherio.sdk.internal.view

import android.graphics.Rect
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewTreeObserver
import com.adspherio.sdk.internal.AppState
import com.adspherio.sdk.internal.Clock

/**
 * The viewability rule (plan 15 R12), as `viewableAtMs` in the contract and
 * `vectors/viewability.json`: viewable at the first sample `t` with `t - start >= requiredMs`,
 * where `start` is the first sample of an unbroken run of foreground samples with at least
 * `minPercent` visible.
 */
internal class ViewabilityRule(private val requiredMs: Long, private val minPercent: Int) {
    private var start: Long = -1L

    var firedAtMs: Long = -1L
        private set

    /** Adds a sample; true when this sample makes the ad viewable (once). */
    fun sample(tMs: Long, visiblePercent: Double, foreground: Boolean): Boolean {
        if (firedAtMs >= 0) return false
        if (!foreground || visiblePercent < minPercent) {
            start = -1L
            return false
        }
        if (start < 0) start = tMs
        if (tMs - start >= requiredMs) {
            firedAtMs = tMs
            return true
        }
        return false
    }

    fun reset() {
        start = -1L
    }
}

/** How much of a view is on screen (plan 15 K7, F6). */
internal object Visibility {
    /** Window focus; replaced in tests (Robolectric windows have no focus). */
    @Volatile
    var focusCheck: (View) -> Boolean = { it.hasWindowFocus() }

    /** Percent of the view's pixels on screen: 0 when hidden, transparent or out of focus. */
    fun percent(view: View): Double {
        if (!view.isAttachedToWindow || !view.isShown) return 0.0
        val width = view.width
        val height = view.height
        if (width <= 0 || height <= 0) return 0.0
        if (effectiveAlpha(view) <= 0.01f) return 0.0
        if (!focusCheck(view)) return 0.0
        val rect = Rect()
        if (!view.getGlobalVisibleRect(rect)) return 0.0
        val root = view.rootView
        val screen = Rect()
        if (root != null && root.getGlobalVisibleRect(screen) && !rect.intersect(screen)) return 0.0
        val visible = rect.width().toLong() * rect.height().toLong()
        return (visible * 100.0 / (width.toLong() * height.toLong())).coerceIn(0.0, 100.0)
    }

    fun effectiveAlpha(view: View): Float {
        var alpha = view.alpha
        var parent = view.parent
        while (parent is View) {
            alpha *= parent.alpha
            parent = parent.parent
        }
        return alpha
    }
}

/**
 * Measures one ad view (plan 15 K7): a 100 ms tick plus scroll and layout listeners while
 * attached; it stops when detached (the run starts again) and after the ad became viewable.
 * [counts] adds rules of the format (native: the label is visible; banners: the view is at least
 * 90% of the creative, F6). Main thread only.
 */
internal class ViewabilityTracker(
    private val view: View,
    requiredMs: Long,
    minPercent: Int,
    private val clock: Clock = Clock.System,
    private val counts: () -> Boolean = { true },
    private val percent: (View) -> Double = Visibility::percent,
    private val foreground: () -> Boolean = { AppState.isForeground },
    private val onViewable: () -> Unit,
) : View.OnAttachStateChangeListener, ViewTreeObserver.OnScrollChangedListener, ViewTreeObserver.OnGlobalLayoutListener {
    private val rule = ViewabilityRule(requiredMs, minPercent)
    private val handler = Handler(Looper.getMainLooper())
    private var started = false
    private var running = false
    private var observer: ViewTreeObserver? = null

    var isViewable: Boolean = false
        private set

    private val tick = object : Runnable {
        override fun run() {
            sample()
            if (running) handler.postDelayed(this, TICK_MS)
        }
    }

    fun start() {
        if (started || isViewable) return
        started = true
        view.addOnAttachStateChangeListener(this)
        if (view.isAttachedToWindow) attach()
    }

    fun stop() {
        detach()
        if (started) view.removeOnAttachStateChangeListener(this)
        started = false
    }

    override fun onViewAttachedToWindow(v: View) = attach()

    override fun onViewDetachedFromWindow(v: View) = detach()

    override fun onScrollChanged() = sample()

    override fun onGlobalLayout() = sample()

    private fun attach() {
        if (running || isViewable) return
        running = true
        observer = view.viewTreeObserver.also {
            it.addOnScrollChangedListener(this)
            it.addOnGlobalLayoutListener(this)
        }
        handler.post(tick)
    }

    private fun detach() {
        if (!running) return
        running = false
        handler.removeCallbacks(tick)
        observer?.takeIf { it.isAlive }?.let {
            it.removeOnScrollChangedListener(this)
            it.removeOnGlobalLayoutListener(this)
        }
        observer = null
        rule.reset()
    }

    fun sample() {
        if (!running || isViewable) return
        val visible = if (counts()) percent(view) else 0.0
        if (rule.sample(clock.elapsedMs(), visible, foreground())) {
            isViewable = true
            stop()
            onViewable()
        }
    }

    companion object {
        const val TICK_MS = 100L
    }
}
