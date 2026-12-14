package com.adspherio.sdk.internal.net

import org.json.JSONArray
import org.json.JSONObject

/**
 * Checks an ad request against contract v1 (`ad-request.schema.json`) before it is sent, so a
 * setup mistake fails at once with `invalid_request` and a clear log line. Null = valid, else
 * the problem.
 */
internal object RequestValidator {
    private val PUBLIC_ID = Regex("^[A-Za-z0-9_-]{4,40}$")
    private val BUNDLE = Regex("^[A-Za-z0-9._-]{1,255}$")
    private val VERSION = Regex("^[0-9A-Za-z.+_-]{1,32}$")
    private val UUID_V4 = Regex(
        "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
    )

    fun check(body: JSONObject): String? {
        if (body.opt("v") != Contract.VERSION) return "contract version must be ${Contract.VERSION}"
        val app = body.optJSONObject("app") ?: return "app missing"
        if (!PUBLIC_ID.matches(app.optString("id"))) return "app id is not valid"
        if (!BUNDLE.matches(app.optString("bundle"))) return "package name is not valid"
        if (app.optString("version").length > 64) return "app version too long"
        if (!PUBLIC_ID.matches(body.optString("unit"))) return "unit id is not valid"
        val sdk = body.optJSONObject("sdk") ?: return "sdk missing"
        if (sdk.optString("platform") !in PLATFORMS) return "sdk platform is not valid"
        if (!VERSION.matches(sdk.optString("version"))) return "sdk version is not valid"
        checkDevice(body.optJSONObject("device"))?.let { return it }
        if (!UUID_V4.matches(body.optString("install"))) return "install id is not a UUID v4"
        if (body.has("slot")) {
            val slot = body.optJSONObject("slot") ?: return "slot is not valid"
            if (!dimension(slot.opt("w")) || !dimension(slot.opt("h"))) return "slot is not valid"
        }
        if (body.has("count")) {
            val count = body.opt("count")
            if (count !is Int || count < 1 || count > MAX_NATIVE) return "count must be 1 to $MAX_NATIVE"
        }
        if (body.has("loc")) {
            val loc = body.optJSONObject("loc") ?: return "location is not valid"
            val lat = loc.optDouble("lat", Double.NaN)
            val lng = loc.optDouble("lng", Double.NaN)
            val age = loc.opt("ageS")
            if (lat.isNaN() || lat < -90 || lat > 90 || lng.isNaN() || lng < -180 || lng > 180) return "location is not valid"
            if (age !is Int || age < 0 || age > 86_400) return "location age is not valid"
        }
        if (body.has("test") && body.opt("test") !is Boolean) return "test is not valid"
        return null
    }

    private fun checkDevice(device: JSONObject?): String? {
        if (device == null) return "device missing"
        if (device.optString("os") !in PLATFORMS) return "device os is not valid"
        val osVersion = device.optString("osVersion")
        if (osVersion.isEmpty() || osVersion.length > 32) return "os version is not valid"
        if (device.optString("type") !in setOf("phone", "tablet")) return "device type must be phone or tablet"
        val screen = device.optJSONObject("screen") ?: return "screen missing"
        if (!dimension(screen.opt("w")) || !dimension(screen.opt("h"))) return "screen is not valid"
        if (device.optString("orientation") !in setOf("portrait", "landscape")) return "orientation is not valid"
        val lang = device.opt("lang") as? JSONArray ?: return "languages missing"
        if (lang.length() > 10) return "at most 10 languages"
        for (index in 0 until lang.length()) {
            val tag = lang.opt(index)
            if (tag !is String || tag.isEmpty() || tag.length > 35) return "language is not valid"
        }
        if (device.optString("conn") !in setOf("wifi", "cellular", "unknown")) return "connection is not valid"
        if (device.opt("emu") !is Boolean || device.opt("root") !is Boolean) return "device flags are not valid"
        return null
    }

    private fun dimension(value: Any?): Boolean = value is Int && value in 1..10_000

    private val PLATFORMS = setOf("android", "ios")
    const val MAX_NATIVE = 4
}
