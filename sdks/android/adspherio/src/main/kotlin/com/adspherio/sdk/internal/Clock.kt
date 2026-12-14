package com.adspherio.sdk.internal

import android.os.SystemClock

/** Wall time (signing, event ages) and monotonic time (rules, viewability); fake in tests. */
internal interface Clock {
    fun nowMs(): Long
    fun elapsedMs(): Long

    object System : Clock {
        override fun nowMs(): Long = java.lang.System.currentTimeMillis()
        override fun elapsedMs(): Long = SystemClock.elapsedRealtime()
    }
}
