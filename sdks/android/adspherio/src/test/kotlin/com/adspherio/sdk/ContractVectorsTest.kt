package com.adspherio.sdk

import com.adspherio.sdk.internal.SdkInfo
import com.adspherio.sdk.internal.device.LocationRounding
import com.adspherio.sdk.internal.net.AdAnswer
import com.adspherio.sdk.internal.net.AnswerParser
import com.adspherio.sdk.internal.net.AppIdentity
import com.adspherio.sdk.internal.net.Bodies
import com.adspherio.sdk.internal.net.Contract
import com.adspherio.sdk.internal.net.DeviceLocation
import com.adspherio.sdk.internal.net.DeviceSnapshot
import com.adspherio.sdk.internal.net.RequestValidator
import com.adspherio.sdk.internal.net.Signer
import com.adspherio.sdk.internal.net.UserAgent
import com.adspherio.sdk.internal.view.ViewabilityRule
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** Every vector in sdks/contract/v1/vectors (plan 15 C3, Batch 2 step 6). */
@RunWith(RobolectricTestRunner::class)
class ContractVectorsTest {
    @Test
    fun signatures() {
        val file = Vectors.obj("vectors/signatures.json")
        assertEquals(Contract.HEADER_APP, file.getJSONObject("headers").getString("app"))
        assertEquals(Contract.HEADER_TS, file.getJSONObject("headers").getString("timestamp"))
        assertEquals(Contract.HEADER_SIG, file.getJSONObject("headers").getString("signature"))
        val cases = file.getJSONArray("cases")
        assertTrue(cases.length() >= 4)
        for (index in 0 until cases.length()) {
            val case = cases.getJSONObject(index)
            val body = case.getString("body").toByteArray(Charsets.UTF_8)
            val name = case.getString("name")
            assertEquals(name, case.getString("bodySha256"), Signer.sha256Hex(body))
            assertEquals(name, case.getString("signingString"), Signer.signingString(case.getString("timestampMs"), case.getString("method"), case.getString("path"), Signer.sha256Hex(body)))
            assertEquals(name, case.getString("signature"), Signer.sign(case.getString("key"), case.getString("timestampMs"), case.getString("method"), case.getString("path"), body))
        }
    }

    @Test
    fun userAgents() {
        val cases = Vectors.array("vectors/user-agent.json")
        var checked = 0
        for (index in 0 until cases.length()) {
            val case = cases.getJSONObject(index)
            if (case.getString("platform") != "android") continue
            checked++
            assertEquals(case.getString("userAgent"), UserAgent.android(case.getString("sdkVersion"), case.getString("osVersion"), case.getString("deviceType")))
        }
        assertEquals(2, checked)
    }

    @Test
    fun locationRounding() {
        val file = Vectors.obj("vectors/location-rounding.json")
        val cases = file.getJSONArray("cases")
        for (index in 0 until cases.length()) {
            val case = cases.getJSONObject(index)
            val input = case.getJSONObject("in")
            val output = case.getJSONObject("out")
            assertEquals(output.getDouble("lat"), LocationRounding.round(input.getDouble("lat"), file.getInt("decimals")), 0.0)
            assertEquals(output.getDouble("lng"), LocationRounding.round(input.getDouble("lng"), file.getInt("decimals")), 0.0)
        }
    }

    @Test
    fun viewability() {
        val cases = Vectors.obj("vectors/viewability.json").getJSONArray("cases")
        for (index in 0 until cases.length()) {
            val case = cases.getJSONObject(index)
            val rule = ViewabilityRule(case.getLong("requiredMs"), case.getInt("minPercent"))
            val samples = case.getJSONArray("samples")
            var firedAt: Long? = null
            for (sample in 0 until samples.length()) {
                val item = samples.getJSONObject(sample)
                val t = item.getLong("tMs")
                val fired = rule.sample(t, item.getDouble("visiblePercent"), item.getBoolean("foreground"))
                if (fired) {
                    assertNull("fires once", firedAt)
                    firedAt = t
                }
            }
            val expected = if (case.isNull("viewableAtMs")) null else case.getLong("viewableAtMs")
            assertEquals(case.getString("name"), expected, firedAt)
        }
    }

    @Test
    fun validRequestsPassAndTheBuilderMakesTheSameBody() {
        val file = Vectors.obj("vectors/requests.json")
        val valid = file.getJSONArray("valid")
        for (index in 0 until valid.length()) {
            val case = valid.getJSONObject(index)
            assertNull(case.getString("name"), RequestValidator.check(case.getJSONObject("body")))
        }
        // The banner vector, rebuilt by the SDK from the same inputs.
        val banner = valid.getJSONObject(0).getJSONObject("body")
        val built = Bodies.request(
            app = AppIdentity("Ab3dEf6hIj9k", "com.example.cricket", "4.2.0", "1.0.0"),
            unit = "Unit12345678",
            device = DeviceSnapshot("14", "phone", 411, 914, "portrait", listOf("en-IN", "hi-IN"), "wifi", emu = false, root = false),
            install = "3f1c2a7e-9b4d-4c1e-8f2a-6d5b4c3a2e1f",
            slot = 320 to 50,
        )
        assertTrue(built.toString(), jsonEquals(banner, JSONObject(built.toString())))
        // The native vector's optional parts (count, location, test).
        val native = valid.getJSONObject(1).getJSONObject("body")
        val withExtras = Bodies.request(
            app = AppIdentity("Ab3dEf6hIj9k", "com.example.cricket", "4.2.0", "1.0.0"),
            unit = "Unit12345678",
            device = DeviceSnapshot("18.2", "tablet", 411, 914, "landscape", listOf("en-IN", "hi-IN"), "wifi", emu = false, root = false),
            install = "3f1c2a7e-9b4d-4c1e-8f2a-6d5b4c3a2e1f",
            count = 2,
            loc = DeviceLocation(19.08, 72.88, 120),
            test = true,
        )
        withExtras.getJSONObject("sdk").put("platform", "ios")
        withExtras.getJSONObject("device").put("os", "ios")
        assertTrue(jsonEquals(native, JSONObject(withExtras.toString())))
    }

    @Test
    fun invalidRequestsAreRefused() {
        val invalid = Vectors.obj("vectors/requests.json").getJSONArray("invalid")
        assertTrue(invalid.length() >= 5)
        for (index in 0 until invalid.length()) {
            val case = invalid.getJSONObject(index)
            assertNotNull(case.getString("name"), RequestValidator.check(case.getJSONObject("body")))
        }
    }

    @Test
    fun responses() {
        val file = Vectors.obj("vectors/responses.json")
        val banner = AnswerParser.ad(file.getJSONObject("banner").toString()) as AdAnswer.Fill
        assertEquals("banner", banner.format)
        assertEquals(320, banner.banner!!.width)
        assertEquals(1000L, banner.rules.viewableMs)
        assertNull(banner.interstitial)
        assertEquals(3300, banner.expiresInSeconds)

        val image = AnswerParser.ad(file.getJSONObject("interstitialImage").toString()) as AdAnswer.Fill
        assertEquals(2000L, image.interstitial!!.closeAfterMs)
        assertEquals(480, image.banner!!.height)

        val video = AnswerParser.ad(file.getJSONObject("interstitialVideo").toString()) as AdAnswer.Fill
        assertEquals("video", video.format)
        assertEquals(5000L, video.interstitial!!.closeAfterMs)
        assertEquals("Shop now", video.video!!.ctaText)
        assertEquals(2000L, video.rules.viewableMs)

        val native = AnswerParser.ad(file.getJSONObject("native2").toString()) as AdAnswer.Fill
        assertEquals(2, native.nativeAds.size)
        assertNull(native.token)
        assertEquals("sponsored", native.nativeLabel)
        assertNull(native.nativeAds[0].squareUrl)
        assertFalse(native.nativeAds[0].token == native.nativeAds[1].token)

        val inline = AnswerParser.ad(file.getJSONObject("video").toString()) as AdAnswer.Fill
        assertNull(inline.video!!.posterUrl)
        assertFalse(inline.video!!.skippable)

        val noFill = AnswerParser.ad(file.getJSONObject("noFill").toString()) as AdAnswer.NoFill
        assertEquals(AdErrorCode.NO_FILL, Contract.errorFor(noFill.reason))
        val skew = file.getJSONObject("clockSkew").toString()
        assertEquals(1765000000000L, AnswerParser.clockSkewTime(skew))
    }

    @Test
    fun contractLists() {
        val contract = Vectors.obj("vectors/contract.json")
        assertEquals(Contract.VERSION, contract.getInt("contractVersion"))
        val adErrors = contract.getJSONArray("adErrors")
        assertEquals((0 until adErrors.length()).map { adErrors.getString(it) }, AdErrorCode.entries.map { it.value })
        val events = contract.getJSONArray("eventTypes")
        assertEquals((0 until events.length()).map { events.getString(it) }, Contract.EVENT_TYPES)
        val paths = contract.getJSONObject("paths")
        assertEquals(Contract.PATH_INIT, paths.getString("init"))
        assertEquals(Contract.PATH_REQUEST, paths.getString("request"))
        assertEquals(Contract.PATH_EVENTS, paths.getString("events"))
        assertEquals(Contract.PATH_CLICK, paths.getString("click"))
        val reasons = contract.getJSONArray("serverReasons")
        for (index in 0 until reasons.length()) {
            val reason = reasons.getString(index)
            val expected = when (reason) {
                "no_fill", "error" -> AdErrorCode.NO_FILL
                "unknown_unit", "not_app_unit" -> AdErrorCode.BAD_UNIT
                "site_not_approved" -> AdErrorCode.APP_NOT_APPROVED
                else -> AdErrorCode.INVALID_REQUEST
            }
            assertEquals(reason, expected, Contract.errorFor(reason))
        }
    }

    @Test
    fun sdkVersionMatchesTheBuild() {
        assertEquals(System.getProperty("adspherio.sdkVersion"), SdkInfo.VERSION)
        assertEquals(SdkInfo.VERSION, Adspherio.sdkVersion)
    }

    @Test
    fun initAnswer() {
        val ok = AnswerParser.init("""{"ok":true,"v":1,"serverTime":5,"locationEnabled":true,"testOnly":false,"eventsFlushSeconds":2,"refreshSeconds":3600,"minSdkWarning":"none"}""")
        assertTrue(ok.ok && ok.locationEnabled && !ok.testOnly)
        val failed = AnswerParser.init("""{"ok":false,"reason":"unknown_app","serverTime":5}""")
        assertFalse(failed.ok)
        assertEquals("unknown_app", failed.reason)
    }
}
