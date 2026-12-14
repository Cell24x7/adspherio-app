package com.adspherio.sdk

import android.app.Activity
import android.os.SystemClock
import android.view.View
import com.adspherio.sdk.ViewTests.idle
import com.adspherio.sdk.internal.view.ViewabilityTracker
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner

/** The 1 s and 2 s rules on a real view, broken by scrolling and by the background (plan 15 R12, K7). */
@RunWith(RobolectricTestRunner::class)
class ViewabilityTrackerTest {
    private lateinit var view: View
    private var percent = 100.0
    private var foreground = true
    private var playing = true
    private var firedAt = -1L
    private var start = 0L

    @Before
    fun setUp() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        view = View(activity)
        activity.setContentView(view)
        idle()
    }

    private fun track(requiredMs: Long) {
        start = SystemClock.elapsedRealtime()
        ViewabilityTracker(
            view = view,
            requiredMs = requiredMs,
            minPercent = 50,
            counts = { playing },
            percent = { percent },
            foreground = { foreground },
        ) { firedAt = SystemClock.elapsedRealtime() - start }.start()
    }

    @Test
    fun bannerAfterOneSecond() {
        track(1_000)
        idle(950)
        assertEquals(-1L, firedAt)
        idle(100)
        assertTrue("fired at $firedAt", firedAt in 1_000..1_100)
    }

    @Test
    fun exactly50PercentCounts() {
        percent = 50.0
        track(1_000)
        idle(1_100)
        assertTrue(firedAt >= 1_000)
    }

    @Test
    fun scrollingAwayStartsAgain() {
        track(1_000)
        idle(800)
        percent = 20.0
        idle(200)
        percent = 100.0
        idle(950)
        assertEquals(-1L, firedAt)
        idle(200)
        assertTrue("fired at $firedAt", firedAt in 2_000..2_200)
    }

    @Test
    fun theBackgroundStartsAgain() {
        track(1_000)
        idle(500)
        foreground = false
        idle(300)
        foreground = true
        idle(900)
        assertEquals(-1L, firedAt)
        idle(300)
        assertTrue("fired at $firedAt", firedAt in 1_800..2_000)
    }

    @Test
    fun videoNeedsTwoSecondsOfPlay() {
        playing = false
        track(2_000)
        idle(1_000)
        playing = true
        idle(1_500)
        assertEquals(-1L, firedAt)
        idle(700)
        assertTrue("fired at $firedAt", firedAt in 3_000..3_200)
    }

    @Test
    fun detachedViewsAreNotMeasured() {
        track(1_000)
        idle(500)
        (view.parent as android.view.ViewGroup).removeView(view)
        idle(2_000)
        assertEquals(-1L, firedAt)
    }
}
