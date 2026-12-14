package com.adspherio.sdk

/**
 * Why an ad did not load or show (plan 15 C4). The codes are the same on Android and iOS
 * (`SDK_AD_ERROR_CODES` in the contract).
 */
public enum class AdErrorCode(public val value: String) {
    /** No ad for this request. Normal: try again later. */
    NO_FILL("no_fill"),

    /** The ad server could not be reached. */
    NETWORK("network"),

    /** The ad server did not answer in time. */
    TIMEOUT("timeout"),

    /** The request is wrong: app id, app key, bundle or a setting (see the message). */
    INVALID_REQUEST("invalid_request"),

    /** `Adspherio.initialize` was not called. */
    NOT_INITIALIZED("not_initialized"),

    /** The unit id is unknown, belongs to another app, or is not an app unit. */
    BAD_UNIT("bad_unit"),

    /** The app is not approved yet: only test ads show (test mode). */
    APP_NOT_APPROVED("app_not_approved"),

    /** An interstitial was shown too recently, or within 10 seconds of the app opening. */
    TOO_SOON("too_soon"),

    /** The loaded ad is older than 55 minutes: load a new one. */
    EXPIRED("expired"),

    /** An interstitial cannot show while the app is in the background. */
    APP_NOT_FOREGROUND("app_not_foreground"),

    /** Something went wrong inside the SDK. */
    INTERNAL("internal"),
}

/** An error given to `onFailed`. The message is for logs, not for people using the app. */
public class AdError internal constructor(
    public val code: AdErrorCode,
    public val message: String,
) {
    override fun toString(): String = "AdError(${code.value}: $message)"
}
