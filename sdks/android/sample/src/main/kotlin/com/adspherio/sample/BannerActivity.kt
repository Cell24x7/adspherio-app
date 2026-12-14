package com.adspherio.sample

import android.app.Activity
import android.os.Bundle
import android.widget.LinearLayout
import com.adspherio.sdk.banner.AdSize
import com.adspherio.sdk.banner.BannerView

/** A 320×50 banner, loaded when the screen opens. */
class BannerActivity : Activity() {
    private var banner: BannerView? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val (_, column) = column()
        text(column, "Banner 320×50 (${BuildConfig.UNIT_BANNER})", 18f)
        val view = BannerView(this, BuildConfig.UNIT_BANNER, AdSize.BANNER_320x50)
        column.addView(view, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        val status = text(column, "Status:")
        view.listener = StatusListener(status, "banner")
        button(column, "Load again") { view.load() }
        banner = view
        view.load()
    }

    override fun onDestroy() {
        banner?.destroy()
        super.onDestroy()
    }
}
