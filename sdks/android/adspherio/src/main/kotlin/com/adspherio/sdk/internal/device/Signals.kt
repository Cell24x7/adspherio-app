package com.adspherio.sdk.internal.device

import android.os.Build
import java.io.File

/** The `Build` values the checks read; injectable in tests. Never sent to the server (F7). */
internal class BuildValues(
    val fingerprint: String,
    val hardware: String,
    val product: String,
    val model: String,
    val tags: String,
) {
    companion object {
        fun current(): BuildValues = BuildValues(
            fingerprint = Build.FINGERPRINT.orEmpty(),
            hardware = Build.HARDWARE.orEmpty(),
            product = Build.PRODUCT.orEmpty(),
            model = Build.MODEL.orEmpty(),
            tags = Build.TAGS.orEmpty(),
        )
    }
}

/**
 * Emulator signals (plan 15 F2), with no permission: a signal sent with each request, never a
 * block in the SDK (the server decides).
 */
internal object EmulatorCheck {
    fun isEmulator(build: BuildValues): Boolean =
        build.fingerprint.startsWith("generic") ||
            build.fingerprint.startsWith("unknown") ||
            build.hardware == "goldfish" ||
            build.hardware == "ranchu" ||
            build.product.contains("sdk_gphone") ||
            build.product.contains("emulator") ||
            build.model.contains("Android SDK built for")
}

/** Rooted-device signals (plan 15 F4): `su` in the usual places, or a `test-keys` build. */
internal object RootCheck {
    val SU_PATHS: List<String> = listOf(
        "/system/bin/su", "/system/xbin/su", "/sbin/su", "/su/bin/su", "/system/sd/xbin/su",
        "/system/bin/failsafe/su", "/data/local/su", "/data/local/bin/su", "/data/local/xbin/su",
        "/vendor/bin/su",
    )

    fun isRooted(build: BuildValues, exists: (String) -> Boolean = { File(it).exists() }): Boolean =
        build.tags.contains("test-keys") || SU_PATHS.any { path -> runCatching { exists(path) }.getOrDefault(false) }
}

/** Device location rounding (plan 15 R9): half away from zero, as `vectors/location-rounding.json`. */
internal object LocationRounding {
    fun round(value: Double, decimals: Int = 2): Double {
        var factor = 1.0
        repeat(decimals) { factor *= 10.0 }
        val rounded = Math.round(Math.abs(value) * factor) / factor
        return if (value < 0) -rounded else rounded
    }
}
