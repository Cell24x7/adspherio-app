package com.adspherio.sample

import android.app.Activity
import android.os.Bundle
import android.widget.LinearLayout
import com.adspherio.sdk.video.VideoAdView

/** An inline video ad: plays muted while half of it is on screen. */
class VideoActivity : Activity() {
    private var video: VideoAdView? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val (_, column) = column()
        text(column, "Video (${BuildConfig.UNIT_VIDEO})", 18f)
        val view = VideoAdView(this, BuildConfig.UNIT_VIDEO)
        column.addView(view, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        val status = text(column, "Status:")
        view.listener = StatusListener(status, "video")
        text(column, "Scroll it away and it pauses; bring it back and it plays again.")
        spacer(column, 900)
        video = view
        view.load()
    }

    override fun onDestroy() {
        video?.destroy()
        super.onDestroy()
    }
}
