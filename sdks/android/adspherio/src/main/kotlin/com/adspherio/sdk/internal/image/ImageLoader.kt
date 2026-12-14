package com.adspherio.sdk.internal.image

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import android.util.LruCache
import com.adspherio.sdk.internal.SdkLog
import com.adspherio.sdk.internal.net.Transport
import com.adspherio.sdk.internal.view.UrlPolicy
import java.io.IOException
import java.util.concurrent.ExecutorService

/**
 * Loads ad images (plan 15 K1): `HttpURLConnection`, decoded at the size shown (power-of-two
 * sampling) and kept in an LRU cache of decoded bitmaps. Only https URLs, or http when the
 * server is http (F8).
 */
internal class ImageLoader(
    private val transport: Transport,
    private val executor: ExecutorService,
    private val serverIsHttp: Boolean,
    private val userAgent: () -> String,
) {
    private val main = Handler(Looper.getMainLooper())
    private val cache = object : LruCache<String, Bitmap>(cacheBytes()) {
        override fun sizeOf(key: String, value: Bitmap): Int = value.byteCount
    }

    /** Loads on a background thread and answers on the main thread (null on failure). */
    fun load(url: String, maxWidth: Int, maxHeight: Int, done: (Bitmap?) -> Unit) {
        executor.execute {
            val bitmap = loadBlocking(url, maxWidth, maxHeight)
            main.post { done(bitmap) }
        }
    }

    /** For background threads only. */
    fun loadBlocking(url: String, maxWidth: Int, maxHeight: Int): Bitmap? {
        if (!UrlPolicy.allowed(url, serverIsHttp)) {
            SdkLog.w("image URL refused (not https)")
            return null
        }
        val key = "$url#$maxWidth#$maxHeight"
        cache.get(key)?.let { return it }
        return try {
            val bytes = transport.get(url, mapOf("User-Agent" to userAgent()), TIMEOUT_MS, MAX_BYTES)
            decode(bytes, maxWidth, maxHeight)?.also { cache.put(key, it) }
        } catch (_: IOException) {
            SdkLog.w("ad image could not be loaded")
            null
        } catch (_: OutOfMemoryError) {
            null
        }
    }

    companion object {
        const val TIMEOUT_MS = 10_000
        const val MAX_BYTES = 4 * 1024 * 1024

        private fun cacheBytes(): Int =
            (Runtime.getRuntime().maxMemory() / 32).coerceIn(2L * 1024 * 1024, 16L * 1024 * 1024).toInt()

        fun decode(bytes: ByteArray, maxWidth: Int, maxHeight: Int): Bitmap? {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
            val options = BitmapFactory.Options().apply {
                inSampleSize = sampleSize(bounds.outWidth, bounds.outHeight, maxWidth, maxHeight)
            }
            return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
        }

        /** The largest power of two that keeps the image at least as big as the space. */
        fun sampleSize(width: Int, height: Int, maxWidth: Int, maxHeight: Int): Int {
            if (maxWidth <= 0 || maxHeight <= 0) return 1
            var sample = 1
            while (width / (sample * 2) >= maxWidth && height / (sample * 2) >= maxHeight) sample *= 2
            return sample
        }
    }
}
