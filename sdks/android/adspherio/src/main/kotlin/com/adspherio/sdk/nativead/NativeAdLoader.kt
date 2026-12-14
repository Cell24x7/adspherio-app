package com.adspherio.sdk.nativead

import android.content.Context
import android.graphics.drawable.BitmapDrawable
import com.adspherio.sdk.AdError
import com.adspherio.sdk.AdErrorCode
import com.adspherio.sdk.internal.LoadResult
import com.adspherio.sdk.internal.Sdk
import com.adspherio.sdk.internal.dp

/** Loads native ads for a native unit (plan 15 K3, U5): `NativeAdLoader(context, unitId).load(2, listener)`. */
public class NativeAdLoader(context: Context, public val unitId: String) {
    private val context: Context = context.applicationContext ?: context

    /** Loads up to [count] ads (1–4, at most the unit's count). Main thread. */
    @JvmOverloads
    public fun load(count: Int = 1, listener: NativeAdLoadListener) {
        val core = Sdk.core
        if (core == null) {
            listener.onFailed(AdError(AdErrorCode.NOT_INITIALIZED, "call Adspherio.initialize first"))
            return
        }
        if (count !in 1..MAX_COUNT) {
            listener.onFailed(AdError(AdErrorCode.INVALID_REQUEST, "count must be 1 to $MAX_COUNT"))
            return
        }
        val resources = context.resources
        val width = resources.displayMetrics.widthPixels
        var ads: List<NativeAd> = emptyList()
        core.requestAd(unitId, count = count, prepare = { fill ->
            if (fill.format != "native" || fill.nativeAds.isEmpty()) {
                AdError(AdErrorCode.BAD_UNIT, "this is not a native unit")
            } else {
                val loadedAt = core.clock.elapsedMs()
                ads = fill.nativeAds.map { card ->
                    val small = width <= context.dp(600)
                    val image = core.images.loadBlocking(if (small) card.imageSmallUrl else card.imageUrl, width, width * 628 / 1200)
                        ?: core.images.loadBlocking(card.imageUrl, width, width * 628 / 1200)
                    val logo = core.images.loadBlocking(card.logoUrl, context.dp(48), context.dp(48))
                    NativeAd(
                        core = core,
                        card = card,
                        rules = fill.rules,
                        loadedAtMs = loadedAt,
                        expiresInSeconds = fill.expiresInSeconds,
                        labelKind = fill.nativeLabel ?: "sponsored",
                        image = image?.let { BitmapDrawable(resources, it) },
                        logo = logo?.let { BitmapDrawable(resources, it) },
                    )
                }
                null
            }
        }) { result ->
            when (result) {
                is LoadResult.Failed -> listener.onFailed(result.error)
                is LoadResult.Loaded -> listener.onLoaded(ads)
            }
        }
    }

    private companion object {
        const val MAX_COUNT = 4
    }
}
