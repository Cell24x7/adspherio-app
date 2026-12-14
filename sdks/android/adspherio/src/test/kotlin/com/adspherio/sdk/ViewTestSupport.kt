package com.adspherio.sdk

import android.app.Application
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import androidx.test.core.app.ApplicationProvider
import com.adspherio.sdk.internal.Clock
import com.adspherio.sdk.internal.Core
import com.adspherio.sdk.internal.net.AdAnswer
import com.adspherio.sdk.internal.net.AnswerParser
import java.time.Duration
import org.robolectric.Shadows.shadowOf

internal object ViewTests {
    val app: Application get() = ApplicationProvider.getApplicationContext()

    /** A core that sends nothing; [events] collects the queued event types. */
    fun core(events: MutableList<String> = ArrayList(), clock: Clock = Clock.System): Core =
        Core(app, "Ab3dEf6hIj9k", "testkeytestkeytestkeytestkeytestkeytestkey", AdspherioConfig(), "https://ads.adspherio.com", FakeTransport(), clock).also { // gitleaks:allow -- fake test key
            it.eventObserver = { _, type, _ -> synchronized(events) { events += type } }
        }

    fun fill(name: String): AdAnswer.Fill {
        val json = Vectors.obj("vectors/responses.json").getJSONObject(name)
        return AnswerParser.ad(json.toString()) as AdAnswer.Fill
    }

    fun idle(ms: Long) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))

    fun idle() = shadowOf(Looper.getMainLooper()).idle()

    fun find(root: View, description: String): View? {
        if (root.contentDescription == description) return root
        if (root is ViewGroup) for (index in 0 until root.childCount) find(root.getChildAt(index), description)?.let { return it }
        return null
    }
}
