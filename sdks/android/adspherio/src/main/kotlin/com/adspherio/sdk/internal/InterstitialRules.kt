package com.adspherio.sdk.internal

import com.adspherio.sdk.AdErrorCode

/** When an interstitial may show (plan 15 R13). Times are `Clock.elapsedMs()`. */
internal object InterstitialPolicy {
    /** No interstitial within this long of the app opening (Google Play: no ads at launch). */
    const val LAUNCH_GRACE_MS = 10_000L

    /** The close button of a video never shows later than this (Play policy). */
    const val VIDEO_MAX_CLOSE_MS = 15_000L

    fun check(
        nowMs: Long,
        loadedAtMs: Long,
        expiresInSeconds: Int,
        foreground: Boolean,
        openedAtMs: Long,
        lastShownAtMs: Long,
        minIntervalSeconds: Int,
    ): AdErrorCode? = when {
        nowMs - loadedAtMs > expiresInSeconds * 1_000L -> AdErrorCode.EXPIRED
        !foreground -> AdErrorCode.APP_NOT_FOREGROUND
        nowMs - openedAtMs < LAUNCH_GRACE_MS -> AdErrorCode.TOO_SOON
        lastShownAtMs >= 0 && nowMs - lastShownAtMs < minIntervalSeconds * 1_000L -> AdErrorCode.TOO_SOON
        else -> null
    }

    /**
     * When the close button shows: the server's time (2 s for images, the skip time for video),
     * never later than 15 s.
     */
    fun closeAfterMs(serverMs: Long?, video: Boolean): Long {
        val fallback = if (video) VIDEO_MAX_CLOSE_MS else 2_000L
        return (serverMs ?: fallback).coerceIn(0L, VIDEO_MAX_CLOSE_MS)
    }
}
