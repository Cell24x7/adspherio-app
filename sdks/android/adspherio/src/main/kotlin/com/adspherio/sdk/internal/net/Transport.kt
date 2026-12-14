package com.adspherio.sdk.internal.net

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL

internal class HttpResponse(val status: Int, val body: String)

/** HTTP for the SDK (plan 15 K1): `HttpURLConnection`, never OkHttp (C5). */
internal interface Transport {
    @Throws(IOException::class)
    fun post(url: String, headers: Map<String, String>, body: ByteArray, timeoutMs: Int): HttpResponse

    @Throws(IOException::class)
    fun get(url: String, headers: Map<String, String>, timeoutMs: Int, maxBytes: Int): ByteArray
}

internal class UrlConnectionTransport : Transport {
    override fun post(url: String, headers: Map<String, String>, body: ByteArray, timeoutMs: Int): HttpResponse {
        val connection = open(url, headers, timeoutMs)
        try {
            connection.requestMethod = "POST"
            connection.doOutput = true
            connection.setFixedLengthStreamingMode(body.size)
            connection.outputStream.use { it.write(body) }
            val status = connection.responseCode
            val stream = if (status >= 400) connection.errorStream else connection.inputStream
            val text = stream?.use { String(readLimited(it, MAX_ANSWER_BYTES), Charsets.UTF_8) } ?: ""
            return HttpResponse(status, text)
        } finally {
            connection.disconnect()
        }
    }

    override fun get(url: String, headers: Map<String, String>, timeoutMs: Int, maxBytes: Int): ByteArray {
        val connection = open(url, headers, timeoutMs)
        try {
            val status = connection.responseCode
            if (status !in 200..299) throw IOException("HTTP $status")
            val length = connection.contentLength
            if (length > maxBytes) throw IOException("too large")
            return connection.inputStream.use { readLimited(it, maxBytes) }
        } finally {
            connection.disconnect()
        }
    }

    private fun open(url: String, headers: Map<String, String>, timeoutMs: Int): HttpURLConnection {
        val connection = URL(url).openConnection() as HttpURLConnection
        connection.connectTimeout = timeoutMs
        connection.readTimeout = timeoutMs
        connection.useCaches = false
        connection.instanceFollowRedirects = true
        for ((name, value) in headers) connection.setRequestProperty(name, value)
        return connection
    }

    companion object {
        const val MAX_ANSWER_BYTES = 256 * 1024

        fun readLimited(input: InputStream, maxBytes: Int): ByteArray {
            val out = ByteArrayOutputStream()
            val buffer = ByteArray(8 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                if (out.size() + read > maxBytes) throw IOException("too large")
                out.write(buffer, 0, read)
            }
            return out.toByteArray()
        }
    }
}
