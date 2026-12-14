package com.adspherio.sdk.nativead

import android.content.Context
import android.util.AttributeSet
import android.view.View
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.TextView
import com.adspherio.sdk.AdError
import com.adspherio.sdk.AdErrorCode
import com.adspherio.sdk.internal.AdSession
import com.adspherio.sdk.internal.view.TapDetector
import com.adspherio.sdk.internal.view.ViewabilityTracker
import com.adspherio.sdk.internal.view.Visibility

/**
 * The container of a native ad (plan 15 K3, U5, L1). Put the app's own views inside it, assign
 * them ([headlineView], [bodyView], [imageView], [logoView], [callToActionView] and the required
 * [adLabelView]), then call [setNativeAd]. Taps on the assigned views open the ad.
 */
public class NativeAdView @JvmOverloads public constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0,
) : FrameLayout(context, attrs, defStyleAttr) {
    public var headlineView: TextView? = null
    public var bodyView: TextView? = null
    public var brandNameView: TextView? = null
    public var callToActionView: TextView? = null
    public var imageView: ImageView? = null
    public var logoView: ImageView? = null

    /** Required: the SDK writes "Sponsored" or "Ad" in it. */
    public var adLabelView: AdLabelView? = null

    private var ad: NativeAd? = null
    private var session: AdSession? = null
    private var tracker: ViewabilityTracker? = null

    /**
     * Shows [ad] in the assigned views. Throws [IllegalStateException] when no [AdLabelView] inside
     * this view is assigned: a native ad must always say it is an ad.
     */
    public fun setNativeAd(ad: NativeAd) {
        val label = adLabelView
        check(label != null && isDescendant(label)) { "NativeAdView needs an AdLabelView inside it (adLabelView)" }
        clear()
        if (ad.isExpired) {
            ad.listener?.onFailed(AdError(AdErrorCode.EXPIRED, "the ad expired: load new ads"))
            return
        }
        this.ad = ad
        label.setLabel(ad.label)
        headlineView?.text = ad.headline
        bodyView?.text = ad.body
        brandNameView?.text = ad.brandName
        callToActionView?.text = ad.callToAction
        imageView?.setImageDrawable(ad.image)
        logoView?.setImageDrawable(ad.logo)
        val adSession = AdSession(ad.core, ad.card.token, ad.card.clickUrl) { ad.listener?.onClicked() }
        session = adSession
        val tap = TapDetector { adSession.click(context) }
        listOfNotNull(headlineView, bodyView, brandNameView, callToActionView, imageView, logoView).forEach { tap.attach(it) }
        // L1: never viewable while the label is not on screen.
        tracker = ViewabilityTracker(
            view = this,
            requiredMs = ad.rules.viewableMs,
            minPercent = ad.rules.minVisiblePercent,
            counts = { labelVisible(label) },
        ) { adSession.send("viewable") }
        if (isAttachedToWindow) post { render() }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (session?.rendered == false) post { render() }
    }

    private fun render() {
        val current = ad ?: return
        val adSession = session ?: return
        if (adSession.rendered || !isAttachedToWindow) return
        adSession.send("rendered")
        tracker?.start()
        current.listener?.onShown()
    }

    private fun labelVisible(label: AdLabelView): Boolean =
        label.text.isNotEmpty() && Visibility.percent(label) >= LABEL_MIN_PERCENT

    private fun isDescendant(view: View): Boolean {
        var parent = view.parent
        while (parent != null) {
            if (parent === this) return true
            parent = parent.parent
        }
        return false
    }

    private fun clear() {
        tracker?.stop()
        tracker = null
        session = null
        ad = null
        listOfNotNull(headlineView, bodyView, brandNameView, callToActionView, imageView, logoView).forEach { it.setOnTouchListener(null) }
    }

    /** Stops measuring and lets go of the ad. */
    public fun destroy() {
        clear()
    }

    private companion object {
        const val LABEL_MIN_PERCENT = 50.0
    }
}
