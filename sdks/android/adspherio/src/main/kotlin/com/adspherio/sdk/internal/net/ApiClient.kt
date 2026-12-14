package com.adspherio.sdk.internal.net

import com.adspherio.sdk.internal.Clock
import java.io.IOException

/**
 * Signed calls to the ad server (plan 15 R1, R4, C6). The time is the phone's corrected by the
 * offset learned from `serverTime`; a `clock_skew` answer sets the offset and the call is sent
 * once more.
 */
internal class ApiClient(
    private val serverUrl: String,
    private val appId: String,
    private val appKey: String?,
    private val transport: Transport,
    private val clock: Clock,
    private val userAgent: () -> String,
) {
    /** Server time minus phone time, in ms. */
    @Volatile
    var offsetMs: Long = 0L
        private set

    fun now(): Long = clock.nowMs() + offsetMs

    /** Learns the offset from an answer received between [sentAtMs] and [receivedAtMs]. */
    fun learnOffset(serverTime: Long, sentAtMs: Long, receivedAtMs: Long) {
        offsetMs = serverTime - (sentAtMs + receivedAtMs) / 2
    }

    fun headers(path: String, body: ByteArray): Map<String, String> {
        val headers = LinkedHashMap<String, String>()
        headers["Content-Type"] = "application/json"
        headers["User-Agent"] = userAgent()
        headers[Contract.HEADER_APP] = appId
        if (appKey != null) {
            val ts = now().toString()
            headers[Contract.HEADER_TS] = ts
            headers[Contract.HEADER_SIG] = Signer.sign(appKey, ts, "POST", path, body)
        }
        return headers
    }

    @Throws(IOException::class)
    fun post(path: String, body: String, timeoutMs: Int = REQUEST_TIMEOUT_MS): HttpResponse {
        val bytes = body.toByteArray(Charsets.UTF_8)
        val sentAt = clock.nowMs()
        val first = transport.post(serverUrl + path, headers(path, bytes), bytes, timeoutMs)
        if (first.status != 401) return first
        val serverTime = AnswerParser.clockSkewTime(first.body) ?: return first
        learnOffset(serverTime, sentAt, clock.nowMs())
        return transport.post(serverUrl + path, headers(path, bytes), bytes, timeoutMs)
    }

    companion object {
        /** Ad request timeout (C6). */
        const val REQUEST_TIMEOUT_MS = 5_000
        const val EVENTS_TIMEOUT_MS = 10_000
    }
}
