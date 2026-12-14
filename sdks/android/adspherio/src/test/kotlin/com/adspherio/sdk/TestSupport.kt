package com.adspherio.sdk

import com.adspherio.sdk.internal.Clock
import com.adspherio.sdk.internal.net.HttpResponse
import com.adspherio.sdk.internal.net.Transport
import java.io.File
import java.io.IOException
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assume

/** The contract files in sdks/contract/v1 (plan 15 C3); tests skip when they are missing. */
object Vectors {
    private val dir: File? = System.getProperty("adspherio.contractDir")?.let(::File)?.takeIf { it.isDirectory }

    fun text(name: String): String {
        Assume.assumeTrue("contract files not found", dir != null)
        val file = File(dir, name)
        Assume.assumeTrue("missing $name", file.exists())
        return file.readText()
    }

    fun obj(name: String) = JSONObject(text(name))
    fun array(name: String) = JSONArray(text(name))
}

/** Deep JSON equality (numbers compared as doubles, key order ignored). */
fun jsonEquals(a: Any?, b: Any?): Boolean = when {
    a is JSONObject && b is JSONObject ->
        a.keys().asSequence().toSet() == b.keys().asSequence().toSet() &&
            a.keys().asSequence().all { jsonEquals(a.get(it), b.get(it)) }
    a is JSONArray && b is JSONArray -> a.length() == b.length() && (0 until a.length()).all { jsonEquals(a.get(it), b.get(it)) }
    a is Number && b is Number -> a.toDouble() == b.toDouble()
    else -> a == b
}

internal class FakeClock(var now: Long = 1_765_000_000_000L, var elapsed: Long = 100_000L) : Clock {
    override fun nowMs(): Long = now
    override fun elapsedMs(): Long = elapsed
    fun advance(ms: Long) {
        now += ms
        elapsed += ms
    }
}

/** Records every call and answers from a queue of responses (or throws them). */
internal class FakeTransport : Transport {
    class Call(val url: String, val headers: Map<String, String>, val body: String)

    val calls = ArrayList<Call>()
    val answers = ArrayDeque<Any>()
    var images: (String) -> ByteArray = { throw IOException("no image") }

    override fun post(url: String, headers: Map<String, String>, body: ByteArray, timeoutMs: Int): HttpResponse {
        calls += Call(url, headers, String(body, Charsets.UTF_8))
        return when (val next = answers.removeFirstOrNull() ?: HttpResponse(204, "")) {
            is IOException -> throw next
            is HttpResponse -> next
            else -> error("bad answer")
        }
    }

    override fun get(url: String, headers: Map<String, String>, timeoutMs: Int, maxBytes: Int): ByteArray = images(url)
}
