package com.adspherio.sdk.internal.net

import java.security.MessageDigest
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Request signing (plan 15 R4): `X-Adspherio-Sig` = base64url, no padding, of HMAC-SHA256 with
 * the app key's UTF-8 bytes over `ts \n METHOD \n path \n hex(sha256(body bytes))`. Checked
 * against `sdks/contract/v1/vectors/signatures.json`.
 */
internal object Signer {
    fun sha256Hex(body: ByteArray): String =
        hex(MessageDigest.getInstance("SHA-256").digest(body))

    fun signingString(timestampMs: String, method: String, path: String, bodySha256: String): String =
        "$timestampMs\n${method.uppercase()}\n$path\n${bodySha256.lowercase()}"

    fun sign(key: String, timestampMs: String, method: String, path: String, body: ByteArray): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key.toByteArray(Charsets.UTF_8), "HmacSHA256"))
        val text = signingString(timestampMs, method, path, sha256Hex(body))
        return base64Url(mac.doFinal(text.toByteArray(Charsets.UTF_8)))
    }

    private const val HEX = "0123456789abcdef"

    fun hex(bytes: ByteArray): String {
        val out = StringBuilder(bytes.size * 2)
        for (byte in bytes) {
            val value = byte.toInt() and 0xff
            out.append(HEX[value ushr 4]).append(HEX[value and 0x0f])
        }
        return out.toString()
    }

    private const val URL_ALPHABET =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"

    /** base64url without padding (java.util.Base64 needs API 26). */
    fun base64Url(bytes: ByteArray): String {
        val out = StringBuilder((bytes.size * 4 + 2) / 3)
        var index = 0
        while (index + 2 < bytes.size) {
            val chunk = (bytes[index].toInt() and 0xff shl 16) or
                (bytes[index + 1].toInt() and 0xff shl 8) or
                (bytes[index + 2].toInt() and 0xff)
            out.append(URL_ALPHABET[chunk ushr 18 and 63]).append(URL_ALPHABET[chunk ushr 12 and 63])
                .append(URL_ALPHABET[chunk ushr 6 and 63]).append(URL_ALPHABET[chunk and 63])
            index += 3
        }
        val rest = bytes.size - index
        if (rest == 1) {
            val chunk = bytes[index].toInt() and 0xff shl 16
            out.append(URL_ALPHABET[chunk ushr 18 and 63]).append(URL_ALPHABET[chunk ushr 12 and 63])
        } else if (rest == 2) {
            val chunk = (bytes[index].toInt() and 0xff shl 16) or (bytes[index + 1].toInt() and 0xff shl 8)
            out.append(URL_ALPHABET[chunk ushr 18 and 63]).append(URL_ALPHABET[chunk ushr 12 and 63])
                .append(URL_ALPHABET[chunk ushr 6 and 63])
        }
        return out.toString()
    }
}
