package com.adspherio.sdk

/**
 * Callbacks of a banner, video or native ad (plan 15 C4). Every method has an empty default, so
 * an app overrides only what it needs. Callbacks always come on the main thread (C7).
 */
public interface AdListener {
    /** The ad is ready (banner and video: drawn when the view is on screen). */
    public fun onLoaded() {}

    /** The ad could not load or show. */
    public fun onFailed(error: AdError) {}

    /** The ad was shown (its impression was counted). */
    public fun onShown() {}

    /** A person tapped the ad and its page opened in the browser. */
    public fun onClicked() {}

    /** The ad was closed (interstitials). */
    public fun onClosed() {}
}
