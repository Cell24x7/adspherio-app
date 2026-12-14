package com.adspherio.sdk

import android.graphics.Bitmap
import android.graphics.Color
import com.adspherio.sdk.internal.net.Contract
import com.adspherio.sdk.internal.net.Signer
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread
import org.json.JSONObject

/**
 * A local ad server for the instrumented tests (plan 15 K12): answers init, replays the contract's
 * response vectors by unit id (their URLs pointed at itself), serves a PNG for every image and
 * records events. Every signed call is checked like the real server does (R4).
 */
class MockAdServer(private val responses: JSONObject, private val key: String) {
    private val socket = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    val url = "http://127.0.0.1:${socket.localPort}"
    val events = CopyOnWriteArrayList<String>()
    val badSignatures = CopyOnWriteArrayList<String>()
    private val png: ByteArray = ByteArrayOutputStream().also {
        Bitmap.createBitmap(320, 480, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.rgb(46, 125, 50)) }
            .compress(Bitmap.CompressFormat.PNG, 100, it)
    }.toByteArray()

    /** Unit id → response vector name. */
    private val units = mapOf(
        "UnitBanner01" to "banner",
        "UnitInterstitial1" to "interstitialImage",
        "UnitNative01" to "native2",
        "UnitVideo001" to "video",
        "UnitNoFill01" to "noFill",
    )

    fun start(): MockAdServer {
        thread(isDaemon = true, name = "mock-ad-server") {
            while (!socket.isClosed) {
                val client = try {
                    socket.accept()
                } catch (_: Exception) {
                    break
                }
                thread(isDaemon = true) { client.use { handle(it) } }
            }
        }
        return this
    }

    fun stop() = socket.close()

    private fun handle(client: Socket) {
        val input = BufferedInputStream(client.getInputStream())
        val requestLine = readLine(input) ?: return
        val headers = HashMap<String, String>()
        while (true) {
            val line = readLine(input) ?: return
            if (line.isEmpty()) break
            val colon = line.indexOf(':')
            if (colon > 0) headers[line.substring(0, colon).trim().lowercase()] = line.substring(colon + 1).trim()
        }
        val length = headers["content-length"]?.toIntOrNull() ?: 0
        val body = ByteArray(length)
        var read = 0
        while (read < length) {
            val n = input.read(body, read, length - read)
            if (n < 0) break
            read += n
        }
        val (method, path) = requestLine.split(" ").let { it[0] to it[1].substringBefore('?') }
        val out = client.getOutputStream()
        fun answer(status: Int, type: String, bytes: ByteArray) {
            out.write("HTTP/1.1 $status X\r\nContent-Type: $type\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n".toByteArray())
            out.write(bytes)
            out.flush()
        }
        if (method == "GET") {
            if (path.endsWith(".png") || path.endsWith(".jpg")) answer(200, "image/png", png) else answer(404, "text/plain", ByteArray(0))
            return
        }
        val ts = headers[Contract.HEADER_TS.lowercase()].orEmpty()
        val sig = headers[Contract.HEADER_SIG.lowercase()].orEmpty()
        if (Signer.sign(key, ts, method, path, body) != sig) badSignatures += path
        val json = JSONObject(String(body, Charsets.UTF_8))
        val now = System.currentTimeMillis()
        when (path) {
            Contract.PATH_INIT -> answer(200, "application/json", """{"ok":true,"v":1,"serverTime":$now,"locationEnabled":false,"testOnly":false,"eventsFlushSeconds":1,"refreshSeconds":3600,"minSdkWarning":"none"}""".toByteArray())
            Contract.PATH_REQUEST -> {
                val name = units[json.optString("unit")] ?: "noFill"
                val text = responses.getJSONObject(name).put("serverTime", now).toString()
                    .replace("https:\\/\\/cdn.adspherio.com", url.replace("/", "\\/"))
                    .replace("https:\\/\\/ads.adspherio.com", url.replace("/", "\\/"))
                answer(200, "application/json", text.toByteArray())
            }
            Contract.PATH_EVENTS -> {
                val list = json.getJSONArray("e")
                for (index in 0 until list.length()) events += list.getJSONObject(index).getString("y")
                answer(204, "text/plain", ByteArray(0))
            }
            else -> answer(404, "text/plain", ByteArray(0))
        }
    }

    private fun readLine(input: InputStream): String? {
        val line = StringBuilder()
        while (true) {
            val c = input.read()
            if (c < 0) return if (line.isEmpty()) null else line.toString()
            if (c == '\n'.code) return line.toString().trimEnd('\r')
            line.append(c.toChar())
        }
    }
}
