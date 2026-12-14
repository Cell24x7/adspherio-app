package com.adspherio.sample

import android.app.Activity
import android.os.Bundle
import android.widget.ImageView
import android.widget.TextView
import com.adspherio.sdk.AdError
import com.adspherio.sdk.nativead.AdLabelView
import com.adspherio.sdk.nativead.NativeAd
import com.adspherio.sdk.nativead.NativeAdLoadListener
import com.adspherio.sdk.nativead.NativeAdLoader
import com.adspherio.sdk.nativead.NativeAdView

/** Two native ads drawn in the app's own layout (res/layout/native_ad.xml). */
class NativeActivity : Activity() {
    private val views = ArrayList<NativeAdView>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val (_, column) = column()
        text(column, getString(R.string.native_title) + " (${BuildConfig.UNIT_NATIVE})", 18f)
        val status = text(column, "Status:")
        val listener = StatusListener(status, "native")
        NativeAdLoader(this, BuildConfig.UNIT_NATIVE).load(2, object : NativeAdLoadListener {
            override fun onLoaded(ads: List<NativeAd>) {
                listener.log("loaded ${ads.size}")
                for (ad in ads) {
                    ad.listener = listener
                    val view = layoutInflater.inflate(R.layout.native_ad, column, false) as NativeAdView
                    view.headlineView = view.findViewById<TextView>(R.id.native_headline)
                    view.bodyView = view.findViewById<TextView>(R.id.native_body)
                    view.brandNameView = view.findViewById<TextView>(R.id.native_brand)
                    view.callToActionView = view.findViewById<TextView>(R.id.native_cta)
                    view.imageView = view.findViewById<ImageView>(R.id.native_image)
                    view.logoView = view.findViewById<ImageView>(R.id.native_logo)
                    view.adLabelView = view.findViewById<AdLabelView>(R.id.native_label)
                    column.addView(view)
                    view.setNativeAd(ad)
                    views += view
                }
            }

            override fun onFailed(error: AdError) = listener.onFailed(error)
        })
    }

    override fun onDestroy() {
        views.forEach { it.destroy() }
        super.onDestroy()
    }
}
