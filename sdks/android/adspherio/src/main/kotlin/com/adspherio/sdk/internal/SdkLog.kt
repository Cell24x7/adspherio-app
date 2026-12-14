package com.adspherio.sdk.internal

import android.util.Log
import com.adspherio.sdk.LogLevel

/** Logcat lines under the tag `Adspherio`. Keys and tokens are never logged. */
internal object SdkLog {
    private const val TAG = "Adspherio"

    @Volatile
    var level: LogLevel = LogLevel.WARN

    fun d(message: String) = write(LogLevel.DEBUG, message)
    fun i(message: String) = write(LogLevel.INFO, message)
    fun w(message: String) = write(LogLevel.WARN, message)
    fun e(message: String) = write(LogLevel.ERROR, message)

    private fun write(at: LogLevel, message: String) {
        if (at.ordinal < level.ordinal || level == LogLevel.NONE) return
        try {
            when (at) {
                LogLevel.DEBUG -> Log.d(TAG, message)
                LogLevel.INFO -> Log.i(TAG, message)
                LogLevel.WARN -> Log.w(TAG, message)
                else -> Log.e(TAG, message)
            }
        } catch (_: RuntimeException) {
            // Plain JVM tests have no Logcat.
        }
    }
}
