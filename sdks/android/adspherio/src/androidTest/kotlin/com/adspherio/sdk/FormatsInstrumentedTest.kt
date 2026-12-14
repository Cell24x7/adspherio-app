package com.adspherio.sdk

import android.os.SystemClock
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.adspherio.sdk.banner.AdSize
import com.adspherio.sdk.banner.BannerView
import com.adspherio.sdk.interstitial.InterstitialAd
import com.adspherio.sdk.interstitial.InterstitialAdListener
import com.adspherio.sdk.nativead.AdLabelView
import com.adspherio.sdk.nativead.NativeAd
import com.adspherio.sdk.nativead.NativeAdLoadListener
import com.adspherio.sdk.nativead.NativeAdLoader
import com.adspherio.sdk.nativead.NativeAdView
import com.adspherio.sdk.video.VideoAdView
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.AfterClass
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.BeforeClass
import org.junit.Test
import org.junit.runner.RunWith

/** Every format on a device against a mock server replaying the contract vectors (plan 15 K12). */
@RunWith(AndroidJUnit4::class)
class FormatsInstrumentedTest {
    companion object {
        private const val KEY = "instrumented-test-key-not-a-secret-000001" // gitleaks:allow -- fake key for the mock server
        private lateinit var server: MockAdServer

        @JvmStatic
        @BeforeClass
        fun start() {
            val instrumentation = InstrumentationRegistry.getInstrumentation()
            val vectors = instrumentation.context.assets.open("responses.json").bufferedReader().use { it.readText() }
            server = MockAdServer(JSONObject(vectors), KEY).start()
            instrumentation.runOnMainSync {
                Adspherio.initialize(instrumentation.targetContext, "Ab3dEf6hIj9k", KEY, AdspherioConfig(serverUrl = server.url, logLevel = LogLevel.DEBUG))
            }
        }

        @JvmStatic
        @AfterClass
        fun stop() = server.stop()
    }

    private fun waitFor(timeoutMs: Long, condition: () -> Boolean): Boolean {
        val end = SystemClock.elapsedRealtime() + timeoutMs
        while (SystemClock.elapsedRealtime() < end) {
            if (condition()) return true
            Thread.sleep(100)
        }
        return condition()
    }

    @Test
    fun bannerLoadsRendersAndBecomesViewable() {
        ActivityScenario.launch(HostActivity::class.java).use { scenario ->
            val loaded = CountDownLatch(1)
            val shown = CountDownLatch(1)
            scenario.onActivity { activity ->
                val banner = BannerView(activity, "UnitBanner01", AdSize.BANNER_320x50)
                banner.listener = object : AdListener {
                    override fun onLoaded() = loaded.countDown()
                    override fun onShown() = shown.countDown()
                }
                activity.column.addView(banner, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
                banner.load()
            }
            assertTrue(loaded.await(15, TimeUnit.SECONDS))
            assertTrue(shown.await(5, TimeUnit.SECONDS))
            assertTrue(server.events.toString(), waitFor(10_000) { server.events.contains("viewable") })
            assertTrue(server.events.contains("rendered"))
            assertEquals(emptyList<String>(), server.badSignatures)
        }
    }

    @Test
    fun nativeAdsShowWithTheirLabel() {
        ActivityScenario.launch(HostActivity::class.java).use { scenario ->
            val loaded = CountDownLatch(1)
            scenario.onActivity { activity ->
                NativeAdLoader(activity, "UnitNative01").load(2, object : NativeAdLoadListener {
                    override fun onLoaded(ads: List<NativeAd>) {
                        val first = ads.first()
                        val view = NativeAdView(activity)
                        val column = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
                        val headline = TextView(activity)
                        val label = AdLabelView(activity)
                        column.addView(headline)
                        column.addView(label)
                        view.addView(column)
                        view.headlineView = headline
                        view.adLabelView = label
                        activity.column.addView(view)
                        view.setNativeAd(first)
                        adsHolder = ads
                        loaded.countDown()
                    }
                })
            }
            assertTrue(loaded.await(15, TimeUnit.SECONDS))
            val ads = adsHolder
            assertEquals(2, ads.size)
            assertEquals("Sponsored", ads.first().label)
            assertTrue(waitFor(10_000) { server.events.count { it == "viewable" } >= 1 })
        }
    }

    private var adsHolder: List<NativeAd> = emptyList()

    @Test
    fun interstitialFollowsTheLaunchRuleThenShowsAndCloses() {
        ActivityScenario.launch(HostActivity::class.java).use { scenario ->
            val loaded = CountDownLatch(1)
            val closed = CountDownLatch(1)
            val failures = ArrayList<AdErrorCode>()
            val listener = object : InterstitialAdListener {
                override fun onLoaded(ad: InterstitialAd) {
                    adHolder = ad
                    loaded.countDown()
                }
                override fun onFailed(error: AdError) {
                    failures += error.code
                }
                override fun onClosed() = closed.countDown()
            }
            scenario.onActivity { InterstitialAd.load(it, "UnitInterstitial1", listener) }
            assertTrue(loaded.await(15, TimeUnit.SECONDS))
            val ad = adHolder
            // The app opened less than 10 seconds ago in most runs: show() may refuse with too_soon.
            Thread.sleep(10_500)
            var shown = false
            scenario.onActivity { shown = ad!!.show(it) }
            assertTrue(failures.toString(), shown)
            assertTrue(waitFor(5_000) { server.events.contains("rendered") })
            // The close button shows after 2 s; back closes it then.
            Thread.sleep(2_500)
            InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK)
            assertTrue(closed.await(5, TimeUnit.SECONDS))
            assertTrue(waitFor(5_000) { server.events.contains("ad_close") })
        }
    }

    private var adHolder: InterstitialAd? = null

    @Test
    fun videoLoads() {
        ActivityScenario.launch(HostActivity::class.java).use { scenario ->
            val loaded = CountDownLatch(1)
            scenario.onActivity { activity ->
                val video = VideoAdView(activity, "UnitVideo001")
                video.listener = object : AdListener {
                    override fun onLoaded() = loaded.countDown()
                }
                activity.column.addView(video, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
                video.load()
            }
            assertTrue(loaded.await(15, TimeUnit.SECONDS))
        }
    }

    @Test
    fun noFillIsReported() {
        ActivityScenario.launch(HostActivity::class.java).use { scenario ->
            val failed = CountDownLatch(1)
            var code: AdErrorCode? = null
            scenario.onActivity { activity ->
                val banner = BannerView(activity, "UnitNoFill01", AdSize.BANNER_320x50)
                banner.listener = object : AdListener {
                    override fun onFailed(error: AdError) {
                        code = error.code
                        failed.countDown()
                    }
                }
                banner.load()
            }
            assertTrue(failed.await(15, TimeUnit.SECONDS))
            assertEquals(AdErrorCode.NO_FILL, code)
        }
    }
}
