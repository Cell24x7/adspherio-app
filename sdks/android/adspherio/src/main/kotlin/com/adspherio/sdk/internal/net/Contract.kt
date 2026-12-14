package com.adspherio.sdk.internal.net

import com.adspherio.sdk.AdErrorCode

/** Paths, headers and reasons of contract v1 (`sdks/contract/v1`, plan 15 C1–C5, R22). */
internal object Contract {
    const val VERSION = 1
    const val PATH_INIT = "/ad/v1/app/init"
    const val PATH_REQUEST = "/ad/v1/app/request"
    const val PATH_EVENTS = "/ad/v1/app/events"
    const val PATH_CLICK = "/ad/v1/click"

    const val HEADER_APP = "X-Adspherio-App"
    const val HEADER_TS = "X-Adspherio-Ts"
    const val HEADER_SIG = "X-Adspherio-Sig"

    const val TEST_APP_ID = "adsp-test-app"
    const val DEFAULT_SERVER = "https://ads.adspherio.com"

    /** The events the SDK sends (clicks go through the browser). */
    val EVENT_TYPES: List<String> = listOf(
        "rendered", "viewable", "video_start", "video_q25", "video_q50", "video_q75",
        "video_complete", "video_view", "video_skip", "video_mute", "video_unmute", "ad_close",
    )

    /** The server's reasons (R22) → the public error codes (C4). `error` counts as no fill. */
    fun errorFor(reason: String): AdErrorCode = when (reason) {
        "no_fill", "error" -> AdErrorCode.NO_FILL
        "unknown_unit", "not_app_unit" -> AdErrorCode.BAD_UNIT
        "site_not_approved" -> AdErrorCode.APP_NOT_APPROVED
        "bad_request", "unknown_app", "app_mismatch", "bad_signature", "clock_skew",
        "apps_disabled" -> AdErrorCode.INVALID_REQUEST
        else -> AdErrorCode.NO_FILL
    }

    /** A line for the developer's log about a setup reason. */
    fun hintFor(reason: String): String = when (reason) {
        "unknown_app" -> "unknown app id: check the id from the Adspherio panel"
        "unknown_unit" -> "unknown unit id, or a unit of another app"
        "not_app_unit" -> "this is a website unit: create an app unit"
        "app_mismatch" -> "the app's package name is not the one in the store listing"
        "bad_signature" -> "wrong app key: copy it again from the app's page in the panel"
        "clock_skew" -> "the device clock is far off and could not be corrected"
        "site_not_approved" -> "the app is not approved yet: use test mode until it is"
        "apps_disabled" -> "apps are not enabled on this Adspherio server yet"
        "bad_request" -> "the ad server could not read the request"
        else -> "no ad ($reason)"
    }
}
