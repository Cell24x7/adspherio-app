package com.adspherio.sdk.internal.net

import org.json.JSONArray
import org.json.JSONObject

/** What the SDK sends about the device (plan 15 R2, F7): no model, maker or advertising id. */
internal class DeviceSnapshot(
    val osVersion: String,
    /** `phone` or `tablet`. */
    val type: String,
    val screenW: Int,
    val screenH: Int,
    /** `portrait` or `landscape`. */
    val orientation: String,
    val lang: List<String>,
    /** `wifi`, `cellular` or `unknown`. */
    val conn: String,
    val emu: Boolean,
    val root: Boolean,
)

internal class AppIdentity(val appId: String, val bundle: String, val appVersion: String, val sdkVersion: String)

/** A rounded device location (R9) and its age in seconds. */
internal class DeviceLocation(val lat: Double, val lng: Double, val ageS: Int)

/** A queued event (R14). */
internal class QueuedEvent(val token: String, val type: String, val watched: Double?, val queuedAtMs: Long)

/** The JSON bodies of contract v1 (R2, R14, R21). */
internal object Bodies {
    private fun app(app: AppIdentity) = JSONObject()
        .put("id", app.appId)
        .put("bundle", app.bundle)
        .put("version", app.appVersion.take(64))

    private fun sdk(app: AppIdentity) = JSONObject().put("platform", "android").put("version", app.sdkVersion)

    fun device(device: DeviceSnapshot): JSONObject = JSONObject()
        .put("os", "android")
        .put("osVersion", device.osVersion.take(32))
        .put("type", device.type)
        .put("screen", JSONObject().put("w", device.screenW).put("h", device.screenH))
        .put("orientation", device.orientation)
        .put("lang", JSONArray(device.lang.filter { it.isNotEmpty() && it.length <= 35 }.take(10)))
        .put("conn", device.conn)
        .put("emu", device.emu)
        .put("root", device.root)

    fun init(app: AppIdentity, device: DeviceSnapshot, install: String): JSONObject = JSONObject()
        .put("v", Contract.VERSION)
        .put("app", app(app))
        .put("sdk", sdk(app))
        .put("device", device(device))
        .put("install", install)

    fun request(
        app: AppIdentity,
        unit: String,
        device: DeviceSnapshot,
        install: String,
        slot: Pair<Int, Int>? = null,
        count: Int? = null,
        loc: DeviceLocation? = null,
        test: Boolean = false,
    ): JSONObject {
        val body = JSONObject()
            .put("v", Contract.VERSION)
            .put("app", app(app))
            .put("unit", unit)
            .put("sdk", sdk(app))
            .put("device", device(device))
            .put("install", install)
        if (slot != null) body.put("slot", JSONObject().put("w", slot.first).put("h", slot.second))
        if (count != null) body.put("count", count)
        if (loc != null) body.put("loc", JSONObject().put("lat", loc.lat).put("lng", loc.lng).put("ageS", loc.ageS))
        if (test) body.put("test", true)
        return body
    }

    fun events(app: AppIdentity, install: String, emu: Boolean, root: Boolean, events: List<QueuedEvent>): JSONObject {
        val list = JSONArray()
        for (event in events) {
            val item = JSONObject().put("t", event.token).put("y", event.type)
            if (event.watched != null) item.put("w", event.watched)
            list.put(item)
        }
        return JSONObject()
            .put("v", Contract.VERSION)
            .put("app", app.appId)
            .put("bundle", app.bundle)
            .put("install", install)
            .put("sdk", sdk(app))
            .put("emu", emu)
            .put("root", root)
            .put("e", list)
    }
}
