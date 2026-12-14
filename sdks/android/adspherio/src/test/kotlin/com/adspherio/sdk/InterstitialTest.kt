package com.adspherio.sdk

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.View
import com.adspherio.sdk.ViewTests.idle
import com.adspherio.sdk.interstitial.InterstitialActivity
import com.adspherio.sdk.interstitial.InterstitialAd
import com.adspherio.sdk.interstitial.InterstitialAdListener
import com.adspherio.sdk.internal.AppState
import com.adspherio.sdk.internal.InterstitialPolicy
import com.adspherio.sdk.internal.view.Visibility
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner

/** Interstitial rules (plan 15 R13): too soon, launch rule, background, expiry and close timing. */
@RunWith(RobolectricTestRunner::class)
class InterstitialTest {
    private val events = ArrayList<String>()
    private val failures = ArrayList<AdErrorCode>()
    private var closed = 0
    private var shown = 0
    private val listener = object : InterstitialAdListener {
        override fun onFailed(error: AdError) {
            failures += error.code
        }

        override fun onShown() {
            shown++
        }

        override fun onClosed() {
            closed++
        }
    }

    @Before
    fun setUp() {
        Visibility.focusCheck = { true }
        AppState.lastInterstitialAtMs = -1L
    }

    @After
    fun tearDown() {
        Visibility.focusCheck = { it.hasWindowFocus() }
        AppState.lastInterstitialAtMs = -1L
    }

    @Test
    fun policy() {
        val now = 1_000_000L
        fun check(loadedAt: Long = now - 1_000, foreground: Boolean = true, openedAt: Long = now - 60_000, last: Long = -1L, interval: Int = 60) =
            InterstitialPolicy.check(now, loadedAt, 3_300, foreground, openedAt, last, interval)
        assertNull(check())
        assertEquals(AdErrorCode.TOO_SOON, check(last = now - 59_000))
        assertNull(check(last = now - 60_000))
        assertEquals(AdErrorCode.TOO_SOON, check(openedAt = now - 9_999))
        assertNull(check(openedAt = now - 10_000))
        assertEquals(AdErrorCode.APP_NOT_FOREGROUND, check(foreground = false))
        assertEquals(AdErrorCode.EXPIRED, check(loadedAt = now - 3_300_001))
        assertNull(check(loadedAt = now - 3_300_000))
    }

    @Test
    fun closeTiming() {
        assertEquals(2_000L, InterstitialPolicy.closeAfterMs(2_000, video = false))
        assertEquals(5_000L, InterstitialPolicy.closeAfterMs(5_000, video = true))
        assertEquals(15_000L, InterstitialPolicy.closeAfterMs(30_000, video = true))
        assertEquals(15_000L, InterstitialPolicy.closeAfterMs(null, video = true))
        assertEquals(2_000L, InterstitialPolicy.closeAfterMs(null, video = false))
    }

    private fun ad(loadedAt: Long = SystemClock.elapsedRealtime()) =
        InterstitialAd(ViewTests.core(events), ViewTests.fill("interstitialImage"), Bitmap.createBitmap(320, 480, Bitmap.Config.ARGB_8888), loadedAt, listener)

    @Test
    fun showRefusesTooSoonAfterLaunchAndAfterTheLastOne() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        // Robolectric's clock starts near zero: move it past the times used below.
        idle(120_000)
        val now = SystemClock.elapsedRealtime()
        AppState.setForegroundForTest(true, openedAt = now - 5_000)
        assertFalse(ad().show(activity))
        assertEquals(listOf(AdErrorCode.TOO_SOON), failures)

        AppState.setForegroundForTest(true, openedAt = now - 60_000)
        AppState.lastInterstitialAtMs = now - 30_000
        assertFalse(ad().show(activity))
        assertEquals(AdErrorCode.TOO_SOON, failures.last())

        AppState.setForegroundForTest(false, openedAt = now - 60_000)
        AppState.lastInterstitialAtMs = -1L
        assertFalse(ad().show(activity))
        assertEquals(AdErrorCode.APP_NOT_FOREGROUND, failures.last())

        AppState.setForegroundForTest(true, openedAt = now - 60_000)
        val first = ad()
        assertTrue(first.show(activity))
        assertEquals(now, AppState.lastInterstitialAtMs)
        // Shown once only.
        assertFalse(first.show(activity))
        assertEquals(AdErrorCode.INTERNAL, failures.last())
        // The interval (60 s in the vector) counts from that show.
        assertFalse(ad().show(activity))
        assertEquals(AdErrorCode.TOO_SOON, failures.last())
    }

    @Test
    fun expiredAdsDoNotShow() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        AppState.setForegroundForTest(true, openedAt = SystemClock.elapsedRealtime() - 60_000)
        val old = ad(loadedAt = SystemClock.elapsedRealtime() - 3_300_001)
        assertTrue(old.isExpired)
        assertFalse(old.show(activity))
        assertEquals(AdErrorCode.EXPIRED, failures.last())
    }

    @Test
    fun theCloseButtonShowsAfterTwoSecondsAndBackWaitsForIt() {
        AppState.setForegroundForTest(true, openedAt = 0L)
        val loaded = ad()
        InterstitialAd.Registry.ads[loaded.id] = loaded
        val intent = Intent(ViewTests.app, InterstitialActivity::class.java).putExtra("com.adspherio.sdk.interstitial.id", loaded.id)
        val controller = Robolectric.buildActivity(InterstitialActivity::class.java, intent).setup()
        val activity = controller.get()
        idle()
        val close = ViewTests.find(activity.window.decorView, "Close ad")!!
        assertEquals(View.INVISIBLE, close.visibility)
        assertTrue(events.contains("rendered"))
        assertEquals(1, shown)
        @Suppress("DEPRECATION")
        activity.onBackPressed()
        assertFalse(activity.isFinishing)
        idle(1_900)
        assertEquals(View.INVISIBLE, close.visibility)
        idle(150)
        assertEquals(View.VISIBLE, close.visibility)
        @Suppress("DEPRECATION")
        activity.onBackPressed()
        assertTrue(activity.isFinishing)
        assertTrue(events.contains("ad_close"))
        assertEquals(1, closed)
    }
}
