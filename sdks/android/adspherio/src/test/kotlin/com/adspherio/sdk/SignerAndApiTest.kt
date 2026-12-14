package com.adspherio.sdk

import com.adspherio.sdk.internal.net.ApiClient
import com.adspherio.sdk.internal.net.Contract
import com.adspherio.sdk.internal.net.HttpResponse
import com.adspherio.sdk.internal.net.Signer
import java.util.Base64
import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class SignerAndApiTest {
    private val key = "testkeytestkeytestkeytestkeytestkeytestkey" // gitleaks:allow -- fake test key from the contract vectors

    @Test
    fun base64UrlMatchesTheJdk() {
        val random = Random(7)
        for (size in 0..70) {
            val bytes = random.nextBytes(size)
            assertEquals(Base64.getUrlEncoder().withoutPadding().encodeToString(bytes), Signer.base64Url(bytes))
        }
    }

    @Test
    fun signaturesAre43Characters() {
        val signature = Signer.sign(key, "1765000000000", "post", "/ad/v1/app/init", "{}".toByteArray())
        assertTrue(Regex("^[A-Za-z0-9_-]{43}$").matches(signature))
        // The method is upper-cased before signing.
        assertEquals(signature, Signer.sign(key, "1765000000000", "POST", "/ad/v1/app/init", "{}".toByteArray()))
    }

    @Test
    fun signsWithTheCorrectedTime() {
        val clock = FakeClock()
        val transport = FakeTransport()
        val api = ApiClient("http://localhost:4000", "Ab3dEf6hIj9k", key, transport, clock) { "AdspherioSDK/1.0.0 (Linux; Android 14; Mobile)" }
        api.learnOffset(serverTime = clock.now + 60_000, sentAtMs = clock.now, receivedAtMs = clock.now)
        api.post(Contract.PATH_REQUEST, """{"a":1}""")
        val call = transport.calls.single()
        assertEquals("http://localhost:4000/ad/v1/app/request", call.url)
        val ts = call.headers.getValue(Contract.HEADER_TS)
        assertEquals((clock.now + 60_000).toString(), ts)
        assertEquals(Signer.sign(key, ts, "POST", Contract.PATH_REQUEST, call.body.toByteArray()), call.headers[Contract.HEADER_SIG])
        assertEquals("Ab3dEf6hIj9k", call.headers[Contract.HEADER_APP])
        assertEquals("AdspherioSDK/1.0.0 (Linux; Android 14; Mobile)", call.headers["User-Agent"])
        assertFalse(call.headers.getValue("User-Agent").contains("okhttp"))
    }

    @Test
    fun clockSkewSetsTheOffsetAndRetriesOnce() {
        val clock = FakeClock()
        val transport = FakeTransport()
        val serverTime = clock.now + 3_600_000
        transport.answers += HttpResponse(401, """{"fill":false,"reason":"clock_skew","serverTime":$serverTime}""")
        transport.answers += HttpResponse(200, """{"fill":false,"reason":"no_fill","serverTime":$serverTime}""")
        val api = ApiClient("http://localhost:4000", "Ab3dEf6hIj9k", key, transport, clock) { "ua" }
        val response = api.post(Contract.PATH_REQUEST, "{}")
        assertEquals(200, response.status)
        assertEquals(2, transport.calls.size)
        assertEquals(serverTime.toString(), transport.calls[1].headers[Contract.HEADER_TS])
        // A second clock_skew is returned, not retried again.
        transport.answers += HttpResponse(401, """{"fill":false,"reason":"clock_skew","serverTime":$serverTime}""")
        transport.answers += HttpResponse(401, """{"fill":false,"reason":"clock_skew","serverTime":$serverTime}""")
        assertEquals(401, api.post(Contract.PATH_REQUEST, "{}").status)
        assertEquals(4, transport.calls.size)
    }

    @Test
    fun badSignatureIsNotRetried() {
        val transport = FakeTransport()
        transport.answers += HttpResponse(401, """{"fill":false,"reason":"bad_signature","serverTime":1}""")
        val api = ApiClient("http://x", "Ab3dEf6hIj9k", key, transport, FakeClock()) { "ua" }
        assertEquals(401, api.post(Contract.PATH_REQUEST, "{}").status)
        assertEquals(1, transport.calls.size)
    }

    @Test
    fun theTestAppSendsNoSignature() {
        val transport = FakeTransport()
        val api = ApiClient("http://x", Contract.TEST_APP_ID, null, transport, FakeClock()) { "ua" }
        api.post(Contract.PATH_INIT, "{}")
        assertNull(transport.calls.single().headers[Contract.HEADER_SIG])
        assertNull(transport.calls.single().headers[Contract.HEADER_TS])
    }
}
