package com.adspherio.sdk.internal.net

import org.json.JSONException
import org.json.JSONObject

/** `/app/init` answer (R21). */
internal class InitAnswer(
    val ok: Boolean,
    val reason: String?,
    val serverTime: Long,
    val locationEnabled: Boolean = false,
    val testOnly: Boolean = false,
    val eventsFlushSeconds: Int = 2,
    val refreshSeconds: Int = 3_600,
    val minSdkWarning: String = "none",
)

internal class BannerCreative(val url: String, val width: Int, val height: Int, val alt: String)

internal class VideoCreative(
    val url: String,
    val width: Int,
    val height: Int,
    val durationMs: Long,
    val posterUrl: String?,
    val skippable: Boolean,
    val skipAfterSeconds: Int,
    val ctaText: String?,
)

internal class NativeCard(
    val token: String,
    val clickUrl: String,
    val headline: String,
    val body: String,
    val brandName: String,
    val ctaLabel: String,
    val imageUrl: String,
    val imageSmallUrl: String,
    val squareUrl: String?,
    val logoUrl: String,
)

internal class Rules(val viewableMs: Long, val minVisiblePercent: Int, val cpvViewSeconds: Int)

internal class InterstitialRules(val closeAfterMs: Long, val minIntervalSeconds: Int)

/** `/app/request` answer (R3). */
internal sealed class AdAnswer {
    abstract val serverTime: Long

    class Fill(
        /** `paid` or `test`. */
        val kind: String,
        /** `banner`, `video` or `native`. */
        val format: String,
        val token: String?,
        val clickUrl: String?,
        val banner: BannerCreative?,
        val video: VideoCreative?,
        val nativeLabel: String?,
        val nativeAds: List<NativeCard>,
        val rules: Rules,
        val interstitial: InterstitialRules?,
        val expiresInSeconds: Int,
        override val serverTime: Long,
    ) : AdAnswer()

    class NoFill(val reason: String, override val serverTime: Long) : AdAnswer()
}

/** Reads the answers of contract v1; throws [JSONException] when an answer is not valid. */
internal object AnswerParser {
    fun init(text: String): InitAnswer {
        val json = JSONObject(text)
        val serverTime = json.getLong("serverTime")
        if (!json.getBoolean("ok")) return InitAnswer(false, json.getString("reason"), serverTime)
        return InitAnswer(
            ok = true,
            reason = null,
            serverTime = serverTime,
            locationEnabled = json.getBoolean("locationEnabled"),
            testOnly = json.getBoolean("testOnly"),
            eventsFlushSeconds = json.getInt("eventsFlushSeconds").coerceIn(1, 60),
            refreshSeconds = json.getInt("refreshSeconds").coerceAtLeast(60),
            minSdkWarning = json.optString("minSdkWarning", "none"),
        )
    }

    /** The server time of an error answer (`clock_skew`), or null. */
    fun clockSkewTime(text: String): Long? = try {
        val json = JSONObject(text)
        if (json.optString("reason") == "clock_skew" && json.has("serverTime")) json.getLong("serverTime") else null
    } catch (_: JSONException) {
        null
    }

    fun ad(text: String): AdAnswer {
        val json = JSONObject(text)
        val serverTime = json.getLong("serverTime")
        if (!json.getBoolean("fill")) return AdAnswer.NoFill(json.getString("reason"), serverTime)
        val kind = json.getString("kind")
        if (kind != "paid" && kind != "test") throw JSONException("kind")
        val format = json.getString("format")
        val rulesJson = json.getJSONObject("rules")
        val rules = Rules(
            viewableMs = rulesJson.getLong("viewableMs"),
            minVisiblePercent = rulesJson.getInt("minVisiblePercent"),
            cpvViewSeconds = rulesJson.getInt("cpvViewSeconds"),
        )
        val interstitial = json.optJSONObject("interstitial")?.let {
            InterstitialRules(it.getLong("closeAfterMs"), it.getInt("minIntervalSeconds"))
        }
        var banner: BannerCreative? = null
        var video: VideoCreative? = null
        var label: String? = null
        val cards = ArrayList<NativeCard>()
        when (format) {
            "banner" -> json.getJSONObject("banner").let {
                banner = BannerCreative(it.getString("url"), it.getInt("width"), it.getInt("height"), it.optString("alt", ""))
            }
            "video" -> json.getJSONObject("video").let {
                if (it.getString("mime") != "video/mp4") throw JSONException("mime")
                video = VideoCreative(
                    url = it.getString("url"),
                    width = it.getInt("width"),
                    height = it.getInt("height"),
                    durationMs = it.getLong("durationMs"),
                    posterUrl = it.stringOrNull("posterUrl"),
                    skippable = it.getBoolean("skippable"),
                    skipAfterSeconds = it.getInt("skipAfterSeconds"),
                    ctaText = it.stringOrNull("ctaText"),
                )
            }
            "native" -> json.getJSONObject("native").let { native ->
                label = native.getString("label")
                val ads = native.getJSONArray("ads")
                if (ads.length() < 1 || ads.length() > RequestValidator.MAX_NATIVE) throw JSONException("ads")
                for (index in 0 until ads.length()) {
                    val ad = ads.getJSONObject(index)
                    cards += NativeCard(
                        token = ad.getString("token"),
                        clickUrl = ad.getString("clickUrl"),
                        headline = ad.getString("headline"),
                        body = ad.getString("body"),
                        brandName = ad.getString("brandName"),
                        ctaLabel = ad.getString("ctaLabel"),
                        imageUrl = ad.getString("imageUrl"),
                        imageSmallUrl = ad.getString("imageSmallUrl"),
                        squareUrl = ad.stringOrNull("squareUrl"),
                        logoUrl = ad.getString("logoUrl"),
                    )
                }
            }
            else -> throw JSONException("format $format")
        }
        val token = json.stringOrNull("token")
        val clickUrl = json.stringOrNull("clickUrl")
        if (format != "native" && (token == null || clickUrl == null)) throw JSONException("token")
        return AdAnswer.Fill(
            kind = kind,
            format = format,
            token = token,
            clickUrl = clickUrl,
            banner = banner,
            video = video,
            nativeLabel = label,
            nativeAds = cards,
            rules = rules,
            interstitial = interstitial,
            expiresInSeconds = json.getInt("expiresInSeconds"),
            serverTime = serverTime,
        )
    }

    private fun JSONObject.stringOrNull(key: String): String? = if (isNull(key)) null else getString(key)
}
