package com.adspherio.sdk.interstitial

import com.adspherio.sdk.AdError

/** Callbacks of an interstitial (plan 15 C4), on the main thread. */
public interface InterstitialAdListener {
    /** The ad is ready: call [InterstitialAd.show] at a natural break. */
    public fun onLoaded(ad: InterstitialAd) {}

    /** It could not load, or [InterstitialAd.show] was refused (`too_soon`, `expired`…). */
    public fun onFailed(error: AdError) {}

    public fun onShown() {}

    public fun onClicked() {}

    /** The person closed it: continue the app. */
    public fun onClosed() {}
}
