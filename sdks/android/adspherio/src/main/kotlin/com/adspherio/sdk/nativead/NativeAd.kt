package com.adspherio.sdk.nativead

import android.graphics.drawable.Drawable
import com.adspherio.sdk.AdListener
import com.adspherio.sdk.internal.Core
import com.adspherio.sdk.internal.net.NativeCard
import com.adspherio.sdk.internal.net.Rules

/**
 * One native ad (plan 15 K3, U5): the app draws it in its own views through [NativeAdView].
 * Each ad is counted and billed on its own. Images are loaded before `onLoaded`.
 */
public class NativeAd internal constructor(
    internal val core: Core,
    internal val card: NativeCard,
    internal val rules: Rules,
    private val loadedAtMs: Long,
    internal val expiresInSeconds: Int,
    labelKind: String,
    /** The main image (1200×628 or its smaller copy), or null when it could not be loaded. */
    public val image: Drawable?,
    /** The advertiser's 96×96 logo, or null. */
    public val logo: Drawable?,
) {
    public val headline: String get() = card.headline
    public val body: String get() = card.body
    public val brandName: String get() = card.brandName
    public val callToAction: String get() = card.ctaLabel

    /** "Sponsored" or "Ad": written by the SDK into the required [AdLabelView]. */
    public val label: String = if (labelKind == "ad") "Ad" else "Sponsored"

    /** Callbacks of this ad (shown, clicked) on the main thread. */
    public var listener: AdListener? = null

    /** True 55 minutes after loading: load new ads. */
    public val isExpired: Boolean
        get() = core.clock.elapsedMs() - loadedAtMs > expiresInSeconds * 1_000L
}

/** Callbacks of [NativeAdLoader], on the main thread. */
public interface NativeAdLoadListener {
    /** One to the requested count of ads. */
    public fun onLoaded(ads: List<NativeAd>)

    public fun onFailed(error: com.adspherio.sdk.AdError) {}
}
