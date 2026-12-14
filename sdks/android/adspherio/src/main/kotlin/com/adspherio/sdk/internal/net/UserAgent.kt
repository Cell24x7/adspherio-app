package com.adspherio.sdk.internal.net

/** The SDK's User-Agent (plan 15 C5), checked against `vectors/user-agent.json`. */
internal object UserAgent {
    fun android(sdkVersion: String, osVersion: String, deviceType: String): String =
        "AdspherioSDK/$sdkVersion (Linux; Android $osVersion; ${if (deviceType == "tablet") "Tablet" else "Mobile"})"
}
