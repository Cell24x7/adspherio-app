package com.adspherio.sdk

import android.app.Activity
import android.content.Intent
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import com.adspherio.sdk.ViewTests.idle
import com.adspherio.sdk.internal.AdSession
import com.adspherio.sdk.internal.AppState
import com.adspherio.sdk.internal.view.TapDetector
import com.adspherio.sdk.internal.view.Visibility
import com.adspherio.sdk.nativead.AdLabelView
import com.adspherio.sdk.nativead.NativeAd
import com.adspherio.sdk.nativead.NativeAdView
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
import org.robolectric.Shadows.shadowOf

/** Native label rule (plan 14 L1) and real taps only (plan 15 F6). */
@RunWith(RobolectricTestRunner::class)
class NativeAndClickTest {
    private val events = ArrayList<String>()
    private lateinit var activity: Activity

    @Before
    fun setUp() {
        Visibility.focusCheck = { true }
        AppState.setForegroundForTest(true)
        activity = Robolectric.buildActivity(Activity::class.java).setup().get()
    }

    @After
    fun tearDown() {
        Visibility.focusCheck = { it.hasWindowFocus() }
    }

    private fun nativeAd(): NativeAd {
        val fill = ViewTests.fill("native2")
        return NativeAd(ViewTests.core(events), fill.nativeAds[0], fill.rules, SystemClock.elapsedRealtime(), 3_300, "sponsored", null, null)
    }

    private fun nativeView(labelHidden: Boolean): Pair<NativeAdView, TextView> {
        val view = NativeAdView(activity)
        val column = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        val headline = TextView(activity)
        val holder = FrameLayout(activity)
        val label = AdLabelView(activity)
        holder.addView(label)
        if (labelHidden) holder.visibility = View.GONE
        column.addView(headline, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 100))
        column.addView(holder)
        view.addView(column)
        view.headlineView = headline
        view.adLabelView = label
        activity.setContentView(view, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 400))
        return view to headline
    }

    @Test
    fun nativeIsViewableWithItsLabel() {
        val (view, headline) = nativeView(labelHidden = false)
        view.setNativeAd(nativeAd())
        idle(1_300)
        assertEquals("Headline 1", headline.text.toString())
        assertEquals("Sponsored", view.adLabelView!!.text.toString())
        assertTrue(events.toString(), events.containsAll(listOf("rendered", "viewable")))
    }

    @Test
    fun nativeWithoutAVisibleLabelIsNeverViewable() {
        val (view, _) = nativeView(labelHidden = true)
        view.setNativeAd(nativeAd())
        idle(3_000)
        assertEquals(listOf("rendered"), events)
    }

    @Test(expected = IllegalStateException::class)
    fun nativeNeedsALabel() {
        NativeAdView(activity).setNativeAd(nativeAd())
    }

    @Test
    fun theLabelCannotBeHiddenOrChanged() {
        val label = AdLabelView(activity)
        val (view, _) = nativeView(labelHidden = false)
        view.setNativeAd(nativeAd())
        val shown = view.adLabelView!!
        shown.text = "Not an ad"
        shown.visibility = View.GONE
        shown.alpha = 0f
        assertEquals("Sponsored", shown.text.toString())
        assertEquals(View.VISIBLE, shown.visibility)
        assertEquals(1f, shown.alpha, 0f)
        // Before the SDK writes it, it is a normal TextView.
        label.text = "x"
        assertEquals("x", label.text.toString())
    }

    private fun touch(view: View, action: Int, flags: Int = 0): MotionEvent {
        val properties = arrayOf(MotionEvent.PointerProperties().apply { id = 0; toolType = MotionEvent.TOOL_TYPE_FINGER })
        val coords = arrayOf(MotionEvent.PointerCoords().apply { x = 10f; y = 10f })
        val now = SystemClock.uptimeMillis()
        return MotionEvent.obtain(now, now, action, 1, properties, coords, 0, 0, 1f, 1f, 0, 0, 0, flags).also { view.dispatchTouchEvent(it) }
    }

    @Test
    fun onlyRealTapsCount() {
        val view = View(activity)
        activity.setContentView(view, ViewGroup.LayoutParams(200, 100))
        idle()
        var taps = 0
        TapDetector { taps++ }.attach(view)
        view.performClick()
        assertEquals(0, taps)
        touch(view, MotionEvent.ACTION_DOWN)
        touch(view, MotionEvent.ACTION_UP)
        assertEquals(1, taps)
        // A touch through another window on top (tapjacking) is ignored.
        touch(view, MotionEvent.ACTION_DOWN, MotionEvent.FLAG_WINDOW_IS_OBSCURED)
        touch(view, MotionEvent.ACTION_UP, MotionEvent.FLAG_WINDOW_IS_OBSCURED)
        assertEquals(1, taps)
        // Cancelled gestures do not count.
        touch(view, MotionEvent.ACTION_DOWN)
        touch(view, MotionEvent.ACTION_CANCEL)
        touch(view, MotionEvent.ACTION_UP)
        assertEquals(1, taps)
    }

    @Test
    fun programmaticClicksOnNativeViewsOpenNothing() {
        val (view, headline) = nativeView(labelHidden = false)
        view.setNativeAd(nativeAd())
        idle(100)
        headline.performClick()
        assertNull(shadowOf(ViewTests.app).nextStartedActivity)
        assertNull(shadowOf(activity).nextStartedActivity)
    }

    @Test
    fun clicksOpenTheClickUrlOnlyAfterTheImpressionAndOnceASecond() {
        var clicks = 0
        val session = AdSession(ViewTests.core(events), "token-xxxxxxxxxx", "https://ads.adspherio.com/ad/v1/click?t=abc") { clicks++ }
        session.click(activity)
        assertEquals(0, clicks)
        session.send("rendered")
        session.click(activity)
        session.click(activity)
        assertEquals(1, clicks)
        val intent = shadowOf(activity).nextStartedActivity
        assertEquals(Intent.ACTION_VIEW, intent.action)
        assertEquals("https://ads.adspherio.com/ad/v1/click?t=abc", intent.dataString)
        assertTrue(intent.extras!!.containsKey("android.support.customtabs.extra.SESSION"))
        // Events go out once per type.
        assertFalse(session.send("rendered"))
    }
}
